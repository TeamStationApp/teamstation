import { expect } from 'chai'
import { type Kysely, sql } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import { migrations } from '../../src/migrate/migrations'
import {
  createMigratedDatabase,
  dropScratchDatabase,
  testDatabaseUrl,
  testDatabaseUrlOf
} from '../../src/migrate/testDatabase'
import { type Database, makeDatabase } from '../../src/server/db/database'
import { HARNESS_MAILBOX } from '../../src/server/dev/fixtures/address'
import { runBaseline } from '../../src/server/dev/fixtures/baseline'
import {
  ACCOUNTS_SQL,
  baselineAccounts,
  baselineAddresses,
  deleteAccountsSql,
  heldSql,
  REFERENCES_SQL
} from './dumps'

/**
 * The dump's own statements, on the accounts `stack up`'s baseline seed makes:
 * psql prints one value a line, as these rows are joined here.
 */
describe('e2e dump takes baseline’s accounts off a real database', function () {
  this.timeout(120000)
  const name = `teamstation_dumps_${Date.now()}`
  let admin: Pool | undefined
  let db: Kysely<Database> | undefined

  /** One value a line, as psql prints a one-column answer. */
  const lines = async (query: string): Promise<string> => {
    const pool = new Pool({ connectionString: testDatabaseUrlOf(name), max: 1 })
    try {
      const { rows } = await pool.query<Record<string, string>>(query)
      return rows.map(row => Object.values(row)[0]).join('\n')
    } finally {
      await pool.end()
    }
  }
  const listed = async (): Promise<string> => await lines(ACCOUNTS_SQL)
  /** heldSql's query for the accounts on the database now. */
  const heldFor = async (ids: string[]): Promise<string | null> =>
    heldSql(await lines(REFERENCES_SQL), ids, baselineAddresses(await listed()))
  const holding = async (ids: string[]): Promise<string> => {
    const held = await heldFor(ids)
    return held == null ? '' : await lines(held)
  }
  const count = async (
    table: 'users' | 'user_emails' | 'slugs'
  ): Promise<number> => {
    const { rows } = await sql<{
      n: string
    }>`select count(*) as n from ${sql.table(table)}`.execute(db!)
    return Number(rows[0].n)
  }

  before(async function () {
    admin = new Pool({ connectionString: testDatabaseUrl })
    await createMigratedDatabase(admin, name, migrations)
    db = makeDatabase(testDatabaseUrlOf(name))
  })

  after(async function () {
    await db?.destroy()
    if (admin != null) {
      await dropScratchDatabase(admin, name, { timeoutMs: 20000 })
      await admin.end()
    }
  })

  /** Runs `statement` on its own connection: what it refused with, or ''. */
  const attempt = async (statement: string): Promise<string> => {
    const pool = new Pool({ connectionString: testDatabaseUrlOf(name), max: 1 })
    try {
      await pool.query(statement)
      return ''
    } catch (error) {
      await pool.query('rollback').catch(() => undefined)
      return (error as Error).message
    } finally {
      await pool.end()
    }
  }

  /** Baseline's accounts on the database, with nothing holding them. */
  const fresh = async (): Promise<string[]> => {
    await sql`drop table if exists dump_hold`.execute(db!)
    await sql`delete from email_codes`.execute(db!)
    await runBaseline(db!, HARNESS_MAILBOX)
    const ids = baselineAccounts(await listed())
    expect(ids).to.have.length(2)
    return ids!
  }

  it('finds a row that names baseline’s accounts, and leaves them all when one cannot go', async function () {
    const ids = await fresh()
    // Fresh from runBaseline, nothing but their addresses, gumbo ids and slugs names them.
    expect(await holding(ids)).equals('')
    await sql`create table dump_hold (user_id text not null references users (id))`.execute(
      db!
    )
    await sql`insert into dump_hold values (${ids[0]})`.execute(db!)
    expect(await holding(ids)).equals('dump_hold.user_id')
    const held = await heldFor(ids)
    // Asked again inside the delete's transaction, and refused there.
    expect(await attempt(deleteAccountsSql(ids, held))).equals(
      "baseline's accounts hold rows in dump_hold.user_id"
    )
    // Unasked, the key itself refuses, and the transaction rolls back.
    expect(await attempt(deleteAccountsSql(ids, null))).contains('foreign key')
    expect(await count('users')).equals(2)
    expect(await count('user_emails')).equals(2)
  })

  it('finds a sign-in code asked for one of them by address', async function () {
    const ids = await fresh()
    const [address] = baselineAddresses(await listed())
    await sql`insert into email_codes (id, email, code_hash, purpose, expires_at) values ('ec_dump', ${address.toUpperCase()}, 'x', 'login', now() + interval '10 minutes')`.execute(
      db!
    )
    expect(await holding(ids)).equals('email_codes.email')
    expect(await attempt(deleteAccountsSql(ids, await heldFor(ids)))).equals(
      "baseline's accounts hold rows in email_codes.email"
    )
    expect(await count('users')).equals(2)
  })

  it('takes them off, addresses and all, when nothing holds them', async function () {
    const ids = await fresh()
    expect(await count('slugs')).equals(2)
    const held = await heldFor(ids)
    expect(await attempt(deleteAccountsSql(ids, held))).equals('')
    expect(await count('users')).equals(0)
    expect(await count('user_emails')).equals(0)
    expect(await count('slugs')).equals(0)
  })
})
