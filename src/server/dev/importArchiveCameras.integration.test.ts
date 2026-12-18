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
 * The archive import's dry run, as an operator starts it, against a scratch
 * database: the games it walks are the named divisions', a division at a time.
 */
describe('importing camera angles off the archive', function () {
  this.timeout(120000)
  const name = `teamstation_import_archive_${process.pid}_${Date.now()}`
  const url = testDatabaseUrlOf(name)
  let admin: Pool | undefined
  let db: Kysely<Database> | undefined
  let directory = ''

  /** The import's output, run with these arguments. */
  const importArchive = async (...args: string[]): Promise<string> =>
    (
      await promisify(execFile)(
        process.execPath,
        [
          '-r',
          require.resolve('sucrase/register'),
          resolve('src/server/dev/importArchiveCameras.ts'),
          ...args
        ],
        { cwd: directory, env: { ...process.env, NODE_ENV: 'test' } }
      )
    ).stdout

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
        },
        {
          id: 'sea_other',
          name: 'Other',
          year: 2026,
          starts_on: '2026-03-01',
          ends_on: '2026-05-31'
        }
      ])
      .execute()
    // Dates no archive holds a take for, so each game is walked and none is
    // matched. The Fall game is the later one: the walk goes by division
    // year first, not by date.
    const games: Array<[string, string, string]> = [
      ['gam_spring', 'sea_spring', '2001-04-04T19:00:00Z'],
      ['gam_fall', 'sea_fall', '2001-09-09T19:00:00Z'],
      ['gam_other', 'sea_other', '2001-06-06T19:00:00Z'],
      // In a named division with no video: nothing to match, so not printed.
      ['gam_unrecorded', 'sea_spring', '2001-05-05T19:00:00Z']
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
    await db
      .insertInto('videos')
      .values(
        games
          .filter(([id]) => id !== 'gam_unrecorded')
          .map(([id, , startAt]) => ({
            id: `vid_${id.slice(4)}`,
            game_id: id,
            kind: 'program' as const,
            title: 'Hawks vs Owls',
            storage: 'local' as const,
            status: 'ready' as const,
            start_at: new Date(startAt),
            start_at_source: 'manual' as const
          }))
      )
      .execute()
    directory = await mkdtemp(join(tmpdir(), 'tsImportArchive-'))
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

  it("walks only the named divisions' games, division by division", async function () {
    const stdout = await importArchive(
      '--divisions',
      'Spring,Fall',
      '--dry-run',
      '--database',
      url
    )
    expect(stdout.split('\n')).deep.equals([
      '2001-09-09 Owls at Hawks: no take in the archive',
      '2001-04-04 Owls at Hawks: no take in the archive',
      '',
      '0 imported, 0 taken down',
      ''
    ])
  })

  it('refuses to run without the divisions it is to walk', async function () {
    let said = ''
    try {
      await importArchive('--dry-run', '--database', url)
    } catch (error) {
      said = (error as { stderr?: string }).stderr ?? ''
    }
    expect(said).includes(
      '--divisions needs a comma-separated list of division names'
    )
  })
})
