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
import {
  runGroupCorners,
  runGroupReview,
  runGroupReviewCatalog,
  runLeaguePair
} from './leaguePair'

const MAILBOX = 'testmailbox@example.test'
const adminUrl = testDatabaseUrl
const scratchName = `teamstation_league_pair_${Date.now()}`
const scratchUrl = adminUrl.replace(/\/[^/]*$/, `/${scratchName}`)

const GROUPS = {
  leagues: ['leagueA', 'leagueB'],
  divisions: ['divisionA', 'playoffs', 'divisionB', 'standaloneDivision'],
  teams: ['teamA', 'teamB', 'standaloneTeam', 'onlyTeam']
} as const

const LEAGUE_PAIR_ROLES = [
  'leagueAdmin',
  'hostAdmin',
  'standaloneAdmin',
  'teamOnly',
  'siteAdmin',
  'emptyHome'
]

describe('league-pair worlds', function () {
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

  /**
   * Every group, person and grant `league-pair` promises, in `manifest`. A
   * world built on it adds rows of its own (`group-corners` puts Demo Hawks
   * under Demo Playoffs too, `group-review` gives `leagueAdmin` fifty-one more
   * divisions), which its own test checks, so they are left out here.
   */
  async function expectLeaguePair(manifest: FixtureManifest): Promise<void> {
    const { accounts, ids, nonce } = manifest
    const added = new Set(ids.manyDivisions?.split(',') ?? [])
    for (const role of LEAGUE_PAIR_ROLES) {
      expect(accounts, role).to.have.property(role)
      expect(accounts[role].displayName.endsWith(` ${nonce}`)).equals(true)
      expect(accounts[role].email).includes(
        `+${manifest.world}-${role}-`.toLowerCase()
      )
    }
    for (const [table, keys] of Object.entries(GROUPS))
      for (const key of keys) {
        const row = await the()
          .selectFrom(table as 'leagues' | 'divisions' | 'teams')
          .select(['id', 'name'])
          .where('id', '=', ids[key])
          .executeTakeFirstOrThrow()
        expect(row.name).equals(ids[`${key}Name`])
        expect(row.name.endsWith(` ${nonce}`)).equals(true)
      }
    const users = LEAGUE_PAIR_ROLES.map(role => accounts[role].userId)
    const emails = await the()
      .selectFrom('user_emails')
      .select(['user_id', 'verified_at'])
      .where('user_id', 'in', users)
      .execute()
    expect(emails).length(users.length)
    expect(emails.every(row => row.verified_at != null)).equals(true)
    const people = await the()
      .selectFrom('users')
      .select(['id', 'is_admin', 'onboarding_step'])
      .where('id', 'in', users)
      .execute()
    expect(people.filter(row => row.is_admin).map(row => row.id)).deep.equals([
      accounts.siteAdmin.userId
    ])
    expect(people.every(row => row.onboarding_step === 'complete')).equals(true)
    const roles = await the()
      .selectFrom('scope_roles')
      .select(['user_id', 'scope_type', 'scope_id', 'role'])
      .where('user_id', 'in', users)
      .execute()
    const administers = (role: string): string[] =>
      roles
        .filter(
          row =>
            row.user_id === accounts[role].userId &&
            row.role === 'admin' &&
            !added.has(row.scope_id)
        )
        .map(row => row.scope_id)
        .sort()
    expect(administers('leagueAdmin')).deep.equals(
      [ids.leagueA, ids.divisionA, ids.playoffs, ids.teamA].sort()
    )
    expect(administers('hostAdmin')).deep.equals(
      [ids.leagueB, ids.divisionB, ids.teamB].sort()
    )
    expect(administers('standaloneAdmin')).deep.equals(
      [ids.standaloneDivision, ids.standaloneTeam].sort()
    )
    expect(administers('teamOnly')).deep.equals([ids.onlyTeam])
    expect(administers('siteAdmin')).deep.equals([])
    expect(administers('emptyHome')).deep.equals([])
    const extraParents =
      manifest.world === 'group-corners'
        ? [{ team_id: ids.teamA, division_id: ids.playoffs }]
        : []
    expect(
      await the()
        .selectFrom('division_team_parents')
        .select(['team_id', 'division_id'])
        .where('team_id', 'in', [ids.teamA, ids.teamB])
        .orderBy('division_id')
        .execute()
    ).deep.members([
      { team_id: ids.teamA, division_id: ids.divisionA },
      { team_id: ids.teamB, division_id: ids.divisionB },
      ...extraParents
    ])
    const divisions = await the()
      .selectFrom('divisions')
      .select(['id', 'league_id'])
      .where('id', 'in', [ids.divisionA, ids.playoffs, ids.divisionB])
      .execute()
    expect(
      Object.fromEntries(divisions.map(row => [row.id, row.league_id]))
    ).deep.equals({
      [ids.divisionA]: ids.leagueA,
      [ids.playoffs]: ids.leagueA,
      [ids.divisionB]: ids.leagueB
    })
    const expired = await the()
      .selectFrom('group_requests')
      .select(['kind', 'status', 'expires_at', 'sender_id'])
      .where('id', '=', ids.expiredParticipation)
      .executeTakeFirstOrThrow()
    expect(expired.kind).equals('participation')
    expect(expired.status).equals('pending')
    expect(expired.sender_id).equals(accounts.hostAdmin.userId)
    expect(expired.expires_at.getTime()).lessThan(Date.now())
  }

  /** The users and teams a manifest made, to show two seeds share none. */
  function made(manifest: FixtureManifest): {
    users: string[]
    teams: string[]
  } {
    const users = Object.values(manifest.accounts).map(a => a.userId)
    if (manifest.ids.importedUserId != null)
      users.push(manifest.ids.importedUserId)
    const teams = GROUPS.teams.map(key => manifest.ids[key])
    return { users, teams }
  }

  function expectDisjoint(
    first: FixtureManifest,
    second: FixtureManifest
  ): void {
    const a = made(first)
    const b = made(second)
    expect(a.users.filter(id => b.users.includes(id))).deep.equals([])
    expect(a.teams.filter(id => b.teams.includes(id))).deep.equals([])
    expect(first.nonce).not.equals(second.nonce)
  }

  it('league-pair seeds its leagues, people and expired invitation, twice without a collision', async function () {
    const first = await runLeaguePair(context('a1a1a1a1'))
    const second = await runLeaguePair(context('b2b2b2b2'))
    expect(first.world).equals('league-pair')
    expect(first.nonce).equals('a1a1a1a1')
    for (const manifest of [first, second]) await expectLeaguePair(manifest)
    expectDisjoint(first, second)
    expect(first.ids.teamAName).equals('Demo Hawks a1a1a1a1')
    await refuseRealAddresses(the(), MAILBOX)
  })

  it('group-corners adds the playoff parent, the scoped people and the spectator', async function () {
    const first = await runGroupCorners(context('c3c3c3c3'))
    const second = await runGroupCorners(context('d4d4d4d4'))
    expect(first.world).equals('group-corners')
    for (const manifest of [first, second]) {
      await expectLeaguePair(manifest)
      const { accounts, ids } = manifest
      expect(
        (
          await the()
            .selectFrom('division_team_parents')
            .select('division_id')
            .where('team_id', '=', ids.teamA)
            .execute()
        )
          .map(row => row.division_id)
          .sort()
      ).deep.equals([ids.divisionA, ids.playoffs].sort())
      const expected: Array<[string, string, string]> = [
        ['cornerLeagueAdmin', ids.leagueA, 'admin'],
        ['cornerRegularAdmin', ids.divisionA, 'admin'],
        ['cornerPlayoffAdmin', ids.playoffs, 'admin'],
        ['cornerTeamAdmin', ids.teamA, 'admin'],
        ['cornerHostAdmin', ids.divisionB, 'admin'],
        ['cornerEaglesAdmin', ids.teamB, 'admin'],
        ['cornerScorekeeper', ids.teamA, 'scorekeeper']
      ]
      for (const [role, scope, grant] of expected) {
        expect(accounts, role).to.have.property(role)
        expect(
          await the()
            .selectFrom('scope_roles')
            .select(['scope_id', 'role'])
            .where('user_id', '=', accounts[role].userId)
            .execute()
        ).deep.equals([{ scope_id: scope, role: grant }])
      }
      expect(
        await the()
          .selectFrom('division_members')
          .select(['division_id', 'user_id'])
          .where('id', '=', ids.spectatorMembership)
          .executeTakeFirstOrThrow()
      ).deep.equals({
        division_id: ids.divisionB,
        user_id: accounts.teamOnly.userId
      })
    }
    expectDisjoint(first, second)
    await refuseRealAddresses(the(), MAILBOX)
  })

  for (const [world, run] of [
    ['group-review', runGroupReview],
    ['group-review-catalog', runGroupReviewCatalog]
  ] as const)
    it(`${world} adds the many divisions, the full inbox, the imported address and the player`, async function () {
      const first = await run(context(`e5e5e5${world.length}`))
      const second = await run(context(`f6f6f6${world.length}`))
      expect(first.world).equals(world)
      for (const manifest of [first, second]) {
        await expectLeaguePair(manifest)
        const { accounts, ids } = manifest
        const divisions = ids.manyDivisions.split(',')
        expect(divisions).length(51)
        expect(ids.manyDivisionsCount).equals('51')
        const owned = await the()
          .selectFrom('scope_roles')
          .innerJoin('divisions', 'divisions.id', 'scope_roles.scope_id')
          .select(['divisions.id', 'divisions.league_id'])
          .where('scope_roles.user_id', '=', accounts.leagueAdmin.userId)
          .where('scope_roles.scope_type', '=', 'division')
          .where('scope_roles.role', '=', 'admin')
          .execute()
        expect(owned.length).greaterThan(50)
        expect(owned.every(row => row.league_id === ids.leagueA)).equals(true)
        expect(owned.map(row => row.id)).to.include.members(divisions)

        const pending = ids.pendingParticipations.split(',')
        expect(pending).length(30)
        expect(ids.pendingParticipationCount).equals('30')
        const requests = await the()
          .selectFrom('group_requests')
          .select(['id', 'status', 'expires_at', 'sender_scope_id', 'terms'])
          .where('id', 'in', pending)
          .execute()
        expect(requests).length(30)
        for (const request of requests) {
          expect(request.status).equals('pending')
          expect(request.sender_scope_id).equals(ids.divisionA)
          expect(request.expires_at.getTime()).greaterThan(Date.now())
          expect(request.terms).property('teamId', ids.standaloneTeam)
        }

        const imported = await the()
          .selectFrom('users')
          .innerJoin('user_emails', 'user_emails.user_id', 'users.id')
          .select([
            'users.login_enabled',
            'users.display_name',
            'user_emails.email',
            'user_emails.source',
            'user_emails.verified_at'
          ])
          .where('users.id', '=', ids.importedUserId)
          .executeTakeFirstOrThrow()
        expect(imported).deep.equals({
          login_enabled: false,
          display_name: ids.importedName,
          email: ids.importedStoredEmail,
          source: 'import',
          verified_at: null
        })
        expect(ids.importedStoredEmail).not.equals(ids.importedEmail)
        expect(ids.importedStoredEmail.toLowerCase()).equals(ids.importedEmail)
        const invitation = await the()
          .selectFrom('group_requests')
          .select(['kind', 'status', 'sender_id', 'terms'])
          .where('id', '=', ids.importedInvitation)
          .executeTakeFirstOrThrow()
        expect(invitation.kind).equals('person')
        expect(invitation.status).equals('pending')
        expect(invitation.sender_id).equals(accounts.leagueAdmin.userId)
        expect(invitation.terms).property('recipientEmail', ids.importedEmail)
        expect(ids.importedInviteCode.length).greaterThan(0)
        expect(
          await the()
            .selectFrom('scope_roles')
            .select('id')
            .where('user_id', '=', ids.importedUserId)
            .execute()
        ).deep.equals([])

        expect(
          await the()
            .selectFrom('memberships')
            .select(['user_id', 'team_id', 'is_player'])
            .where('id', '=', ids.teamPlayerMembership)
            .executeTakeFirstOrThrow()
        ).deep.equals({
          user_id: accounts.teamPlayer.userId,
          team_id: ids.teamA,
          is_player: true
        })
      }
      expectDisjoint(first, second)
      await refuseRealAddresses(the(), MAILBOX)
    })
})
