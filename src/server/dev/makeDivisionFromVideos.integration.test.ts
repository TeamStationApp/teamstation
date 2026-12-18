import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'

import { expect } from 'chai'
import { type Kysely, sql } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import { migrations } from '../../migrate/migrations'
import {
  createMigratedDatabase,
  dropScratchDatabase,
  testDatabaseUrl,
  testDatabaseUrlOf
} from '../../migrate/testDatabase'
import { type Database, makeDatabase } from '../db/database'

const DIVISION = 'Example Fall 2025'

/**
 * A division made out of unclaimed videos, by the script run as an operator
 * runs it, against a scratch database. The cases run in order: each one starts
 * from what the one before it wrote.
 */
describe('making a division from unclaimed videos', function () {
  this.timeout(120000)
  const name = `teamstation_make_division_${process.pid}_${Date.now()}`
  const url = testDatabaseUrlOf(name)
  let admin: Pool | undefined
  let db: Kysely<Database> | undefined
  let directory = ''
  const the = (): Kysely<Database> => {
    if (db == null) throw new Error('no database')
    return db
  }

  /** The script's output, run with these arguments. */
  const makeDivision = async (...args: string[]): Promise<string> =>
    (
      await promisify(execFile)(
        process.execPath,
        [
          '-r',
          require.resolve('sucrase/register'),
          resolve('src/server/dev/makeDivisionFromVideos.ts'),
          ...args,
          '--database',
          url
        ],
        { cwd: directory, env: { ...process.env, NODE_ENV: 'test' } }
      )
    ).stdout
  const fall = [
    '--team',
    'Seagulls',
    '--division',
    DIVISION,
    '--year',
    '2025',
    '--match',
    '^2025-'
  ]

  /** Every unclaimed video with this id and title. */
  const orphans = async (videos: Array<[string, string]>): Promise<void> => {
    await the()
      .insertInto('videos')
      .values(
        videos.map(([id, title]) => ({
          id,
          game_id: null,
          kind: 'program' as const,
          title,
          storage: 'local' as const,
          status: 'ready' as const
        }))
      )
      .execute()
  }

  /** The divisions called DIVISION, with the dates they were given. */
  const divisions = async (): Promise<
    Array<{
      id: string
      year: number
      term: string | null
      startsOn: string
      endsOn: string
    }>
  > =>
    await the()
      .selectFrom('divisions')
      .select([
        'id',
        'year',
        'term',
        sql<string>`starts_on::text`.as('startsOn'),
        sql<string>`ends_on::text`.as('endsOn')
      ])
      .where('name', '=', DIVISION)
      .execute()

  /** The games of a division, each with its teams' names and its videos. */
  const gamesOf = async (
    divisionId: string
  ): Promise<
    Array<{ home: string; away: string; status: string; videos: string[] }>
  > => {
    const games = await the()
      .selectFrom('games')
      .innerJoin('teams as home', 'home.id', 'games.home_team_id')
      .innerJoin('teams as away', 'away.id', 'games.away_team_id')
      .select([
        'games.id as id',
        'home.name as home',
        'away.name as away',
        'games.status as status'
      ])
      .where('games.division_id', '=', divisionId)
      .orderBy('games.start_at')
      .execute()
    return await Promise.all(
      games.map(async game => ({
        home: game.home,
        away: game.away,
        status: game.status,
        videos: (
          await the()
            .selectFrom('videos')
            .select('id')
            .where('game_id', '=', game.id)
            .orderBy('id')
            .execute()
        ).map(video => video.id)
      }))
    )
  }

  before(async function () {
    admin = new Pool({ connectionString: testDatabaseUrl })
    await createMigratedDatabase(admin, name, migrations)
    db = makeDatabase(url)
    await orphans([
      ['vid_a', '2025-10-26 Seagulls vs Cedar Lakes'],
      ['vid_b', '2025-10-26 Seagulls vs Cedar Lakes - Raw Videos'],
      ['vid_c', '2025-11-02 Seagulls vs Bay Side'],
      // Another year, which `--match` leaves out.
      ['vid_old', '2024-05-05 Seagulls vs Old Town'],
      // No game in the title to read.
      ['vid_practice', '2025-12-01 Practice']
    ])
    directory = await mkdtemp(join(tmpdir(), 'tsMakeDivision-'))
    // `--database` names the scratch database; the configuration the run also
    // loads names the same one, so no other database is opened.
    await writeFile(
      join(directory, 'serverConfig.json'),
      JSON.stringify({ databaseUrl: url }),
      { mode: 0o600 }
    )
  })

  after(async function () {
    await db?.destroy()
    if (admin != null) {
      await dropScratchDatabase(admin, name)
      await admin.end()
    }
    if (directory !== '') await rm(directory, { recursive: true, force: true })
  })

  it('says what it would make in a dry run, and makes no division', async function () {
    const stdout = await makeDivision(...fall, '--dry-run')
    expect(stdout).includes('2 games from 3 videos')
    expect(stdout).includes('skipped, cannot read: 2025-12-01 Practice')
    expect(await divisions()).deep.equals([])
    expect(
      await the().selectFrom('division_teams').selectAll().execute()
    ).deep.equals([])
  })

  it('makes the division, puts the team in it, and a game a date in it', async function () {
    const stdout = await makeDivision(...fall)
    const made = await divisions()
    expect(made).to.have.length(1)
    const [division] = made
    expect(division).deep.equals({
      id: division.id,
      year: 2025,
      term: 'Fall',
      startsOn: '2025-03-01',
      endsOn: '2025-05-31'
    })
    expect(division.id).match(/^sea_/)
    expect(stdout).includes(`made the division ${DIVISION} (${division.id})`)

    const seagulls = await the()
      .selectFrom('teams')
      .select('id')
      .where('name', '=', 'Seagulls')
      .executeTakeFirstOrThrow()
    expect(
      await the()
        .selectFrom('division_teams')
        .select(['division_id', 'team_id'])
        .execute()
    ).deep.equals([{ division_id: division.id, team_id: seagulls.id }])

    expect(await gamesOf(division.id)).deep.equals([
      {
        home: 'Seagulls',
        away: 'Cedar Lakes',
        status: 'final',
        videos: ['vid_a', 'vid_b']
      },
      { home: 'Seagulls', away: 'Bay Side', status: 'final', videos: ['vid_c'] }
    ])
    // What it could not read, or was not asked to, stays unclaimed.
    expect(
      await the()
        .selectFrom('videos')
        .select('id')
        .where('game_id', 'is', null)
        .orderBy('id')
        .execute()
    ).deep.equals([{ id: 'vid_old' }, { id: 'vid_practice' }])
  })

  it('adds to the division it made rather than making another', async function () {
    const [division] = await divisions()
    await orphans([['vid_d', '2025-11-09 Seagulls vs Cedar Lakes']])
    const stdout = await makeDivision(...fall)
    expect(stdout).not.includes('made the division')
    expect(await divisions()).deep.equals([division])
    expect(
      await the().selectFrom('division_teams').select('division_id').execute()
    ).deep.equals([{ division_id: division.id }])
    expect((await gamesOf(division.id)).map(game => game.videos)).deep.equals([
      ['vid_a', 'vid_b'],
      ['vid_c'],
      ['vid_d']
    ])
  })

  it('refuses to run without a division to make', async function () {
    let said = ''
    try {
      await makeDivision('--team', 'Seagulls', '--year', '2025')
    } catch (error) {
      said = (error as { stderr?: string }).stderr ?? ''
    }
    expect(said).includes(
      'usage: make-division --team <name> --division <name> --year <year>'
    )
  })
})
