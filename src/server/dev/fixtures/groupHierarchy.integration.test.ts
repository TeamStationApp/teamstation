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
import { refuseRealAddresses } from './baseline'
import { runGroupHierarchy } from './groupHierarchy'

const MAILBOX = 'testmailbox@example.test'
const adminUrl = testDatabaseUrl
const scratchName = `teamstation_group_hierarchy_${Date.now()}`
const scratchUrl = adminUrl.replace(/\/[^/]*$/, `/${scratchName}`)

/** Each group's name without the nonce, and the account that made it. */
const TREE = {
  leagueA: ['leagues', 'Demo League A', 'leagueAdmin'],
  leagueB: ['leagues', 'Demo League B', 'leagueBAdmin'],
  divisionA: ['divisions', 'Demo Regular', 'leagueAdmin'],
  playoffs: ['divisions', 'Demo Playoffs', 'leagueAdmin'],
  divisionB: ['divisions', 'Demo Tournament', 'leagueBAdmin'],
  teamA: ['teams', 'Demo Hawks', 'leagueAdmin'],
  teamB: ['teams', 'Demo Eagles', 'leagueBAdmin'],
  standaloneDivision: ['divisions', 'Demo Standalone', 'standaloneAdmin'],
  standaloneTeam: ['teams', 'Demo Visitors', 'standaloneAdmin']
} as const

