import { expect } from 'chai'
import { after, before, beforeEach, describe, it } from 'mocha'
import { Pool } from 'pg'

import { userIdOfGumbo } from '../../common/userId'
import { migrateDown, migrateUp } from '../runner'
import { schemaSnapshot } from '../schemaSnapshot'
import {
  createMigratedDatabase,
  dropScratchDatabase,
  testDatabaseUrl,
  testDatabaseUrlOf
} from '../testDatabase'
import { migration165GoogleSignIn as migration } from './165googleSignIn'
import { migrations } from './index'

describe('Google sign-in migration', function () {
  this.timeout(120000)
  const name = `teamstation_google_sign_in_${process.pid}_${Date.now()}`
  const catalog = migrations.slice(
    0,
    migrations.findIndex(step => step.name === migration.name) + 1
  )
  const person = userIdOfGumbo(1651)
  let admin: Pool
  let pool: Pool

  const link = async (id: string, subject: string): Promise<unknown> =>
    await pool.query(
      `insert into google_links (id, user_id, subject, email)
         values ($1, $2, $3, 'ichiro.suzuki@example.test')`,
      [id, person, subject]
    )
  const attempt = async (
    id: string,
    stateHash: string,
    platform = 'web'
  ): Promise<unknown> =>
    await pool.query(
      `insert into google_sign_ins (id, state_hash, client_secret_hash,
         code_verifier, nonce, platform, expires_at)
         values ($1, $2, 'secret', 'verifier', 'nonce', $3, now())`,
      [id, stateHash, platform]
    )
  /** The Postgres error code a query ends in, or none. */
  const codeOf = async (query: Promise<unknown>): Promise<string | undefined> =>
    await query.then(
      () => undefined,
      (error: unknown) => (error as { code?: string }).code
    )
  const count = async (table: string): Promise<number> =>
    (await pool.query(`select from ${table}`)).rowCount ?? 0

  before(async () => {
    admin = new Pool({ connectionString: testDatabaseUrl })
    await createMigratedDatabase(admin, name, catalog)
    pool = new Pool({ connectionString: testDatabaseUrlOf(name) })
  })
  after(async () => {
    await pool?.end()
    if (admin != null) {
      await dropScratchDatabase(admin, name)
      await admin.end()
    }
  })
  beforeEach(async () => {
    await pool.query('delete from google_sign_ins')
    await pool.query('delete from users where id = $1', [person])
    await pool.query(
      `insert into users (id, display_name) values ($1, 'Ichiro Suzuki')`,
      [person]
    )
  })

  it('goes down to the schema before it, and up again to the same one', async () => {
    const withTables = await schemaSnapshot(pool)
    expect(await migrateDown(pool, catalog)).deep.equals([migration.name])
    const without = await pool.query<{ links: null; attempts: null }>(
      `select to_regclass('google_links') as links,
         to_regclass('google_sign_ins') as attempts`
    )
    expect(without.rows).deep.equals([{ links: null, attempts: null }])
    expect((await migrateUp(pool, catalog)).applied).deep.equals([
      migration.name
    ])
    expect(await schemaSnapshot(pool)).deep.equals(withTables)
  })

  it('holds several Google accounts for one person, each once', async () => {
    await link('glk_one', '1001')
    await link('glk_two', '1002')
    expect(await codeOf(link('glk_three', '1001'))).equals('23505')
    expect(await count('google_links')).equals(2)
  })

  it('holds one attempt for a state, from a platform it knows', async () => {
    await attempt('gsi_one', 'state-1')
    await attempt('gsi_two', 'state-2', 'ios')
    await attempt('gsi_three', 'state-3', 'android')
    expect(await codeOf(attempt('gsi_four', 'state-1'))).equals('23505')
    expect(await codeOf(attempt('gsi_five', 'state-5', 'tv'))).equals('23514')
    expect(await count('google_sign_ins')).equals(3)
  })

  it("takes a deleted person's links with them", async () => {
    await link('glk_one', '1001')
    await pool.query('delete from users where id = $1', [person])
    expect(await count('google_links')).equals(0)
  })
})
