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
 * PeerTube's channel invites brought across by `npm run import-invites`, run
 * as an operator runs it, against a scratch database. The same database holds
 * the two PeerTube tables the import reads, so one configuration names both.
 */
describe('importing PeerTube invite codes', function () {
  this.timeout(120000)
  const name = `teamstation_import_invites_${process.pid}_${Date.now()}`
  const url = testDatabaseUrlOf(name)
  let admin: Pool | undefined
  let db: Kysely<Database> | undefined
  let directory = ''
  const the = (): Kysely<Database> => {
    if (db == null) throw new Error('no database')
    return db
  }

  /**
   * The import run with this mapping: whether it failed, and everything it
   * printed either way.
   */
  const importInvites = async (
    channels: unknown[],
    ...args: string[]
  ): Promise<{ failed: boolean; said: string }> => {
    const map = join(directory, 'mapping.json')
    await writeFile(map, JSON.stringify({ channels }))
    try {
      const { stdout, stderr } = await promisify(execFile)(
        process.execPath,
        [
          '-r',
          require.resolve('sucrase/register'),
          resolve('src/server/dev/importInvites.ts'),
          '--map',
          map,
          ...args
        ],
        { cwd: directory, env: { ...process.env, NODE_ENV: 'test' } }
      )
      return { failed: false, said: `${stdout}${stderr}` }
    } catch (error) {
      const run = error as { stdout?: string; stderr?: string }
      return { failed: true, said: `${run.stdout ?? ''}${run.stderr ?? ''}` }
    }
  }

  /** The invites held for this code. */
  const invitesFor = async (
    code: string
  ): Promise<
    Array<{
      code: string
      scope_type: string
      scope_id: string
      label: string | null
      uses: number
      source: string
    }>
  > =>
    await the()
      .selectFrom('invites')
      .select(['code', 'scope_type', 'scope_id', 'label', 'uses', 'source'])
      .where('code', '=', code)
      .execute()

  before(async function () {
    admin = new Pool({ connectionString: testDatabaseUrl })
    await createMigratedDatabase(admin, name, migrations)
    db = makeDatabase(url)
    // A league of the same name as each division, so a mapping that reached
    // the wrong table would find something there.
    await the()
      .insertInto('leagues')
      .values([
        { id: 'lea_spring', name: 'Spring' },
        { id: 'lea_fall', name: 'Fall' }
      ])
      .execute()
    await the()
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
    const pool = new Pool({ connectionString: url, max: 1 })
    try {
      await pool.query(`
        create table "videoChannel" (id serial primary key, name text not null);
        create table "videoChannelInvite" (
          id serial primary key,
          code text not null,
          "channelId" integer not null references "videoChannel" (id),
          "maxUses" integer,
          uses integer not null,
          "expiresAt" timestamptz,
          "createdAt" timestamptz not null
        );
        insert into "videoChannel" (id, name)
          values (1, 'Spring Channel'), (2, 'Fall Channel');
        insert into "videoChannelInvite"
            (code, "channelId", "maxUses", uses, "expiresAt", "createdAt")
          values
            ('spring2026', 1, null, 3, null, '2026-02-01T00:00:00Z'),
            ('fall2025', 2, null, 5, null, '2025-08-01T00:00:00Z')`)
    } finally {
      await pool.end()
    }
    directory = await mkdtemp(join(tmpdir(), 'tsImportInvites-'))
    await writeFile(
      join(directory, 'serverConfig.json'),
      JSON.stringify({ databaseUrl: url, peertubeDatabaseUrl: url }),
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

  const spring = {
    channel: 'Spring Channel',
    scopeType: 'division',
    scopeName: 'Spring'
  }

  it('says which division a channel would join in a dry run, and writes nothing', async function () {
    const run = await importInvites([spring], '--dry')
    expect(run.failed).equals(false)
    expect(run.said).match(
      /spring2026 +Spring Channel: would become a division invite to Spring, 3 uses/
    )
    expect(await invitesFor('spring2026')).deep.equals([])
  })

  it("makes a division channel's code an invite to the division of that name", async function () {
    const run = await importInvites([spring])
    expect(run.failed).equals(false)
    expect(await invitesFor('spring2026')).deep.equals([
      {
        code: 'spring2026',
        scope_type: 'division',
        scope_id: 'sea_spring',
        label: 'Spring Channel',
        uses: 3,
        source: 'peertube'
      }
    ])
    expect(run.said).match(
      /spring2026 +Spring Channel: → inv_[\w-]+, a division invite to Spring, 3 uses carried over/
    )
  })

  it('refuses a whole mapping file that uses the 1.x scope type', async function () {
    const held = await the()
      .selectFrom('invites')
      .select(['code', 'scope_type', 'scope_id'])
      .execute()
    expect(held).deep.equals([
      { code: 'spring2026', scope_type: 'division', scope_id: 'sea_spring' }
    ])
    // A 1.x mapping file's name for a division. Read as anything but a
    // refusal, it would fall through to the league of the same name.
    const run = await importInvites([
      spring,
      { channel: 'Fall Channel', scopeType: 'season', scopeName: 'Fall' }
    ])
    expect(run.failed).equals(true)
    expect(run.said)
      .includes('channel "Fall Channel" has scopeType')
      .and.includes('which is now "division"')
    expect(
      await the()
        .selectFrom('invites')
        .select(['code', 'scope_type', 'scope_id'])
        .execute()
    ).deep.equals(held)
  })
})
