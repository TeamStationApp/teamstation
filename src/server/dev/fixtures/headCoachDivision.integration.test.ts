import { expect } from 'chai'
import type { Kysely } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import { asGameProposal } from '../../../common/gameApprovals'
import { migrations } from '../../../migrate/migrations'
import { migrateUp } from '../../../migrate/runner'
import {
  dropScratchDatabase,
  testDatabaseUrl
} from '../../../migrate/testDatabase'
import { type Database, makeDatabase } from '../../db/database'
import { proposeGame } from '../../schedule/gameApprovals'
import { type FixtureManifest, makeNonce } from './accounts'
import { refuseRealAddresses } from './baseline'
import { runHeadCoachDivision } from './headCoachDivision'

const MAILBOX = 'testmailbox@example.test'
const scratchName = `teamstation_head_coach_division_${Date.now()}`
const scratchUrl = testDatabaseUrl.replace(/\/[^/]*$/, `/${scratchName}`)

describe('head-coach-division world', function () {
  this.timeout(120000)

  let adminPool: Pool | undefined
  let db: Kysely<Database> | undefined
  const the = (): Kysely<Database> => {
    if (db == null) throw new Error('no database')
    return db
  }

  before(async function () {
    adminPool = new Pool({ connectionString: testDatabaseUrl })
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

  it('seeds the division, its fields and setup, Demo Hawks’ members and the outside head coach, twice over, on test addresses only', async function () {
    const worlds: FixtureManifest[] = [
      await runHeadCoachDivision({
        db: the(),
        mailbox: MAILBOX,
        nonce: makeNonce()
      }),
      await runHeadCoachDivision({
        db: the(),
        mailbox: MAILBOX,
        nonce: makeNonce()
      })
    ]
    for (const world of worlds) {
      const { ids, accounts } = world
      expect(world.world).equals('head-coach-division')
      expect(Object.keys(accounts).sort()).deep.equals([
        'admin',
        'headCoach',
        'outsideAdmin',
        'replacement',
        'visitorsAdmin'
      ])
      expect(accounts.admin.email).matches(
        /^testmailbox\+head-coach-division-admin-/
      )
      expect(ids.teamAName).equals(`Demo Hawks ${world.nonce}`)

      // The admin administers the league, the division and Demo Hawks directly.
      const adminScopes = await the()
        .selectFrom('scope_roles')
        .select(['scope_type', 'scope_id'])
        .where('user_id', '=', accounts.admin.userId)
        .where('role', '=', 'admin')
        .execute()
      for (const scope of [ids.leagueA, ids.divisionA, ids.teamA])
        expect(adminScopes.map(row => row.scope_id)).includes(scope)

      // Seven participants and two exhibition teams in Demo Regular.
      const participants = await the()
        .selectFrom('division_teams')
        .select('team_id')
        .where('division_id', '=', ids.divisionA)
        .execute()
      expect(participants.map(row => row.team_id).sort()).deep.equals(
        [
          ids.teamA,
          ids.owls,
          ids.foxes,
          ids.comets,
          ids.bears,
          ids.rockets,
          ids.otters,
          ids.herons,
          ids.visitors
        ].sort()
      )
      const flags = await the()
        .selectFrom('division_team_flags')
        .select('team_id')
        .where('division_id', '=', ids.divisionA)
        .where('exhibition', '=', true)
        .execute()
      expect(flags.map(row => row.team_id).sort()).deep.equals(
        [ids.otters, ids.herons].sort()
      )

      // The setup: Demo Regular on Field 1 and Harbor Diamond, constraint on.
      const setup = await the()
        .selectFrom('league_schedule_setups')
        .selectAll()
        .where('league_id', '=', ids.leagueA)
        .executeTakeFirstOrThrow()
      expect(setup.avoid_head_coach_conflicts).equals(true)
      expect(setup.division_ids).deep.equals([ids.divisionA])
      expect(setup.field_ids).deep.equals([ids.field, ids.harborField])
      const settings = await the()
        .selectFrom('division_schedule_settings')
        .selectAll()
        .where('division_id', '=', ids.divisionA)
        .executeTakeFirstOrThrow()
      expect(settings.field_ids).deep.equals([ids.field, ids.harborField])
      expect(settings.regular_games).equals(4)
      const claim = await the()
        .selectFrom('venue_claims')
        .selectAll()
        .where('venue_id', '=', ids.venue)
        .executeTakeFirstOrThrow()
      expect([claim.league_id, claim.status]).deep.equals([
        ids.leagueA,
        'approved'
      ])
      const field = await the()
        .selectFrom('venue_fields')
        .selectAll()
        .where('id', '=', ids.field)
        .executeTakeFirstOrThrow()
      expect([field.venue_id, field.name]).deep.equals([ids.venue, 'Field 1'])
      const harbor = await the()
        .selectFrom('venue_fields')
        .selectAll()
        .where('id', '=', ids.harborField)
        .executeTakeFirstOrThrow()
      expect(harbor.venue_id).equals(ids.harborVenue)

      // G1 on Field 1, and the second game after it.
      const games = await the()
        .selectFrom('games')
        .selectAll()
        .where('id', 'in', [ids.g1, ids.secondGame])
        .orderBy('start_at')
        .execute()
      expect(
        games.map(row => [
          row.id,
          row.home_team_id,
          row.away_team_id,
          row.field_id,
          row.field_size
        ])
      ).deep.equals([
        [ids.g1, ids.owls, ids.teamA, ids.field, '50/70'],
        [ids.secondGame, ids.comets, ids.bears, ids.field, '46/60']
      ])

      // Demo Hawks' members, the first one's Yes, his outside designation.
      const members = await the()
        .selectFrom('memberships')
        .select(['user_id', 'is_player'])
        .where('team_id', '=', ids.teamA)
        .where('user_id', 'in', [
          accounts.headCoach.userId,
          accounts.replacement.userId
        ])
        .orderBy('is_player', 'desc')
        .execute()
      expect(members).deep.equals([
        { user_id: accounts.headCoach.userId, is_player: true },
        { user_id: accounts.replacement.userId, is_player: false }
      ])
      const rsvp = await the()
        .selectFrom('game_rsvps')
        .select('response')
        .where('event_id', '=', ids.g1)
        .where('user_id', '=', accounts.headCoach.userId)
        .executeTakeFirstOrThrow()
      expect(rsvp.response).equals('yes')
      const outside = await the()
        .selectFrom('scope_roles')
        .select(['scope_id', 'role', 'is_head_coach'])
        .where('user_id', '=', accounts.headCoach.userId)
        .execute()
      expect(outside).deep.equals([
        { scope_id: ids.teamB, role: 'coach', is_head_coach: true }
      ])
      const headCoaches = await the()
        .selectFrom('scope_roles')
        .select('user_id')
        .where('scope_type', '=', 'team')
        .where('scope_id', '=', ids.teamA)
        .where('is_head_coach', '=', true)
        .execute()
      expect(headCoaches).deep.equals([])

      // The other league's admin books its own two teams at once, as the
      // scenario's outside games are booked.
      const booked = await proposeGame(
        the(),
        { userId: accounts.outsideAdmin.userId, isAdmin: false, scopes: [] },
        asGameProposal({
          sender: { kind: 'division', id: ids.divisionB },
          game: {
            homeTeamId: ids.teamB,
            awayTeamId: ids.rivals,
            divisionId: ids.divisionB,
            startAt: '2027-04-17T14:00:00.000Z',
            endAt: '2027-04-17T15:30:00.000Z',
            venue: null,
            outsideTournament: null,
            status: 'scheduled'
          },
          idempotencyKey: `outside-${world.nonce}`
        })
      )
      expect(booked.status).equals('accepted')
      expect(booked.game_id).not.equals(null)
    }

    const [first, second] = worlds
    for (const role of Object.keys(first.accounts))
      expect(second.accounts[role].userId, role).not.equals(
        first.accounts[role].userId
      )
    for (const id of ['leagueA', 'divisionA', 'teamA', 'teamB', 'venue', 'g1'])
      expect(second.ids[id], id).not.equals(first.ids[id])

    expect(await refuseRealAddresses(the(), MAILBOX)).to.be.an('array')
  })
})
