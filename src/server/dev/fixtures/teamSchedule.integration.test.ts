import { expect } from 'chai'
import type { Kysely } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import { migrations } from '../../../migrate/migrations'
import {
  createMigratedDatabase,
  dropScratchDatabase,
  testDatabaseUrl,
  testDatabaseUrlOf
} from '../../../migrate/testDatabase'
import {
  FIRST_ROW,
  LAST_ROW,
  NEXT_ROW,
  PREVIOUS_ROW,
  TEAM_NAME
} from '../../../test/teamScheduleFixture'
import { type Database, makeDatabase } from '../../db/database'
import type { FixtureManifest } from './accounts'
import { refuseRealAddresses } from './baseline'
import { PLAYER_HIGHLIGHTS, runTeamSchedule } from './teamSchedule'

const MAILBOX = 'testmailbox@example.test'
const scratchName = `teamstation_team_schedule_${Date.now()}`
const STATES = ['normal', 'live', 'over', 'empty'] as const

describe('the team-schedule world', function () {
  this.timeout(120000)

  let admin: Pool | undefined
  let db: Kysely<Database> | undefined
  const seeds: FixtureManifest[] = []
  let seededAt = 0
  const the = (): Kysely<Database> => {
    if (db == null) throw new Error('no database')
    return db
  }

  /** A team's games as its schedule lists them: the opponent's line, by date. */
  const rowsOf = async (
    teamId: string
  ): Promise<Array<{ line: string; status: string; at: number }>> => {
    const games = await the()
      .selectFrom('games')
      .innerJoin('teams as home', 'home.id', 'games.home_team_id')
      .innerJoin('teams as away', 'away.id', 'games.away_team_id')
      .select([
        'games.home_team_id as homeId',
        'home.name as homeName',
        'away.name as awayName',
        'games.status as status',
        'games.start_at as startAt'
      ])
      .where(eb =>
        eb.or([
          eb('games.home_team_id', '=', teamId),
          eb('games.away_team_id', '=', teamId)
        ])
      )
      .orderBy('games.start_at')
      .execute()
    return games.map(game => ({
      line:
        game.homeId === teamId ? `vs ${game.awayName}` : `@ ${game.homeName}`,
      status: game.status,
      at: new Date(game.startAt).getTime()
    }))
  }

  before(async function () {
    admin = new Pool({ connectionString: testDatabaseUrl })
    try {
      await admin.query('select 1')
    } catch {
      await admin.end()
      admin = undefined
      this.skip()
      return
    }
    await createMigratedDatabase(admin, scratchName, migrations)
    db = makeDatabase(testDatabaseUrlOf(scratchName))
    seededAt = Date.now()
    for (const nonce of ['aa11bb22', 'cc33dd44'])
      seeds.push(await runTeamSchedule({ db, mailbox: MAILBOX, nonce }))
  })

  after(async function () {
    await db?.destroy()
    if (admin != null) {
      await dropScratchDatabase(admin, scratchName)
      await admin.end()
    }
  })

  it('makes a member and a coach who can sign in, on test addresses', function () {
    for (const seed of seeds) {
      expect(seed.world).equals('team-schedule')
      expect(Object.keys(seed.accounts).sort()).deep.equals(['coach', 'member'])
      for (const account of Object.values(seed.accounts))
        expect(account.email).matches(/^testmailbox\+team-schedule-/)
    }
  })

  it('names every id the specs read', function () {
    for (const { ids } of seeds) {
      for (const state of STATES) {
        expect(ids[`${state}Team`]).matches(/^tem_/)
        expect(ids[`${state}Division`]).matches(/^sea_/)
      }
      expect(ids.player).is.a('string')
      expect(ids.nextGame).matches(/^gam_/)
      expect(ids.liveGame).matches(/^gam_/)
    }
  })

  it('opens the division on the next game, eight behind and six ahead a week apart', async function () {
    for (const { ids } of seeds) {
      const rows = await rowsOf(ids.normalTeam)
      expect(rows).has.length(14)
      expect(rows[0].line).equals(FIRST_ROW)
      expect(rows[7].line).equals(PREVIOUS_ROW)
      expect(rows[8].line).equals(NEXT_ROW)
      expect(rows.slice(0, 8).every(row => row.status === 'final')).equals(true)
      expect(rows.slice(8).every(row => row.status === 'scheduled')).equals(
        true
      )
      expect(rows[7].at).lessThan(seededAt)
      expect(rows[8].at).greaterThan(Date.now())
      expect(rows[9].at - rows[8].at).equals(7 * 86_400_000)
      const next = await the()
        .selectFrom('games')
        .select('home_team_id')
        .where('id', '=', ids.nextGame)
        .executeTakeFirstOrThrow()
      expect(next.home_team_id).equals(ids.normalTeam)
    }
  })

  it('scores the live division’s last game behind now, a pitch thrown', async function () {
    for (const { ids } of seeds) {
      const rows = await rowsOf(ids.liveTeam)
      expect(rows[7]).to.deep.include({
        line: PREVIOUS_ROW,
        status: 'inProgress'
      })
      const pitches = await the()
        .selectFrom('events')
        .select('gumbo')
        .where('gameId', '=', ids.liveGame)
        .execute()
      expect(pitches).has.length(1)
      expect(JSON.stringify(pitches[0].gumbo)).includes('"isPitch":true')
    }
  })

  it('puts the finished division all behind, ending on its last game, and the empty one has none', async function () {
    for (const { ids } of seeds) {
      const over = await rowsOf(ids.overTeam)
      expect(over).has.length(14)
      expect(over.at(-1)!.line).equals(LAST_ROW)
      expect(over.every(row => row.status === 'final')).equals(true)
      expect(over.at(-1)!.at).lessThan(seededAt)
      expect(await rowsOf(ids.emptyTeam)).deep.equals([])
      for (const state of STATES) {
        const team = await the()
          .selectFrom('teams')
          .innerJoin('division_teams', 'division_teams.team_id', 'teams.id')
          .select(['teams.name', 'division_teams.division_id'])
          .where('teams.id', '=', ids[`${state}Team`])
          .executeTakeFirstOrThrow()
        expect(team).deep.equals({
          name: TEAM_NAME,
          division_id: ids[`${state}Division`]
        })
      }
    }
  })

  it('makes the member a plain member of all four, and the coach the normal team’s administrator and coach', async function () {
    for (const { accounts, ids } of seeds) {
      const teams = await the()
        .selectFrom('memberships')
        .select(['team_id', 'role', 'is_player'])
        .where('user_id', '=', accounts.member.userId)
        .execute()
      expect(teams.map(row => row.team_id).sort()).deep.equals(
        STATES.map(state => ids[`${state}Team`]).sort()
      )
      expect(
        teams.every(row => row.role === 'member' && !row.is_player)
      ).equals(true)
      const none = await the()
        .selectFrom('scope_roles')
        .select('id')
        .where('user_id', '=', accounts.member.userId)
        .execute()
      expect(none).deep.equals([])
      const roles = await the()
        .selectFrom('scope_roles')
        .select(['scope_id', 'role'])
        .where('user_id', '=', accounts.coach.userId)
        .orderBy('role')
        .execute()
      expect(roles).deep.equals([
        { scope_id: ids.normalTeam, role: 'admin' },
        { scope_id: ids.normalTeam, role: 'coach' }
      ])
    }
  })

  it('rosters the normal team in full, the player batting right and throwing right', async function () {
    for (const { ids } of seeds) {
      const roster = await the()
        .selectFrom('memberships')
        .select(['is_player'])
        .where('team_id', '=', ids.normalTeam)
        .execute()
      // Fourteen players; the member, the coach, two more coaches and three
      // spectators.
      expect(roster.filter(row => row.is_player)).has.length(14)
      expect(roster).has.length(21)
      const player = await the()
        .selectFrom('users')
        .select(['first_name', 'last_name', 'bats', 'throws'])
        .where('id', '=', ids.player)
        .executeTakeFirstOrThrow()
      expect(player).deep.equals({
        first_name: 'Mookie',
        last_name: 'Betts',
        bats: 'right',
        throws: 'right'
      })
    }
  })

  it('gives the player batting in Spring, pitching only in Fall, and his highlights on video', async function () {
    for (const { ids } of seeds) {
      const lines = await the()
        .selectFrom('game_player_stats')
        .innerJoin(
          'gumbo_ids',
          'gumbo_ids.gumbo_id',
          'game_player_stats.gumbo_id'
        )
        .innerJoin('games', 'games.id', 'game_player_stats.game_id')
        .innerJoin('divisions', 'divisions.id', 'games.division_id')
        .select([
          'divisions.name as division',
          'game_player_stats.pa as pa',
          'game_player_stats.pitch_bf as bf'
        ])
        .where('gumbo_ids.user_id', '=', ids.player)
        .execute()
      const spring = lines.filter(line => line.division === 'Spring')
      const fall = lines.filter(line => line.division === 'Fall')
      expect(spring).has.length(8)
      expect(spring.every(line => line.pa > 0 && line.bf === 0)).equals(true)
      expect(fall).has.length(14)
      expect(fall.every(line => line.bf > 0)).equals(true)
      const credits = await the()
        .selectFrom('eventCredits')
        .innerJoin(
          'gumbo_ids',
          'gumbo_ids.gumbo_id',
          'eventCredits.creditGumboId'
        )
        .innerJoin('events', 'events.id', 'eventCredits.eventId')
        .innerJoin('videos', 'videos.game_id', 'events.gameId')
        .select(['events.startTime', 'videos.start_at', 'videos.duration_sec'])
        .where('gumbo_ids.user_id', '=', ids.player)
        .execute()
      expect(credits).has.length(PLAYER_HIGHLIGHTS)
      for (const credit of credits) {
        const offset =
          new Date(credit.startTime!).getTime() -
          new Date(credit.start_at!).getTime()
        expect(offset).within(1, (credit.duration_sec ?? 0) * 1000)
      }
    }
  })

  it('shares no person, team or game between two seeds', async function () {
    const [one, two] = seeds
    expect(one.nonce).not.equals(two.nonce)
    const owned = (seed: FixtureManifest): string[] => [
      ...Object.values(seed.accounts).map(account => account.userId),
      ...Object.values(seed.ids)
    ]
    const shared = owned(one).filter(id => owned(two).includes(id))
    expect(shared).deep.equals([])
    const opponents = async (seed: FixtureManifest): Promise<string[]> =>
      (
        await the()
          .selectFrom('teams')
          .select('id')
          .where('league_id', '=', seed.ids.league)
          .execute()
      ).map(row => row.id)
    const first = await opponents(one)
    expect(first).has.length(18)
    expect((await opponents(two)).filter(id => first.includes(id))).deep.equals(
      []
    )
  })

  it('writes no address that would make the next world refuse the database', async function () {
    await refuseRealAddresses(the(), MAILBOX)
  })
})
