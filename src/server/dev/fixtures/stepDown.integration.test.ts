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
import { type Database, makeDatabase } from '../../db/database'
import type { FixtureManifest, WorldContext } from './accounts'
import { refuseRealAddresses } from './baseline'
import { runStepDown } from './stepDown'

const MAILBOX = 'testmailbox@example.test'
const adminUrl = testDatabaseUrl
const scratchName = `teamstation_step_down_${Date.now()}`
const scratchUrl = adminUrl.replace(/\/[^/]*$/, `/${scratchName}`)

const TEAMS = ['teamA', 'teamB', 'standaloneTeam', 'onlyTeam']

describe('step-down world', function () {
  this.timeout(240000)

  let adminPool: Pool | undefined
  let db: Kysely<Database> | undefined
  const the = (): Kysely<Database> => {
    if (db == null) throw new Error('no database')
    return db
  }
  const context = (nonce: string): WorldContext => ({
    db: the(),
    mailbox: MAILBOX,
    nonce
  })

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

  /** The roles `role` holds at one level, sorted. */
  async function rolesOf(
    manifest: FixtureManifest,
    role: string,
    level: 'league' | 'division' | 'team',
    key: string
  ): Promise<string[]> {
    return (
      await the()
        .selectFrom('scope_roles')
        .select('role')
        .where('user_id', '=', manifest.accounts[role].userId)
        .where('scope_type', '=', level)
        .where('scope_id', '=', manifest.ids[key])
        .orderBy('role')
        .execute()
    ).map(row => row.role)
  }

  async function teamMembership(
    manifest: FixtureManifest,
    role: string
  ): Promise<{ is_player: boolean } | undefined> {
    return await the()
      .selectFrom('memberships')
      .select('is_player')
      .where('user_id', '=', manifest.accounts[role].userId)
      .where('team_id', '=', manifest.ids.teamA)
      .executeTakeFirst()
  }

  async function divisionMember(
    manifest: FixtureManifest,
    role: string
  ): Promise<boolean> {
    return (
      (await the()
        .selectFrom('division_members')
        .select('id')
        .where('user_id', '=', manifest.accounts[role].userId)
        .where('division_id', '=', manifest.ids.divisionA)
        .executeTakeFirst()) != null
    )
  }

  /** Every role, membership and person the step-down scenarios read. */
  async function expectStepDown(manifest: FixtureManifest): Promise<void> {
    const { accounts, ids, nonce } = manifest
    expect(manifest.world).equals('step-down')
    expect(accounts.scorekeeper.userId).equals(accounts.teamOnly.userId)
    expect(accounts.scorekeeper.role).equals('scorekeeper')
    expect(accounts.songkeeper.userId).equals(accounts.standaloneAdmin.userId)
    expect(accounts.videographer.userId).equals(accounts.emptyHome.userId)
    expect(accounts.scorekeeper.displayName).equals(`Ichiro Suzuki ${nonce}`)
    expect(accounts.videographer.displayName).equals(`Tim Raines ${nonce}`)
    expect(accounts.playerScorekeeper.displayName).equals(
      `Kirby Puckett ${nonce}`
    )
    expect(accounts.coach.displayName).equals(`Cal Ripken ${nonce}`)
    for (const role of ['playerScorekeeper', 'coach']) {
      expect(accounts[role].email).includes(`+step-down-${role}-`.toLowerCase())
      const email = await the()
        .selectFrom('user_emails')
        .select('verified_at')
        .where('user_id', '=', accounts[role].userId)
        .executeTakeFirstOrThrow()
      expect(email.verified_at).not.equals(null)
    }

    expect(await rolesOf(manifest, 'scorekeeper', 'team', 'teamA')).deep.equals(
      ['scorekeeper']
    )
    expect(
      await rolesOf(manifest, 'videographer', 'team', 'teamA')
    ).deep.equals(['videographer'])
    expect(await rolesOf(manifest, 'songkeeper', 'team', 'teamA')).deep.equals([
      'songkeeper'
    ])
    expect(
      await rolesOf(manifest, 'songkeeper', 'division', 'divisionA')
    ).deep.equals(['videographer'])
    expect(
      await rolesOf(manifest, 'scorekeeper', 'division', 'divisionA')
    ).deep.equals([])
    expect(
      await rolesOf(manifest, 'videographer', 'league', 'leagueA')
    ).deep.equals(['videographer'])
    expect(
      await rolesOf(manifest, 'playerScorekeeper', 'team', 'teamA')
    ).deep.equals(['scorekeeper'])
    expect(await rolesOf(manifest, 'coach', 'team', 'teamA')).deep.equals([
      'coach'
    ])

    for (const role of ['scorekeeper', 'videographer', 'songkeeper', 'coach'])
      expect(await teamMembership(manifest, role), role).deep.equals({
        is_player: false
      })
    expect(await teamMembership(manifest, 'playerScorekeeper')).deep.equals({
      is_player: true
    })
    const player = await the()
      .selectFrom('memberships')
      .select(['user_id', 'team_id'])
      .where('id', '=', ids.playerMembership)
      .executeTakeFirstOrThrow()
    expect(player).deep.equals({
      user_id: accounts.playerScorekeeper.userId,
      team_id: ids.teamA
    })
    for (const role of ['scorekeeper', 'songkeeper', 'playerScorekeeper'])
      expect(await divisionMember(manifest, role), role).equals(true)
    expect(ids.divisionAName).equals(`Demo Regular ${nonce}`)
  }

  function made(manifest: FixtureManifest): {
    users: string[]
    teams: string[]
  } {
    return {
      users: Object.values(manifest.accounts).map(a => a.userId),
      teams: TEAMS.map(key => manifest.ids[key])
    }
  }

  it('seeds the step-down roles on league-pair, twice without a collision', async function () {
    const first = await runStepDown(context('e5e5e5e5'))
    const second = await runStepDown(context('f6f6f6f6'))
    expect(first.nonce).equals('e5e5e5e5')
    for (const manifest of [first, second]) await expectStepDown(manifest)
    const a = made(first)
    const b = made(second)
    expect(a.users.filter(id => b.users.includes(id))).deep.equals([])
    expect(a.teams.filter(id => b.teams.includes(id))).deep.equals([])
    await refuseRealAddresses(the(), MAILBOX)
  })
})
