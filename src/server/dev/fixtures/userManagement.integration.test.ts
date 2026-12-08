import { expect } from 'chai'
import type { Kysely } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import { migrations } from '../../../migrate/migrations'
import { migrateUp } from '../../../migrate/runner'
import {
  dropScratchDatabase,
  testDatabaseUrl
} from '../../../migrate/testDatabase'
import { addEmail } from '../../auth/emails'
import { readPasswordRecord } from '../../auth/passwords'
import { type Database, makeDatabase } from '../../db/database'
import { type FixtureManifest, makeNonce } from './accounts'
import { isTestAddress, testAddress } from './address'
import { refuseRealAddresses } from './baseline'
import {
  LOGINS_NEWEST,
  LOGINS_SEEDED,
  runUserManagement,
  secondAddressLabel,
  USER_AGENTS
} from './userManagement'

const MAILBOX = 'testmailbox@example.test'
const adminUrl = testDatabaseUrl
const scratchName = `teamstation_user_management_${Date.now()}`
const scratchUrl = adminUrl.replace(/\/[^/]*$/, `/${scratchName}`)

describe('the user-management world', function () {
  this.timeout(120000)

  let adminPool: Pool | undefined
  let db: Kysely<Database> | undefined
  const the = (): Kysely<Database> => {
    if (db == null) throw new Error('no database')
    return db
  }
  const seed = async (): Promise<FixtureManifest> =>
    await runUserManagement({
      db: the(),
      mailbox: MAILBOX,
      nonce: makeNonce()
    })
  /** Refuses as `runFixture` does before it runs a world. */
  const guarded = async (): Promise<FixtureManifest> => {
    await refuseRealAddresses(the(), MAILBOX)
    return await seed()
  }

  before(async function () {
    adminPool = new Pool({ connectionString: adminUrl })
    try {
      await adminPool.query('select 1')
    } catch {
      await adminPool.end()
      adminPool = undefined
      this.skip()
      return
    }
    await adminPool.query(`create database ${scratchName}`)
    const pool = new Pool({ connectionString: scratchUrl })
    await migrateUp(pool, migrations)
    await pool.end()
    db = makeDatabase(scratchUrl)
  })

  after(async function () {
    await db?.destroy()
    if (adminPool != null) {
      await dropScratchDatabase(adminPool, scratchName)
      await adminPool.end()
    }
  })

  it('makes the tree’s accounts, the node administrator alone an admin', async function () {
    const world = await guarded()
    expect(world.world).equals('user-management')
    expect(Object.keys(world.accounts).sort()).deep.equals([
      'bystander',
      'leagueAdmin',
      'leagueBAdmin',
      'nodeAdmin',
      'outsider',
      'standaloneAdmin'
    ])
    for (const [role, account] of Object.entries(world.accounts)) {
      expect(isTestAddress(MAILBOX, account.email), role).equals(true)
      expect(account.email).includes(`user-management-`)
      const row = await the()
        .selectFrom('users')
        .select(['password_hash', 'is_admin'])
        .where('id', '=', account.userId as never)
        .executeTakeFirstOrThrow()
      expect(readPasswordRecord(row.password_hash), role).not.equals(null)
      expect(row.is_admin, role).equals(role === 'nodeAdmin')
    }
    expect(world.accounts.nodeAdmin.displayName).equals('José Alvarez')
    expect(world.accounts.outsider.displayName).equals('Tim Raines')
    expect(world.ids.teamA).to.be.a('string')
  })

  it('seeds 120 logins a minute apart, the newest first, from four devices', async function () {
    const { accounts } = await seed()
    const users = Object.values(accounts).map(a => a.userId as never)
    const rows = await the()
      .selectFrom('auth_sessions')
      .select(['user_id', 'created_at', 'user_agent', 'device_name'])
      .where('user_id', 'in', users)
      .orderBy('created_at', 'desc')
      .execute()
    expect(rows).to.have.length(LOGINS_SEEDED)
    expect(new Date(rows[0].created_at).getTime()).equals(LOGINS_NEWEST)
    const last = rows[LOGINS_SEEDED - 1]
    expect(new Date(last.created_at).getTime()).equals(
      LOGINS_NEWEST - (LOGINS_SEEDED - 1) * 60_000
    )
    const roleOf = Object.fromEntries(
      Object.entries(accounts).map(([role, a]) => [a.userId, role])
    )
    expect(rows.slice(0, 5).map(row => roleOf[row.user_id])).deep.equals([
      'leagueAdmin',
      'leagueAdmin',
      'leagueAdmin',
      'nodeAdmin',
      'leagueBAdmin'
    ])
    expect(new Set(rows.map(row => row.user_agent))).deep.equals(
      new Set([
        USER_AGENTS.iPhoneSafari,
        USER_AGENTS.androidWithModel,
        USER_AGENTS.macChrome,
        USER_AGENTS.nativeApple
      ])
    )
    for (const row of rows)
      expect(row.device_name).equals(
        row.user_agent === USER_AGENTS.nativeApple ? 'iPad' : null
      )
  })

  it('gives the outsider a second unverified address, a team, a division and a league', async function () {
    const { accounts, ids, nonce } = await seed()
    const raines = accounts.outsider.userId as never
    const emails = await the()
      .selectFrom('user_emails')
      .select(['email', 'is_primary', 'verified_at'])
      .where('user_id', '=', raines)
      .orderBy('is_primary', 'desc')
      .execute()
    expect(emails.map(row => row.email)).deep.equals([
      accounts.outsider.email,
      testAddress(MAILBOX, secondAddressLabel(nonce))
    ])
    expect(emails[1].is_primary).equals(false)
    expect(emails[1].verified_at).equals(null)
    const coach = await the()
      .selectFrom('scope_roles')
      .select(['scope_type', 'scope_id', 'role', 'is_head_coach'])
      .where('user_id', '=', raines)
      .execute()
    expect(coach).deep.equals([
      {
        scope_type: 'team',
        scope_id: ids.teamA,
        role: 'coach',
        is_head_coach: true
      }
    ])
    const member = await the()
      .selectFrom('division_members')
      .select('division_id')
      .where('user_id', '=', raines)
      .execute()
    expect(member).deep.equals([{ division_id: ids.divisionA }])
    const follows = await the()
      .selectFrom('follows')
      .select(['group_type', 'group_id'])
      .where('user_id', '=', raines)
      .execute()
    expect(follows).deep.equals([
      { group_type: 'league', group_id: ids.leagueA }
    ])
  })

  it('adds a disjoint copy on a second run with a new nonce', async function () {
    const first = await seed()
    const second = await seed()
    expect(second.nonce).not.equals(first.nonce)
    for (const key of Object.keys(first.ids))
      expect(second.ids[key], key).not.equals(first.ids[key])
    const firstUsers = Object.values(first.accounts).map(a => a.userId)
    for (const account of Object.values(second.accounts))
      expect(firstUsers).not.includes(account.userId)
    const seconds = await the()
      .selectFrom('user_emails')
      .select('email')
      .where('email', 'in', [
        testAddress(MAILBOX, secondAddressLabel(first.nonce)),
        testAddress(MAILBOX, secondAddressLabel(second.nonce))
      ])
      .execute()
    expect(seconds).to.have.length(2)
  })

  it('refuses a database holding an address that is not the mailbox’s', async function () {
    const world = await seed()
    await addEmail(
      the(),
      world.accounts.bystander.userId,
      'someone@example.test',
      { isPrimary: false, source: 'manual' }
    )
    let refusal = ''
    try {
      await guarded()
    } catch (error) {
      refusal = error instanceof Error ? error.message : String(error)
    }
    expect(refusal).includes('fixtures refuse')
  })
})
