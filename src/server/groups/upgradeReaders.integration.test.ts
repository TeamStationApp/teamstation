import { expect } from 'chai'
import { sql } from 'kysely'
import { afterEach, describe, it } from 'mocha'
import { Pool } from 'pg'

import { TeamStationClient } from '../../common/api'
import { userIdOfGumbo } from '../../common/userId'
import { migrations } from '../../migrate/migrations'
import { migrateDown, migrateUp } from '../../migrate/runner'
import { testDatabaseUrl } from '../../migrate/testDatabase'
import { type AccountHarness, accountHarness } from '../../test/accountHarness'
import { type GroupFixture, groupFixture } from '../../test/groupFixtures'
import { createSession } from '../auth/sessions'
import { ownershipPreflight } from './ownershipPreflight'

describe('upgraded ownership reads and current competition projections', function () {
  this.timeout(60000)
  let h: AccountHarness | undefined
  let f: GroupFixture | undefined
  afterEach(async () => {
    await h?.close()
    await f?.h.close()
    h = undefined
    f = undefined
  })

  for (const ambiguous of [false, true])
    it(`preserves authenticated legacy access until an atomic ${ambiguous ? 'explicitly resolved' : 'ready'} ownership cutover`, async () => {
      h = await accountHarness(
        undefined,
        undefined,
        undefined,
        undefined,
        migrations.filter(migration => migration.name < '066')
      )
      await h.db
        .insertInto('users')
        .values({
          id: '103',
          legacyId: 'usr_demo_upgrade_staff',
          display_name: 'Mike Trout',
          login_enabled: true
        })
        .execute()
      // An account, so one that signs in by an address.
      await h.db
        .insertInto('user_emails')
        .values({
          id: 'email_demo_upgrade_staff',
          user_id: '103',
          email: 'trout@example.com',
          is_primary: true,
          verified_at: new Date(),
          source: 'manual'
        })
        .execute()
      h.tokens.set(
        103,
        (await createSession(h.db, '103', 'demo-upgrade')).token
      )
      const result = await sql<{
        name: string
      }>`select current_database() as name`.execute(h.db)
      const pool = new Pool({
        connectionString: testDatabaseUrl.replace(
          /\/[^/]*$/,
          '/' + result.rows[0].name
        )
      })
      try {
        // Back to 142's seasons, whatever follows 143.
        await migrateDown(
          pool,
          migrations,
          migrations.filter(m => m.name >= '143seasonsToDivisions').length
        )
        await h.db
          .updateTable('memberships')
          .set({ role: 'owner' })
          .where('team_id', '=', 'tem_account')
          .execute()
        // Before 066, under the names and values of that schema.
        const legacy = [
          {
            id: 'sea_demo_upgrade_a',
            name: 'Demo Legacy Regular',
            roleId: 'role_demo_upgrade_a',
            adminId: '102'
          },
          ...(ambiguous
            ? [
                {
                  id: 'sea_demo_upgrade_b',
                  name: 'Demo Legacy Other',
                  roleId: 'role_demo_upgrade_b',
                  adminId: '103'
                }
              ]
            : [])
        ]
        for (const each of legacy) {
          await pool.query(
            `insert into seasons (id, name, year, starts_on, ends_on)
            values ($1, $2, 2026, '2026-03-01', '2026-05-31')`,
            [each.id, each.name]
          )
          await pool.query(
            `insert into season_teams (season_id, team_id) values ($1, 'tem_account')`,
            [each.id]
          )
          await pool.query(
            `insert into scope_roles (id, scope_type, scope_id, user_id, role)
            values ($1, 'season', $2, $3, 'admin')`,
            [each.roleId, each.id, each.adminId]
          )
        }
        await migrateUp(pool, migrations)
      } finally {
        await pool.end()
      }
      const reader = new TeamStationClient({
        baseUrl: h.origin + '/api/v1',
        token: h.tokens.get(102)
      })
      expect((await reader.myRoles()).teams.tem_account).includes('admin')
      expect(
        (await h.request('GET', '/teams/tem_account/roster', undefined, 102))
          .status
      ).equals(200)
      expect(
        await h.db.selectFrom('division_team_parents').selectAll().execute()
      ).length(0)
      const dry = await ownershipPreflight(h.db, { dryRun: true })
      expect(dry.ready).equals(!ambiguous)
      if (ambiguous) {
        expect(
          (await ownershipPreflight(h.db, { dryRun: false })).ready
        ).equals(false)
        expect((await reader.myRoles()).teams.tem_account).includes('admin')
        expect(
          (await h.request('GET', '/teams/tem_account/roster', undefined, 103))
            .status
        ).equals(200)
      }
      const applied = await ownershipPreflight(h.db, {
        dryRun: false,
        ...(ambiguous
          ? {
              choices: [
                {
                  teamId: 'tem_account',
                  parentDivisionIds: ['sea_demo_upgrade_a']
                }
              ]
            }
          : {})
      })
      expect(applied.ready).equals(true)
      expect((await reader.myRoles()).teams.tem_account).includes('admin')
      expect(
        (await h.request('GET', '/teams/tem_account/roster', undefined, 102))
          .status
      ).equals(200)
      // Not made a member by the cutover: what is kept for members is
      // refused them.
      if (ambiguous)
        expect(
          (await h.request('GET', '/teams/tem_account/stats', undefined, 103))
            .status
        ).equals(403)
    })

  it('never expands a visiting roster with host spectators and removes inactive membership from all current selectors while preserving games', async () => {
    f = await groupFixture()
    await f.h.db
      .insertInto('division_members')
      .values({
        id: 'membership_demo_host_spectator',
        division_id: f.divisionB,
        user_id: userIdOfGumbo(104)
      })
      .execute()
    const ownRoster = async (): Promise<unknown[]> =>
      (await (
        await f!.h.request('GET', `/teams/${f!.teamA}/roster`, undefined, 101)
      ).json()) as unknown[]
    const before = await ownRoster()
    const sent = await f.h.request(
      'POST',
      '/relationship-requests',
      {
        kind: 'participation',
        sender: { kind: 'division', id: f.divisionB },
        divisionId: f.divisionB,
        teamId: f.teamA,
        idempotencyKey: 'demo-reader-join'
      },
      102
    )
    expect(sent.status).equals(201)
    const request = (await sent.json()) as { id: string }
    expect(
      (
        await f.h.request(
          'POST',
          `/relationship-requests/${request.id}/accept`,
          {},
          101
        )
      ).status
    ).equals(200)
    expect(await ownRoster()).deep.equals(before)
    const host = new TeamStationClient({
      baseUrl: f.h.origin + '/api/v1',
      token: f.h.tokens.get(102)
    })
    expect(
      (await host.divisionTeams(f.divisionB)).map(team => team.id)
    ).includes(f.teamA)
    // A division counts every team in it: the team it manages and the one now
    // competing.
    expect(
      (await host.divisions()).find(division => division.id === f!.divisionB)
        ?.teams
    ).equals(2)
    await f.h.db
      .insertInto('games')
      .values({
        id: 'gam_demo_retained_after_exit',
        home_team_id: f.teamA,
        away_team_id: f.teamB,
        division_id: f.divisionB,
        start_at: new Date('2027-04-01T19:00:00Z'),
        status: 'final',
        home_score: 3,
        away_score: 2
      })
      .execute()
    expect(
      (
        await f.h.request(
          'DELETE',
          `/divisions/${f.divisionB}/memberships/${f.teamA}`,
          undefined,
          101
        )
      ).status
    ).equals(200)
    // The division's own page still lists the team, because it played there;
    // the scheduling selectors and competition below no longer do.
    expect(
      (await host.divisionTeams(f.divisionB)).map(team => team.id)
    ).includes(f.teamA)
    const summary = (await host.divisions()).find(
      division => division.id === f!.divisionB
    )!
    expect(summary.teams).equals(2)
    expect(summary.games).equals(1)
    expect((await host.standings(f.divisionB)).map(row => row.teamId)).includes(
      f.teamA
    )
    const selector = (await (
      await f.h.request('GET', `/teams?division=${f.divisionB}`, undefined, 102)
    ).json()) as Array<{ id: string }>
    expect(selector.map(team => team.id)).not.includes(f.teamA)
    const filtered = (await (
      await f.h.request('GET', `/divisions?team=${f.teamA}`, undefined, 101)
    ).json()) as Array<{ id: string }>
    expect(filtered.map(division => division.id)).not.includes(f.divisionB)
    // Demo Tournament manages Demo Eagles, so they still play there.
    expect(
      (
        await host.group({ kind: 'division', id: f.divisionB })
      ).competingTeams.map(team => team.id)
    ).deep.equals([f.teamB])
    expect(
      (
        await f.h.request(
          'GET',
          '/games/gam_demo_retained_after_exit',
          undefined,
          101
        )
      ).status
    ).equals(200)
  })
})
