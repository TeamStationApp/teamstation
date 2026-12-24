import { expect } from 'chai'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import { migrateDown, migrateUp } from '../runner'
import {
  createMigratedDatabase,
  dropScratchDatabase,
  testDatabaseUrl,
  testDatabaseUrlOf
} from '../testDatabase'
import { migration145AccountMerges as migration } from './145accountMerges'
import { migrations } from './index'

const INDEXES = ['games_guests', 'games_open', 'games_unrostered']

describe('account merges migration', function () {
  this.timeout(120000)
  const name = `teamstation_account_merges_${process.pid}_${Date.now()}`
  const catalog = migrations.slice(
    0,
    migrations.findIndex(step => step.name === migration.name) + 1
  )
  let admin: Pool
  let pool: Pool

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

  const addCode = async (id: string, purpose: string): Promise<void> => {
    await pool.query(
      `insert into email_codes (id, email, code_hash, purpose, expires_at)
         values ($1, 'casey@example.test', $1, $2, now() + interval '1 hour')`,
      [id, purpose]
    )
  }
  const purposes = async (): Promise<string[]> =>
    (
      await pool.query<{ purpose: string }>(
        'select purpose from email_codes order by purpose'
      )
    ).rows.map(row => row.purpose)
  const indexes = async (): Promise<string[]> =>
    (
      await pool.query<{ indexname: string }>(
        'select indexname from pg_indexes where indexname = any($1) order by indexname',
        [INDEXES]
      )
    ).rows.map(row => row.indexname)
  const refused = async (work: Promise<void>): Promise<string> =>
    await work.then(
      () => 'accepted',
      (error: unknown) => String((error as { constraint?: string }).constraint)
    )

  it('accepts a merge code and still refuses any other new purpose', async function () {
    await addCode('emc_merge', 'merge')
    await addCode('emc_login', 'login')
    expect(await refused(addCode('emc_other', 'other'))).equals(
      'email_codes_purpose_check'
    )
    expect(await indexes()).deep.equals(INDEXES)
  })

  it('goes down past the merge codes it let in, and up again', async function () {
    await migrateDown(pool, catalog, 1)
    expect(await purposes()).deep.equals(['login'])
    expect(await indexes()).deep.equals([])
    expect(await refused(addCode('emc_merge', 'merge'))).equals(
      'email_codes_purpose_check'
    )
    await migrateUp(pool, catalog)
    await addCode('emc_merge', 'merge')
    expect(await purposes()).deep.equals(['login', 'merge'])
    expect(await indexes()).deep.equals(INDEXES)
  })
})
