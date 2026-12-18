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
import { isTestAddress } from './address'
import { refuseRealAddresses } from './baseline'
import { runPeopleAffiliations } from './peopleAffiliations'

const MAILBOX = 'testmailbox@example.test'
const adminUrl = testDatabaseUrl
const scratchName = `teamstation_people_affiliations_${Date.now()}`
const scratchUrl = adminUrl.replace(/\/[^/]*$/, `/${scratchName}`)

describe('the people-affiliations world', function () {
  this.timeout(120000)

  let adminPool: Pool | undefined
  let db: Kysely<Database> | undefined
  const the = (): Kysely<Database> => {
    if (db == null) throw new Error('no database')
    return db
  }
  const seed = async (): Promise<FixtureManifest> =>
    await runPeopleAffiliations({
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

  it('makes the tree’s accounts and its own, each signing in by password', async function () {
    const world = await guarded()
    expect(world.world).equals('people-affiliations')
    const names = Object.fromEntries(
      Object.entries(world.accounts).map(([role, a]) => [role, a.displayName])
    )
    expect(names).to.include({
      player: 'Mookie Betts',
      guardian: 'Freddie Freeman',
      member: 'Aaron Judge',
      follower: 'Shohei Ohtani',
      newcomer: 'Mike Piazza',
      leagueAdmin: 'Babe Ruth',
      outsider: 'Tim Raines',
      bystander: 'Ichiro Suzuki'
    })
    for (const [role, account] of Object.entries(world.accounts)) {
      expect(account.role).equals(role)
      expect(isTestAddress(MAILBOX, account.email), role).equals(true)
      expect(account.email).includes(`people-affiliations-`)
      expect(account.email).includes(world.nonce)
      const row = await the()
        .selectFrom('users')
        .select('password_hash')
        .where('id', '=', account.userId as never)
        .executeTakeFirstOrThrow()
      expect(readPasswordRecord(row.password_hash), role).not.equals(null)
    }
    for (const key of ['leagueA', 'divisionA', 'playoffs', 'teamA', 'teamB'])
      expect(world.ids[key], key).to.be.a('string')
  })

  it('seeds the player, the guardian, the spectator, the follower and the staff', async function () {
    const { accounts, ids } = await seed()
    const user = (role: string): never => accounts[role].userId as never
    const player = await the()
      .selectFrom('memberships')
      .select(['team_id', 'role', 'is_player'])
      .where('user_id', '=', user('player'))
      .execute()
    expect(player).deep.equals([
      { team_id: ids.teamA, role: 'member', is_player: true }
    ])
    const link = await the()
      .selectFrom('user_links')
      .select(['related_user_id', 'kind', 'can_manage'])
      .where('user_id', '=', user('guardian'))
      .execute()
    expect(link).deep.equals([
      { related_user_id: user('player'), kind: 'guardian', can_manage: true }
    ])
    const spectators = await the()
      .selectFrom('league_members')
      .select('user_id')
      .where('league_id', '=', ids.leagueA)
      .execute()
    expect(spectators.map(row => row.user_id)).deep.equals([user('member')])
    const follows = await the()
      .selectFrom('follows')
      .select(['user_id', 'group_type', 'group_id'])
      .where('user_id', 'in', [user('follower'), user('outsider')])
      .orderBy('group_type')
      .execute()
    expect(follows).deep.equals([
      {
        user_id: user('follower'),
        group_type: 'league',
        group_id: ids.leagueA
      },
      { user_id: user('outsider'), group_type: 'team', group_id: ids.teamB }
    ])
    const roles = await the()
      .selectFrom('scope_roles')
      .select(['user_id', 'scope_type', 'scope_id', 'role'])
      .where('user_id', 'in', [user('outsider'), user('bystander')])
      .orderBy('role')
      .execute()
    expect(roles).deep.equals([
      {
        user_id: user('bystander'),
        scope_type: 'league',
        scope_id: ids.leagueA,
        role: 'admin'
      },
      {
        user_id: user('outsider'),
        scope_type: 'division',
        scope_id: ids.divisionA,
        role: 'coach'
      },
      {
        user_id: user('outsider'),
        scope_type: 'division',
        scope_id: ids.divisionA,
        role: 'scorekeeper'
      }
    ])
    // His address is verified, so Add People adds him rather than inviting.
    const proved = await the()
      .selectFrom('user_emails')
      .select(['email', 'verified_at'])
      .where('user_id', '=', user('newcomer'))
      .execute()
    expect(proved.map(row => row.email)).deep.equals([accounts.newcomer.email])
    expect(proved[0].verified_at).not.equals(null)
    // The newcomer is on nothing: Add People finds him only by his address.
    for (const table of [
      'memberships',
      'division_members',
      'league_members',
      'scope_roles'
    ] as const) {
      const rows = await the()
        .selectFrom(table)
        .select('user_id')
        .where('user_id', '=', user('newcomer'))
        .execute()
      expect(rows, table).deep.equals([])
    }
  })

  it('adds a disjoint copy on a second run with a new nonce', async function () {
    const first = await seed()
    const second = await seed()
    expect(second.nonce).not.equals(first.nonce)
    for (const key of Object.keys(first.ids))
      expect(second.ids[key], key).not.equals(first.ids[key])
    const firstUsers = Object.values(first.accounts).map(a => a.userId)
    const firstEmails = Object.values(first.accounts).map(a => a.email)
    for (const account of Object.values(second.accounts)) {
      expect(firstUsers).not.includes(account.userId)
      expect(firstEmails).not.includes(account.email)
    }
  })

  it('refuses a database holding an address that is not the mailbox’s', async function () {
    const world = await seed()
    await addEmail(
      the(),
      world.accounts.outsider.userId,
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
