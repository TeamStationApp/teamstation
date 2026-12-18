import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'

import { expect } from 'chai'
import type { Kysely } from 'kysely'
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

/** The ids `npm run demo` prints for walking the routes with `curl`. */
interface DemoIds {
  leagueId: string
  divisionId: string
  divisionBId: string
  homeTeamId: string
  awayTeamId: string
  gameId: string
  gameBId: string
  videoId: string
}

/**
 * The demo script run as `npm run demo` runs it, on a scratch database named
 * by the configuration in its working directory.
 */
describe('the demo script', function () {
  this.timeout(120000)
  const name = `teamstation_demo_${process.pid}_${Date.now()}`
  const url = testDatabaseUrlOf(name)
  let admin: Pool | undefined
  let db: Kysely<Database> | undefined
  let directory = ''
  let ids: DemoIds
  const the = (): Kysely<Database> => {
    if (db == null) throw new Error('no database')
    return db
  }

  before(async function () {
    admin = new Pool({ connectionString: testDatabaseUrl })
    await createMigratedDatabase(admin, name, migrations)
    db = makeDatabase(url)
    directory = await mkdtemp(join(tmpdir(), 'tsDemo-'))
    await writeFile(
      join(directory, 'serverConfig.json'),
      JSON.stringify({ databaseUrl: url }),
      { mode: 0o600 }
    )
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [
        '-r',
        require.resolve('sucrase/register'),
        resolve('src/server/dev/demo.ts')
      ],
      { cwd: directory, env: { ...process.env, NODE_ENV: 'test' } }
    )
    ids = JSON.parse(stdout.slice(stdout.indexOf('{'))) as DemoIds
  })

  after(async function () {
    await db?.destroy()
    if (admin != null) {
      await dropScratchDatabase(admin, name)
      await admin.end()
    }
    if (directory !== '') await rm(directory, { recursive: true, force: true })
  })

  it("makes two of the league's divisions that overlap in time", async function () {
    expect(ids.divisionId).match(/^sea_/)
    expect(ids.divisionBId).match(/^sea_/)
    expect(
      await the()
        .selectFrom('divisions')
        .select(['id', 'league_id', 'name', 'year', 'term', 'age_group'])
        .orderBy('name')
        .execute()
    ).deep.equals([
      {
        id: ids.divisionId,
        league_id: ids.leagueId,
        name: 'Demo Spring 2026',
        year: 2026,
        term: 'Spring',
        age_group: '11U'
      },
      {
        id: ids.divisionBId,
        league_id: ids.leagueId,
        name: 'Demo Summer 2026',
        year: 2026,
        term: 'Summer',
        age_group: '11U'
      }
    ])
  })

  it('puts both teams in both divisions', async function () {
    const rows = await the()
      .selectFrom('division_teams')
      .select(['division_id', 'team_id'])
      .execute()
    expect(rows).to.have.deep.members([
      { division_id: ids.divisionId, team_id: ids.homeTeamId },
      { division_id: ids.divisionId, team_id: ids.awayTeamId },
      { division_id: ids.divisionBId, team_id: ids.homeTeamId },
      { division_id: ids.divisionBId, team_id: ids.awayTeamId }
    ])
    expect(rows).to.have.length(4)
  })

  it('plays a game in each division, the first one recorded', async function () {
    expect(
      await the()
        .selectFrom('games')
        .select(['id', 'division_id', 'home_team_id', 'away_team_id'])
        .orderBy('start_at')
        .execute()
    ).deep.equals([
      {
        id: ids.gameId,
        division_id: ids.divisionId,
        home_team_id: ids.homeTeamId,
        away_team_id: ids.awayTeamId
      },
      {
        id: ids.gameBId,
        division_id: ids.divisionBId,
        home_team_id: ids.homeTeamId,
        away_team_id: ids.awayTeamId
      }
    ])
    expect(
      await the().selectFrom('videos').select(['id', 'game_id']).execute()
    ).deep.equals([{ id: ids.videoId, game_id: ids.gameId }])
  })
})
