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

/**
 * The video audit run as an operator runs it, against a scratch database: it
 * reads each game's division and prints the library division by division.
 */
describe('the video audit', function () {
  this.timeout(120000)
  const name = `teamstation_audit_videos_${process.pid}_${Date.now()}`
  const url = testDatabaseUrlOf(name)
  let admin: Pool | undefined
  let db: Kysely<Database> | undefined
  let directory = ''

  before(async function () {
    admin = new Pool({ connectionString: testDatabaseUrl })
    await createMigratedDatabase(admin, name, migrations)
    db = makeDatabase(url)
    await db
      .insertInto('teams')
      .values([
        { id: 'tem_hawks', name: 'Hawks' },
        { id: 'tem_owls', name: 'Owls' }
      ])
      .execute()
    await db
      .insertInto('divisions')
      .values([
        {
          id: 'sea_spring',
          name: 'Spring',
          year: 2026,
          starts_on: '2026-03-01',
          ends_on: '2026-05-31'
        },
        {
          id: 'sea_fall',
          name: 'Fall',
          year: 2025,
          starts_on: '2025-09-01',
          ends_on: '2025-11-30'
        }
      ])
      .execute()
    const games: Array<[string, string | null, string]> = [
      ['gam_spring', 'sea_spring', '2026-04-12T19:00:00Z'],
      // Played and never recorded: one of its division's games, no more.
      ['gam_spring_unrecorded', 'sea_spring', '2026-04-19T19:00:00Z'],
      ['gam_fall', 'sea_fall', '2025-10-05T19:00:00Z'],
      ['gam_none', null, '2025-08-10T19:00:00Z']
    ]
    await db
      .insertInto('games')
      .values(
        games.map(([id, divisionId, startAt]) => ({
          id,
          home_team_id: 'tem_hawks',
          away_team_id: 'tem_owls',
          division_id: divisionId,
          start_at: new Date(startAt)
        }))
      )
      .execute()
    const videos: Array<[string, string | null, string]> = [
      ['vid_main', 'gam_spring', 'Hawks vs Owls'],
      ['vid_first', 'gam_spring', 'Hawks vs Owls 1st'],
      ['vid_third', 'gam_spring', 'Hawks vs Owls 3rd'],
      ['vid_home', 'gam_spring', 'Hawks vs Owls home'],
      ['vid_fall', 'gam_fall', 'Owls at Hawks'],
      ['vid_none', 'gam_none', 'Scrimmage'],
      ['vid_orphan', null, 'Unclaimed']
    ]
    await db
      .insertInto('videos')
      .values(
        videos.map(([id, gameId, title]) => ({
          id,
          game_id: gameId,
          kind: 'program' as const,
          title,
          storage: 'local' as const,
          status: 'ready' as const
        }))
      )
      .execute()
    // Taken down, so not a second first-base camera.
    await db
      .insertInto('videos')
      .values({
        id: 'vid_first_hidden',
        game_id: 'gam_spring',
        kind: 'program',
        title: 'Hawks vs Owls 1st',
        storage: 'local',
        status: 'ready',
        hidden: true
      })
      .execute()
    directory = await mkdtemp(join(tmpdir(), 'tsAuditVideos-'))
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

  it("prints each division's games and the slots their videos fill", async function () {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [
        '-r',
        require.resolve('sucrase/register'),
        resolve('src/server/dev/auditVideos.ts'),
        '--database',
        url
      ],
      { cwd: directory, env: { ...process.env, NODE_ENV: 'test' } }
    )
    const lines = stdout.split('\n')

    // The summary: every game of a division counted, and those with a video.
    const heading = lines.indexOf('## Divisions')
    expect(heading).greaterThan(-1)
    expect(lines[heading + 2]).equals(
      '| Division | Games | With video | Live | Primary | First | Third | Home | Multi | Duplicated | Unclassified |'
    )
    expect(lines.slice(heading + 4, heading + 7)).deep.equals([
      '| No division | 1 | 1 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 0 |',
      '| 2025 Fall | 1 | 1 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 0 |',
      '| 2026 Spring | 2 | 1 | 0 | 1 | 1 | 1 | 1 | 0 | 0 | 0 |'
    ])

    // Then a section per division, each game's row under its own division.
    const sections = ['## No division', '## 2025 Fall', '## 2026 Spring'].map(
      section => lines.indexOf(section)
    )
    expect(sections[0]).greaterThan(heading + 6)
    expect([...sections].sort((a, b) => a - b)).deep.equals(sections)
    const row = (date: string, slots: string): number =>
      lines.indexOf(`| ${date} | Owls at Hawks | ${slots} |  |`)
    const none = row('2025-08-10', '· | ✓ | · | · | · | ·')
    const fall = row('2025-10-05', '· | ✓ | · | · | · | ·')
    const spring = row('2026-04-12', '· | ✓ | ✓ | ✓ | ✓ | ·')
    expect(none).greaterThan(sections[0]).and.lessThan(sections[1])
    expect(fall).greaterThan(sections[1]).and.lessThan(sections[2])
    expect(spring).greaterThan(sections[2])

    expect(stdout).includes('- **0 duplicated slots**')
    expect(stdout).includes('- **1 games that open four-up**')
    expect(stdout).includes('- **1 videos attached to no game at all**')
    expect(lines).includes('| Unclaimed | Primary | ready | — |')
  })
})