describe('the group-hierarchy world', function () {
  this.timeout(120000)

  let adminPool: Pool | undefined
  let db: Kysely<Database> | undefined
  const the = (): Kysely<Database> => {
    if (db == null) throw new Error('no database')
    return db
  }
  const seed = async (): Promise<FixtureManifest> =>
    await runGroupHierarchy({ db: the(), mailbox: MAILBOX, nonce: makeNonce() })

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

  it('makes the accounts, each signing in by password, on the mailbox', async function () {
    const world = await seed()
    expect(world.world).equals('group-hierarchy')
    expect(
      Object.fromEntries(
        Object.entries(world.accounts).map(([role, a]) => [role, a.displayName])
      )
    ).deep.equals({
      leagueAdmin: 'Babe Ruth',
      leagueBAdmin: 'Lou Gehrig',
      standaloneAdmin: 'Mike Trout',
      bystander: 'Ichiro Suzuki',
      nodeAdmin: 'José Alvarez',
      outsider: 'Tim Raines'
    })
    for (const [role, account] of Object.entries(world.accounts)) {
      expect(account.role).equals(role)
      expect(account.email).equals(
        `testmailbox+group-hierarchy-${role.toLowerCase()}-${world.nonce}@example.test`
      )
      const row = await the()
        .selectFrom('users')
        .select(['password_hash', 'is_admin', 'onboarding_step'])
        .where('id', '=', account.userId as never)
        .executeTakeFirstOrThrow()
      expect(readPasswordRecord(row.password_hash), role).not.equals(null)
      expect(row.password_hash).not.includes(account.password)
      expect(row.is_admin, role).equals(role === 'nodeAdmin')
      expect(row.onboarding_step).equals('complete')
    }
  })

  it('builds the league, division and team tree under the nonce', async function () {
    const world = await seed()
    expect(Object.keys(world.ids).sort()).deep.equals(Object.keys(TREE).sort())
    for (const [key, [table, name]] of Object.entries(TREE)) {
      const row = await the()
        .selectFrom(table)
        .select('name')
        .where('id', '=', world.ids[key])
        .executeTakeFirstOrThrow()
      expect(row.name, key).equals(`${name} ${world.nonce}`)
    }
    const divisions = await the()
      .selectFrom('divisions')
      .select(['id', 'league_id', 'starts_on', 'ends_on', 'timezone'])
      .where('id', 'in', [
        world.ids.divisionA,
        world.ids.playoffs,
        world.ids.divisionB,
        world.ids.standaloneDivision
      ])
      .execute()
    const leagueOf = Object.fromEntries(divisions.map(s => [s.id, s.league_id]))
    expect(leagueOf[world.ids.divisionA]).equals(world.ids.leagueA)
    expect(leagueOf[world.ids.playoffs]).equals(world.ids.leagueA)
    expect(leagueOf[world.ids.divisionB]).equals(world.ids.leagueB)
    expect(leagueOf[world.ids.standaloneDivision]).equals(null)
    for (const s of divisions) expect(s.timezone).equals('UTC')
    const parents = await the()
      .selectFrom('division_team_parents')
      .select(['team_id', 'division_id'])
      .where('team_id', 'in', [
        world.ids.teamA,
        world.ids.teamB,
        world.ids.standaloneTeam
      ])
      .execute()
    expect(
      Object.fromEntries(parents.map(p => [p.team_id, p.division_id]))
    ).deep.equals({
      [world.ids.teamA]: world.ids.divisionA,
      [world.ids.teamB]: world.ids.divisionB
    })
    const teams = await the()
      .selectFrom('teams')
      .select(['id', 'league_id', 'kind'])
      .where('id', 'in', [
        world.ids.teamA,
        world.ids.teamB,
        world.ids.standaloneTeam
      ])
      .execute()
    const teamLeague = Object.fromEntries(teams.map(t => [t.id, t.league_id]))
    expect(teamLeague[world.ids.teamA]).equals(world.ids.leagueA)
    expect(teamLeague[world.ids.teamB]).equals(world.ids.leagueB)
    expect(teamLeague[world.ids.standaloneTeam]).equals(null)
    for (const t of teams) expect(t.kind).equals('full')
  })

  it('locks the admin of each level: its creator, directly, and nobody else', async function () {
    const world = await seed()
    const ids = Object.values(world.ids)
    const roles = await the()
      .selectFrom('scope_roles')
      .select(['user_id', 'scope_type', 'scope_id', 'role'])
      .where('scope_id', 'in', ids)
      .execute()
    const userRole = Object.fromEntries(
      Object.entries(world.accounts).map(([role, a]) => [a.userId, role])
    )
    const held = roles
      .map(
        r => `${r.scope_type}:${r.scope_id}:${r.role}:${userRole[r.user_id]}`
      )
      .sort()
    const expected = Object.entries(TREE)
      .map(([key, [table, , by]]) => {
        const kind = table.slice(0, -1)
        return `${kind}:${world.ids[key]}:admin:${by}`
      })
      .sort()
    expect(held).deep.equals(expected)
    // The node administrator, the bystander and the outsider hold no role.
    for (const role of ['nodeAdmin', 'bystander', 'outsider'])
      expect(
        roles.filter(r => r.user_id === world.accounts[role].userId),
        role
      ).deep.equals([])
  })

  it('adds a disjoint copy on a second run with a new nonce', async function () {
    const first = await seed()
    const second = await seed()
    expect(second.nonce).not.equals(first.nonce)
    for (const key of Object.keys(first.ids))
      expect(second.ids[key], key).not.equals(first.ids[key])
    const firstUsers = Object.values(first.accounts).map(a => a.userId)
    for (const account of Object.values(second.accounts)) {
      expect(firstUsers).not.includes(account.userId)
      expect(Object.values(first.accounts).map(a => a.email)).not.includes(
        account.email
      )
    }
    const hawks = await the()
      .selectFrom('teams')
      .select('id')
      .where('name', 'in', [
        `Demo Hawks ${first.nonce}`,
        `Demo Hawks ${second.nonce}`
      ])
      .execute()
    expect(hawks.map(t => t.id).sort()).deep.equals(
      [first.ids.teamA, second.ids.teamA].sort()
    )
  })

  it('refuses a database holding an address that is not the mailbox’s', async function () {
    const world = await seed()
    expect(await refuseRealAddresses(the(), MAILBOX)).includes(
      world.accounts.leagueAdmin.email
    )
    await addEmail(
      the(),
      world.accounts.outsider.userId,
      'someone@example.test',
      { isPrimary: false, source: 'manual' }
    )
    let refusal = ''
    try {
      await refuseRealAddresses(the(), MAILBOX)
    } catch (error) {
      refusal = error instanceof Error ? error.message : String(error)
    }
    expect(refusal).includes('fixtures refuse')
  })
})
