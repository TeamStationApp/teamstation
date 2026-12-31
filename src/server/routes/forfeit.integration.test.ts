import { readFileSync } from 'node:fs'

import { expect } from 'chai'
import { type Selectable, sql } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Client } from 'pg'

import { asGameDetail, TeamStationClient } from '../../common/api'
import { type ApiKeyPermission, asApiKey } from '../../common/apiKeys'
import { HttpError } from '../../common/errors'
import { asPostEventsBody } from '../../common/gumboPlay'
import { makeId } from '../../common/ids'
import {
  allowsForfeit,
  asForfeitAnswer,
  asGameForfeit,
  type ForfeitAnswer,
  type GameForfeit,
  type OfficialResult
} from '../../common/officialResult'
import type { ScoringAction } from '../../common/scoring/actions'
import { storedRecordOf } from '../../common/scoring/gumbo'
import { ScoringSession } from '../../common/scoring/session'
import { setupOf } from '../../common/scoring/state'
import { userIdOfGumbo } from '../../common/userId'
import { testDatabaseUrlOf } from '../../migrate/testDatabase'
import { type GroupFixture, groupFixture } from '../../test/groupFixtures'
import { insertFixtureUsers } from '../../test/insertFixtureUsers'
import { recordStatements } from '../../test/pgStatements'
import { addPerson, type Person } from '../../test/scoreboardKit'
import { game as fixture, TEAMS } from '../../test/scoringGames'
import { lockPlayerEdits } from '../admin/people'
import { createSession } from '../auth/sessions'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import {
  FORFEIT_KEEPS_PLAYS,
  gamePlaysDigest,
  postGamePlays
} from '../events/postPlays'
import { resolvedGame } from '../gameRules/loadGameRules'
import { FORFEIT_HELD, SCORED_ELSEWHERE } from '../games/resetSwap'
import { swapGameSides } from '../games/swapSides'
import { openApiDocument } from '../openapi'
import { scheduleGames } from '../schedule/scheduleGames'
import { GAME_CHANGES_CHANNEL } from '../socket/gameChanges'
import {
  SCREEN_SCOPES_CHANNEL,
  type ScreenScopePayload
} from '../socket/syncRevision'
import { teamRecords } from '../stats/records'
import { apiKeyRoutes } from './apiKeys'
import { forfeitAllowed, forfeitRoutes } from './forfeit'
import { gameRulesRoutes } from './gameRules'

/**
 * The forfeit routes on `groupFixture`. Demo Regular plays USA Softball
 * slowpitch, men's C (a 7–0 forfeit); Demo Playoffs, of the same league,
 * plays Baseball (9–0) and holds the games TeamStation scores. Tim Raines
 * (106) administers Demo Regular; 107 administers Demo League A and
 * nothing under it; 108 administers the Hawks and 109 the Robins, and
 * Ichiro (104) is a member of the Hawks; José Alvarez (105) is a site
 * admin; 102 sees none of it. Mike Trout (103) keeps the Hosts' score.
 */
type GameRow = Selectable<Database['games']>

const SLOWPITCH = { set: 'usaSoftball' }
const DIVISION_ADMIN = 106
const LEAGUE_ADMIN = 107
const HOME_ADMIN = 108
const AWAY_ADMIN = 109
const MEMBER = 104
const SITE_ADMIN = 105
const OUTSIDER = 102
const SCORER = 103

const NONE = {
  official_result: null,
  forfeiting_team_id: null,
  official_home_score: null,
  official_away_score: null
}

interface Heard {
  channel: string
  payload: Record<string, unknown>
}

describe('forfeiting a game', function () {
  this.timeout(180000)
  let f: GroupFixture
  let databaseUrl = ''
  let listener: Client | undefined
  let heard: Heard[] = []
  /** The Robins, the Hawks' opponent in Demo Regular. */
  let robins = ''
  let posts: number[] = []

  const call = async (
    method: string,
    path: string,
    body?: unknown,
    user: number | string = DIVISION_ADMIN
  ): Promise<Response> => await f.h.request(method, path, body, user)
  const forfeit = async (
    gameId: string,
    body: unknown,
    user: number | string = DIVISION_ADMIN
  ): Promise<Response> =>
    await call('POST', `/games/${gameId}/forfeit`, body, user)
  const undo = async (
    gameId: string,
    user: number | string = DIVISION_ADMIN
  ): Promise<Response> =>
    await call('DELETE', `/games/${gameId}/forfeit`, undefined, user)
  const answerOf = async (response: Response): Promise<ForfeitAnswer> => {
    const text = await response.text()
    expect(response.status, text).equals(200)
    return asForfeitAnswer(JSON.parse(text))
  }
  const messageOf = async (response: Response): Promise<string> =>
    ((await response.json()) as { message: string }).message
  const row = async (gameId: string): Promise<GameRow> =>
    await f.h.db
      .selectFrom('games')
      .selectAll()
      .where('id', '=', gameId)
      .executeTakeFirstOrThrow()
  const officialOf = async (
    gameId: string
  ): Promise<Pick<GameRow, keyof typeof NONE | 'status'>> => {
    const game = await row(gameId)
    return {
      status: game.status,
      official_result: game.official_result,
      forfeiting_team_id: game.forfeiting_team_id,
      official_home_score: game.official_home_score,
      official_away_score: game.official_away_score
    }
  }
  const eventsOf = async (gameId: string): Promise<unknown[]> =>
    await f.h.db
      .selectFrom('events')
      .select(['id', 'atBatIndex', 'gumbo'])
      .where('gameId', '=', gameId)
      .orderBy('atBatIndex')
      .execute()
  const detailOf = async (
    gameId: string,
    user = MEMBER
  ): Promise<ReturnType<typeof asGameDetail>> => {
    const response = await call('GET', `/games/${gameId}`, undefined, user)
    expect(response.status).equals(200)
    return asGameDetail(await response.json())
  }
  const grant = async (
    user: number,
    scopeType: 'league' | 'division' | 'team',
    scopeId: string,
    role: 'admin' | 'coach' | 'scorekeeper'
  ): Promise<void> => {
    await f.h.db
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: userIdOfGumbo(user),
        scope_type: scopeType,
        scope_id: scopeId,
        role,
        granted_by: userIdOfGumbo(101),
        granted_at: new Date()
      })
      .execute()
  }
  const member = async (user: number, teamId: string): Promise<void> => {
    await f.h.db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: userIdOfGumbo(user),
        team_id: teamId,
        role: 'member',
        joined_at: new Date()
      })
      .execute()
  }
  /** A team's place in a division, joined well before any game here unless said. */
  const joins = async (
    divisionId: string,
    teamId: string,
    active = true,
    joinedAt = new Date('2026-01-01T00:00:00Z')
  ): Promise<void> => {
    await f.h.db
      .insertInto('division_teams')
      .values({
        division_id: divisionId,
        team_id: teamId,
        active,
        joined_at: joinedAt
      })
      .execute()
  }
  /** A team active in a division, which plays its games for it. */
  const teamIn = async (divisionId: string, name: string): Promise<string> => {
    const id = makeId('team')
    await f.h.db.insertInto('teams').values({ id, name }).execute()
    await joins(divisionId, id)
    return id
  }
  /** An account of its own, signed in. */
  const person = async (id: number): Promise<number> => {
    await insertFixtureUsers(f.h.db, {
      id,
      legacyId: `usr_forfeit_${id}`,
      display_name: 'Babe Ruth',
      login_enabled: true,
      email: `forfeit${id}@example.com`,
      emailId: `email_forfeit_${id}`
    })
    f.h.tokens.set(
      id,
      (await createSession(f.h.db, userIdOfGumbo(id), 'forfeit-fixture')).token
    )
    return id
  }
  let hour = 0
  /** A game between two teams, a fresh hour apart from every other. */
  const makeGame = async (
    values: Partial<{
      home: string
      away: string
      divisionId: string | null
      status: 'scheduled' | 'inProgress' | 'final' | 'cancelled'
      homeScore: number | null
      awayScore: number | null
      startAt: Date
      /** The Auto-Scheduler's other division, and whether it counts in both. */
      cross: string
      countsInBoth: boolean
      notes: string
      arrivalTimeDelta: number
    }> = {}
  ): Promise<string> => {
    const id = makeId('game')
    hour += 1
    await f.h.db
      .insertInto('games')
      .values({
        id,
        home_team_id: values.home ?? f.teamA,
        away_team_id: values.away ?? robins,
        division_id:
          values.divisionId === undefined ? f.divisionA : values.divisionId,
        status: values.status ?? 'scheduled',
        home_score: values.homeScore ?? null,
        away_score: values.awayScore ?? null,
        cross_division_id: values.cross ?? null,
        counts_in_both: values.countsInBoth ?? false,
        notes: values.notes ?? null,
        arrival_time_delta: values.arrivalTimeDelta ?? null,
        start_at:
          values.startAt ?? new Date(Date.UTC(2027, 3, 1) + hour * 3_600_000),
        updated_at: new Date('2020-01-01T00:00:00Z')
      })
      .execute()
    return id
  }

  /** The scorer's app against the routes, each post's status kept. */
  const client = (user = SCORER): TeamStationClient =>
    new TeamStationClient({
      baseUrl: `${f.h.origin}/api/v1`,
      token: f.h.tokens.get(user),
      fetch: async (input, init) => {
        const response = await fetch(input, init)
        const url = input instanceof Request ? input.url : input.toString()
        if (init?.method === 'POST' && url.includes('/events'))
          posts.push(response.status)
        return response
      }
    })
  const open = async (gameId: string): Promise<ScoringSession> => {
    const app = client()
    return await ScoringSession.open(
      {
        load: async id => await app.gameEvents(id),
        save: async (id, change, handoff) =>
          await app.saveGameEvents(id, change, handoff)
      },
      gameId,
      {
        gamePk: gameId,
        teams: TEAMS,
        setup: setupOf(fixture()),
        rules: (await resolvedGame(f.h.db, gameId)).rules
      },
      { setTimer: () => null, clearTimer: () => undefined }
    )
  }
  const score = async (
    session: ScoringSession,
    actions: (session: ScoringSession) => ScoringAction[]
  ): Promise<void> => {
    posts = []
    for (const action of actions(session))
      expect(
        session.apply(action).problems,
        JSON.stringify(action)
      ).deep.equals([])
    await session.flush()
    expect(session.problem).equals(null)
    expect(posts.length).above(0)
    expect(
      posts.every(status => status === 200),
      String(posts)
    ).equals(true)
  }
  const confirmed = (session: ScoringSession): ScoringAction => ({
    type: 'lineup',
    kind: 'roster',
    setup: setupOf(session.state),
    confirmed: ['away', 'home']
  })
  const ball: ScoringAction = { type: 'pitch', call: 'B' }
  const walked: ScoringAction[] = [
    { type: 'result', eventType: 'intent_walk' },
    { type: 'gameFlow', kind: 'closePlay' }
  ]
  /**
   * A Demo Playoffs game TeamStation scored: a stored play and the next
   * at-bat, played 3–2. Answers its open session.
   */
  const scoredGame = async (): Promise<{
    id: string
    session: ScoringSession
  }> => {
    const id = await makeGame({
      home: TEAMS.home.id,
      away: TEAMS.away.id,
      divisionId: f.playoffs
    })
    const session = await open(id)
    await score(session, session => [confirmed(session), ball, ...walked])
    expect((await row(id)).status).equals('inProgress')
    await f.h.db
      .updateTable('games')
      .set({ home_score: 3, away_score: 2 })
      .where('id', '=', id)
      .execute()
    return { id, session }
  }

  /**
   * Hears out what the commits so far announced, then forgets it: a mark
   * sent now arrives after all of those.
   */
  const forgetHeard = async (): Promise<void> => {
    const mark = makeId('game')
    await sql`select pg_notify(${GAME_CHANGES_CHANNEL}, ${JSON.stringify({ mark })})`.execute(
      f.h.db
    )
    const deadline = Date.now() + 10000
    while (!heard.some(({ payload }) => payload.mark === mark)) {
      if (Date.now() > deadline) throw new Error('The mark was not heard')
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    heard = []
  }
  /** What the commits since the last `forgetHeard` announced. */
  const heardSince = async (): Promise<Heard[]> => {
    const mark = makeId('game')
    await sql`select pg_notify(${GAME_CHANGES_CHANNEL}, ${JSON.stringify({ mark })})`.execute(
      f.h.db
    )
    const deadline = Date.now() + 10000
    while (!heard.some(({ payload }) => payload.mark === mark)) {
      if (Date.now() > deadline) throw new Error('The mark was not heard')
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    const found = heard.filter(({ payload }) => payload.mark == null)
    heard = []
    return found
  }

  const keyFor = async (
    person: number,
    permissions: ApiKeyPermission[]
  ): Promise<string> => {
    await f.h.resetLimits()
    const made = await f.h.request(
      'POST',
      '/me/api-keys',
      { name: `Key for ${person} ${permissions.join(' ')}`, permissions },
      person
    )
    expect(made.status).equals(201)
    return asApiKey(await made.json()).secret ?? ''
  }

  before(async function () {
    f = await groupFixture(undefined, undefined, (app, { db }) => {
      app.use('/api/v1', forfeitRoutes(db))
      app.use('/api/v1', gameRulesRoutes(db))
      app.use('/api/v1', apiKeyRoutes(db, { sessionSecret: 'forfeit-test' }))
    })
    const { rows } = await sql<{
      name: string
    }>`select current_database() as name`.execute(f.h.db)
    databaseUrl = testDatabaseUrlOf(rows[0].name)

    for (const [id, name] of [
      [LEAGUE_ADMIN, 'Lou Gehrig'],
      [HOME_ADMIN, 'Cy Young'],
      [AWAY_ADMIN, 'Ty Cobb']
    ] as const) {
      await insertFixtureUsers(f.h.db, {
        id,
        legacyId: `usr_forfeit_${id}`,
        display_name: name,
        login_enabled: true,
        email: `forfeit${id}@example.com`,
        emailId: `email_forfeit_${id}`
      })
      f.h.tokens.set(
        id,
        (await createSession(f.h.db, userIdOfGumbo(id), 'forfeit-fixture'))
          .token
      )
    }
    // The scoring fixture's players, nine a side and one more each.
    await insertFixtureUsers(
      f.h.db,
      Array.from({ length: 20 }, (_, i) => ({
        id: i + 1,
        legacyId: makeId('user'),
        display_name: 'Hank Aaron'
      }))
    )
    await f.h.db
      .insertInto('teams')
      .values([
        { id: TEAMS.away.id, name: TEAMS.away.name },
        { id: TEAMS.home.id, name: TEAMS.home.name }
      ])
      .execute()
    await f.h.db
      .insertInto('memberships')
      .values(
        Array.from({ length: 20 }, (_, i) => ({
          id: makeId('membership'),
          user_id: userIdOfGumbo(i + 1),
          team_id: i < 9 || i === 18 ? TEAMS.away.id : TEAMS.home.id,
          role: 'member' as const,
          is_player: true,
          jersey: String(i + 1)
        }))
      )
      .execute()
    await f.h.db
      .insertInto('division_teams')
      .values([
        { division_id: f.playoffs, team_id: TEAMS.home.id, active: true },
        { division_id: f.playoffs, team_id: TEAMS.away.id, active: true }
      ])
      .execute()
    robins = await teamIn(f.divisionA, 'Demo Robins')
    await f.h.db
      .updateTable('divisions')
      .set({ game_rules: JSON.stringify(SLOWPITCH) })
      .where('id', '=', f.divisionA)
      .execute()
    await grant(DIVISION_ADMIN, 'division', f.divisionA, 'admin')
    await grant(LEAGUE_ADMIN, 'league', f.leagueA, 'admin')
    await grant(HOME_ADMIN, 'team', f.teamA, 'admin')
    await grant(AWAY_ADMIN, 'team', robins, 'admin')
    await grant(SCORER, 'team', TEAMS.home.id, 'scorekeeper')
    await member(MEMBER, f.teamA)

    listener = new Client({ connectionString: databaseUrl })
    await listener.connect()
    listener.on('notification', message => {
      if (message.payload != null)
        heard.push({
          channel: message.channel,
          payload: JSON.parse(message.payload) as Record<string, unknown>
        })
    })
    await listener.query(`listen ${GAME_CHANGES_CHANNEL}`)
    await listener.query(`listen ${SCREEN_SCOPES_CHANNEL}`)
  })
  after(async function () {
    await listener?.end()
    await f?.h.close()
  })

  it('forfeits an unplayed slowpitch game 7–0 for a division admin, and a Baseball game 9–0, locking no rules', async function () {
    const game = await makeGame()
    expect((await row(game)).locked_rules).equals(null)
    const answer = await answerOf(
      await forfeit(game, { forfeitingTeamId: robins })
    )
    const result: OfficialResult = {
      kind: 'forfeit',
      forfeitingTeamId: robins,
      homeScore: 7,
      awayScore: 0
    }
    expect(answer).deep.equals({ status: 'final', officialResult: result })
    const stored = await row(game)
    expect([stored.locked_rules, stored.locked_at]).deep.equals([null, null])
    const detail = await detailOf(game)
    expect(detail).deep.include({
      status: 'final',
      homeScore: null,
      awayScore: null,
      officialResult: result
    })

    const baseball = await makeGame({
      home: TEAMS.home.id,
      away: TEAMS.away.id,
      divisionId: f.playoffs
    })
    expect(
      (
        await answerOf(
          await forfeit(baseball, { forfeitingTeamId: TEAMS.home.id }, 101)
        )
      ).officialResult
    ).deep.equals({
      kind: 'forfeit',
      forfeitingTeamId: TEAMS.home.id,
      homeScore: 0,
      awayScore: 9
    })
  })

  it('forfeits a game under way for a league admin, keeping its plays and its played 3–2 beside the official result', async function () {
    const { id, session } = await scoredGame()
    session.close()
    const plays = await eventsOf(id)
    expect(plays.length).equals(1)
    const answer = await answerOf(
      await forfeit(id, { forfeitingTeamId: TEAMS.away.id }, LEAGUE_ADMIN)
    )
    expect(answer.officialResult).deep.equals({
      kind: 'forfeit',
      forfeitingTeamId: TEAMS.away.id,
      homeScore: 9,
      awayScore: 0
    })
    expect(await eventsOf(id)).deep.equals(plays)
    const stored = await row(id)
    expect([stored.home_score, stored.away_score]).deep.equals([3, 2])
    expect(await detailOf(id, LEAGUE_ADMIN)).deep.include({
      status: 'final',
      homeScore: 3,
      awayScore: 2,
      officialResult: answer.officialResult
    })
  })

  it('enters a double forfeit 0–0', async function () {
    const game = await makeGame()
    expect(
      (await answerOf(await forfeit(game, { both: true }))).officialResult
    ).deep.equals({
      kind: 'doubleForfeit',
      forfeitingTeamId: null,
      homeScore: 0,
      awayScore: 0
    })
  })

  it('undoes a forfeit to the status the game held, releasing the lock only of a game that stores nothing scored', async function () {
    const unplayed = await makeGame()
    await answerOf(await forfeit(unplayed, { forfeitingTeamId: f.teamA }))
    expect(await answerOf(await undo(unplayed))).deep.equals({
      status: 'scheduled',
      officialResult: null
    })
    const cleared = await row(unplayed)
    expect(await officialOf(unplayed)).deep.equals({
      status: 'scheduled',
      ...NONE
    })
    expect([cleared.locked_rules, cleared.locked_at]).deep.equals([null, null])

    const { id, session } = await scoredGame()
    session.close()
    const locked = (await row(id)).locked_rules
    expect(locked).not.equals(null)
    await answerOf(await forfeit(id, { both: true }, LEAGUE_ADMIN))
    expect(await answerOf(await undo(id, LEAGUE_ADMIN))).deep.equals({
      status: 'inProgress',
      officialResult: null
    })
    expect((await row(id)).locked_rules).deep.equals(locked)

    // A typed-in game whose stored plays end with its final score.
    const ended = await makeGame({
      status: 'final',
      homeScore: 4,
      awayScore: 1
    })
    await f.h.db
      .insertInto('events')
      .values({
        id: makeId('event'),
        gameId: ended,
        gumbo: JSON.stringify({
          about: { atBatIndex: 0, inning: 7, halfInning: 'bottom' },
          result: { eventType: 'final_score', awayScore: 1, homeScore: 4 }
        })
      })
      .execute()
    await f.h.db
      .updateTable('games')
      .set({ scoringOwner: 'teamstation' })
      .where('id', '=', ended)
      .execute()
    await answerOf(await forfeit(ended, { forfeitingTeamId: f.teamA }))
    expect(await answerOf(await undo(ended))).deep.equals({
      status: 'final',
      officialResult: null
    })
    const again = await undo(ended)
    expect(again.status).equals(409)
    expect(await messageOf(again)).equals('This game has no forfeit')
  })

  it('refuses a member and a team admin of a division game, takes a site admin, and leaves the rest to each team’s schedule admin', async function () {
    const game = await makeGame()
    for (const user of [MEMBER, HOME_ADMIN]) {
      expect(
        (await forfeit(game, { forfeitingTeamId: robins }, user)).status,
        `POST by ${user}`
      ).equals(403)
    }
    expect(await officialOf(game)).deep.equals({ status: 'scheduled', ...NONE })
    await answerOf(await forfeit(game, { forfeitingTeamId: robins }))
    for (const user of [MEMBER, HOME_ADMIN]) {
      const refused = await undo(game, user)
      expect(refused.status, `DELETE by ${user}`).equals(403)
      expect(await messageOf(refused)).equals(
        'Only an admin of its division or league may undo this forfeit'
      )
    }
    expect((await officialOf(game)).official_result).equals('forfeit')
    const bySite = await makeGame()
    await answerOf(
      await forfeit(bySite, { forfeitingTeamId: f.teamA }, SITE_ADMIN)
    )

    // A game with no division: each team's admin, for that team alone.
    const undivided = await makeGame({ divisionId: null })
    const awayForfeit = await forfeit(
      undivided,
      { forfeitingTeamId: robins },
      HOME_ADMIN
    )
    expect(awayForfeit.status).equals(403)
    expect(await messageOf(awayForfeit)).equals(
      'Only an admin of the forfeiting team may forfeit this game'
    )
    expect(
      (await forfeit(undivided, { both: true }, HOME_ADMIN)).status
    ).equals(403)
    expect(
      (await forfeit(undivided, { both: true }, AWAY_ADMIN)).status
    ).equals(403)
    // Never forfeited: either team's admin passes, and meets the 409.
    for (const user of [HOME_ADMIN, AWAY_ADMIN]) {
      const none = await undo(undivided, user)
      expect(none.status, String(user)).equals(409)
      expect(await messageOf(none)).equals('This game has no forfeit')
    }
    expect((await undo(undivided, MEMBER)).status).equals(403)
    await answerOf(
      await forfeit(undivided, { forfeitingTeamId: f.teamA }, HOME_ADMIN)
    )
    const awayUndo = await undo(undivided, AWAY_ADMIN)
    expect(awayUndo.status).equals(403)
    expect(await messageOf(awayUndo)).equals(
      'Only an admin of the forfeiting team may undo this forfeit'
    )
    // Nor may the away admin overwrite it with their own team's forfeit.
    const overwrite = await forfeit(
      undivided,
      { forfeitingTeamId: robins },
      AWAY_ADMIN
    )
    expect(overwrite.status).equals(409)
    expect(await messageOf(overwrite)).equals(
      'This game already has a forfeit you may not undo'
    )
    expect((await officialOf(undivided)).forfeiting_team_id).equals(f.teamA)
    // The home admin, who may undo it, may enter it again and still undo it.
    await answerOf(
      await forfeit(undivided, { forfeitingTeamId: f.teamA }, HOME_ADMIN)
    )
    expect((await undo(undivided, HOME_ADMIN)).status).equals(200)
    // Once it is undone the away admin may forfeit their own team, and the
    // home admin may not replace that one either.
    await answerOf(
      await forfeit(undivided, { forfeitingTeamId: robins }, AWAY_ADMIN)
    )
    expect(
      (await forfeit(undivided, { forfeitingTeamId: f.teamA }, HOME_ADMIN))
        .status
    ).equals(409)
    expect((await officialOf(undivided)).forfeiting_team_id).equals(robins)

    expect(
      (await forfeit(game, { forfeitingTeamId: robins }, OUTSIDER)).status
    ).equals(404)
    expect((await undo(game, OUTSIDER)).status).equals(404)
    expect(
      (await forfeit(makeId('game'), { forfeitingTeamId: robins })).status
    ).equals(404)
  })

  it('refuses a body that names no side, both, or a team not in the game, and a cancelled game', async function () {
    const game = await makeGame()
    for (const body of [
      {},
      { forfeitingTeamId: robins, both: true },
      { forfeitingTeamId: TEAMS.home.id }
    ])
      expect((await forfeit(game, body)).status, JSON.stringify(body)).equals(
        400
      )
    expect(await officialOf(game)).deep.equals({ status: 'scheduled', ...NONE })
    const rainedOut = await makeGame({ status: 'cancelled' })
    const refused = await forfeit(rainedOut, { forfeitingTeamId: robins })
    expect(refused.status).equals(409)
    expect(await messageOf(refused)).equals('This game is cancelled')
    expect(await officialOf(rainedOut)).deep.equals({
      status: 'cancelled',
      ...NONE
    })
  })

  it('moves updated_at and tells the game, both teams and the division with each write, and nothing for a refusal', async function () {
    const game = await makeGame()
    const told = [
      { gameId: game },
      { teamId: f.teamA },
      { teamId: robins },
      // Only the division's games changed, as a score's change says.
      { divisionId: f.divisionA, ofGames: true }
    ]
    const scopesOf = (found: Heard[]): ScreenScopePayload[] =>
      found
        .filter(({ channel }) => channel === SCREEN_SCOPES_CHANNEL)
        .map(({ payload }) => payload as ScreenScopePayload)
    const gameNotices = (found: Heard[]): unknown[] =>
      found
        .filter(({ channel }) => channel === GAME_CHANGES_CHANNEL)
        .map(({ payload }) => payload)
    for (const write of [
      async () => await forfeit(game, { forfeitingTeamId: robins }),
      async () => await undo(game)
    ]) {
      const before = (await row(game)).updated_at
      await forgetHeard()
      await answerOf(await write())
      expect((await row(game)).updated_at.getTime()).above(before.getTime())
      const found = await heardSince()
      expect(gameNotices(found)).deep.equals([{ game, kind: 'game' }])
      expect(scopesOf(found)).to.deep.include.members(told)
      await f.h.db
        .updateTable('games')
        .set({ updated_at: new Date('2020-01-01T00:00:00Z') })
        .where('id', '=', game)
        .execute()
    }
    for (const refused of [
      async () => await forfeit(game, { forfeitingTeamId: robins }, MEMBER),
      async () => await undo(game)
    ]) {
      await forgetHeard()
      expect([403, 409]).include((await refused()).status)
      expect(await heardSince()).deep.equals([])
      expect((await row(game)).updated_at.toISOString()).equals(
        '2020-01-01T00:00:00.000Z'
      )
    }
  })

  it('takes a scorer’s post to a forfeited game and keeps it final with its result and lock, even when the only pitch is taken back', async function () {
    const { id, session } = await scoredGame()
    const result = (
      await answerOf(
        await forfeit(id, { forfeitingTeamId: TEAMS.home.id }, LEAGUE_ADMIN)
      )
    ).officialResult
    const before = await row(id)
    await score(session, () => [ball])
    session.close()
    const after = await row(id)
    expect(
      (after.currentPlay as { playEvents?: unknown[] }).playEvents?.length
    ).equals(1)
    expect({
      status: after.status,
      official_result: after.official_result,
      forfeiting_team_id: after.forfeiting_team_id,
      official_home_score: after.official_home_score,
      official_away_score: after.official_away_score,
      locked_rules: after.locked_rules,
      locked_at: after.locked_at
    }).deep.equals({
      status: 'final',
      official_result: before.official_result,
      forfeiting_team_id: before.forfeiting_team_id,
      official_home_score: before.official_home_score,
      official_away_score: before.official_away_score,
      locked_rules: before.locked_rules,
      locked_at: before.locked_at
    })
    expect((await detailOf(id, LEAGUE_ADMIN)).officialResult).deep.equals(
      result
    )

    // A game whose only scoring is its first pitch, forfeited, then the
    // pitch taken back: the forfeit's lock stays.
    const pitched = await makeGame({
      home: TEAMS.home.id,
      away: TEAMS.away.id,
      divisionId: f.playoffs
    })
    const only = await open(pitched)
    await score(only, session => [confirmed(session), ball])
    await answerOf(await forfeit(pitched, { both: true }, LEAGUE_ADMIN))
    const locked = await row(pitched)
    expect(locked.locked_rules).not.equals(null)
    posts = []
    expect(only.undo().problems).deep.equals([])
    await only.flush()
    only.close()
    expect(posts).deep.equals([200])
    const taken = await row(pitched)
    expect(
      (taken.currentPlay as { playEvents?: unknown[] } | null)?.playEvents ?? []
    ).deep.equals([])
    expect(await eventsOf(pitched)).deep.equals([])
    expect([taken.status, taken.official_result]).deep.equals([
      'final',
      'doubleForfeit'
    ])
    expect([taken.locked_rules, taken.locked_at]).deep.equals([
      locked.locked_rules,
      locked.locked_at
    ])
  })

  it('refuses a post to a forfeited game that would delete its stored plays, and keeps them', async function () {
    const { id, session } = await scoredGame()
    session.close()
    await answerOf(
      await forfeit(id, { forfeitingTeamId: TEAMS.away.id }, LEAGUE_ADMIN)
    )
    const held = { game: await row(id), events: await eventsOf(id) }
    expect(held.events.length).above(0)
    // A replace that names none of them, typed in or from TeamStation.
    for (const system of ['manual', 'teamstation']) {
      const refused: unknown = await postGamePlays(
        f.h.db,
        id,
        asPostEventsBody({ plays: [], source: { system } })
      ).then(
        () => null,
        (error: unknown) => error
      )
      expect(refused, system).instanceOf(HttpError)
      expect((refused as HttpError).status, system).equals(409)
      expect((refused as HttpError).message, system).equals(FORFEIT_KEEPS_PLAYS)
    }
    expect(await row(id)).deep.equals(held.game)
    expect(await eventsOf(id)).deep.equals(held.events)
  })

  it('takes a live TeamStation scorer’s Undo across a stored at-bat of a forfeited game, and refuses another system’s live removal', async function () {
    const { id, session } = await scoredGame()
    await answerOf(
      await forfeit(id, { forfeitingTeamId: TEAMS.away.id }, LEAGUE_ADMIN)
    )
    const before = await officialOf(id)
    const stored = await eventsOf(id)
    expect(stored.length).above(0)
    // Another system's live post that removes the stored play.
    const refused: unknown = await postGamePlays(
      f.h.db,
      id,
      asPostEventsBody({
        mode: 'live',
        plays: [],
        remove: [0],
        source: { system: 'manual' }
      })
    ).then(
      () => null,
      (error: unknown) => error
    )
    expect(refused).instanceOf(HttpError)
    expect((refused as HttpError).message).equals(FORFEIT_KEEPS_PLAYS)
    expect(await eventsOf(id)).deep.equals(stored)
    // The scorer's Undo, back across the stored at-bat, takes its play back.
    posts = []
    for (let undone = 0; undone < 4; undone++) {
      if ((await eventsOf(id)).length < stored.length) break
      expect(session.undo().problems).deep.equals([])
      await session.flush()
      expect(session.problem).equals(null)
    }
    expect(posts.length).above(0)
    expect(
      posts.every(status => status === 200),
      String(posts)
    ).equals(true)
    session.close()
    expect((await eventsOf(id)).length).below(stored.length)
    expect(await officialOf(id)).deep.equals(before)
  })

  it('refuses a TeamStation post to an outside scorer’s forfeited game whose plays hold no records, and keeps its owner', async function () {
    const id = await makeGame()
    const single = (index: number): unknown => ({
      about: { atBatIndex: index, inning: 1, halfInning: 'top' },
      result: { eventType: 'single', awayScore: null, homeScore: null }
    })
    await postGamePlays(f.h.db, id, asPostEventsBody({ plays: [single(0)] }))
    await answerOf(await forfeit(id, { forfeitingTeamId: robins }))
    const held = { game: await row(id), events: await eventsOf(id) }
    expect(held.game.scoringOwner).not.equals('teamstation')
    for (const mode of ['replace', 'live'] as const) {
      const refused: unknown = await postGamePlays(
        f.h.db,
        id,
        asPostEventsBody({
          mode,
          plays: [single(0), single(1)],
          source: { system: 'teamstation' }
        })
      ).then(
        () => null,
        (error: unknown) => error
      )
      expect(refused, mode).instanceOf(HttpError)
      expect((refused as HttpError).status, mode).equals(409)
      expect((refused as HttpError).message, mode).equals('This game is final')
    }
    expect(await row(id)).deep.equals(held.game)
    expect(await eventsOf(id)).deep.equals(held.events)
    // The outside scorer's own sync is still taken, and the game stays final.
    await postGamePlays(
      f.h.db,
      id,
      asPostEventsBody({ plays: [single(0), single(1)] })
    )
    const after = await row(id)
    expect([after.status, after.scoringOwner]).deep.equals([
      'final',
      held.game.scoringOwner
    ])
    expect(after.official_result).equals(held.game.official_result)
  })

  /**
   * The importer's invented game, its people made accounts of this
   * database, live-posted by an outside scorer through its first `count`
   * plays: a game under way, 2–0 after the first play.
   */
  const outsideLiveGame = async (
    count: number
  ): Promise<{ id: string; plays: Array<Record<string, unknown>> }> => {
    const people: Person[] = []
    for (let i = 0; i < 11; i++)
      people.push(await addPerson(f.h.db, `forfeit-outside-${hour}-${i}`))
    const plays = JSON.parse(
      readFileSync(
        'src/common/scoring/fixtures/imported/inventedGame.json',
        'utf8'
      ).replace(
        /"id": (10\d\d)\b/g,
        (_, id: string) => `"id": ${people[Number(id) - 1000].gumboId}`
      )
    ) as Array<Record<string, unknown>>
    const id = await makeGame({
      home: TEAMS.home.id,
      away: TEAMS.away.id,
      divisionId: f.playoffs
    })
    for (const play of plays.slice(0, count))
      await postGamePlays(
        f.h.db,
        id,
        asPostEventsBody({
          mode: 'live',
          plays: [play],
          source: { system: 'outsideScorer' }
        })
      )
    return { id, plays }
  }
  /** The stored plays' records: each one's actions, or null for none. */
  const recordsOf = async (gameId: string): Promise<unknown[]> =>
    (
      await f.h.db
        .selectFrom('events')
        .select('gumbo')
        .where('gameId', '=', gameId)
        .orderBy('atBatIndex')
        .execute()
    ).map(row => storedRecordOf(row.gumbo)?.actions ?? null)
  const endsGame = (actions: unknown): boolean =>
    Array.isArray(actions) &&
    actions.some(
      action => (action as { type?: string; kind?: string }).kind === 'endGame'
    )

  it('keeps the records of a game forfeited mid-game while an outside scorer goes on live-posting to it', async function () {
    const { id, plays } = await outsideLiveGame(3)
    expect((await row(id)).status).equals('inProgress')
    await answerOf(
      await forfeit(id, { forfeitingTeamId: TEAMS.away.id }, LEAGUE_ADMIN)
    )
    for (const play of plays.slice(3, 6)) {
      const posted = await postGamePlays(
        f.h.db,
        id,
        asPostEventsBody({
          mode: 'live',
          plays: [play],
          source: { system: 'outsideScorer' }
        })
      )
      expect(posted.imported?.records).equals(posted.imported?.plays)
    }
    const records = await recordsOf(id)
    expect(records).length(6)
    expect(records.every(actions => actions != null)).equals(true)
    // The plays end no game: only the forfeit does.
    expect(records.some(endsGame)).equals(false)
    const game = await row(id)
    expect([game.status, game.official_result]).deep.equals([
      'final',
      'forfeit'
    ])
  })

  it('undoes the forfeit of a game an outside scorer is live-scoring to under way, and takes its next post', async function () {
    const { id, plays } = await outsideLiveGame(3)
    const played = await row(id)
    expect([played.away_score, played.home_score]).deep.equals([2, 0])
    expect(played.lineups_digest).not.equals(null)
    await answerOf(
      await forfeit(id, { forfeitingTeamId: TEAMS.away.id }, LEAGUE_ADMIN)
    )
    expect(await answerOf(await undo(id, LEAGUE_ADMIN))).deep.equals({
      status: 'inProgress',
      officialResult: null
    })
    await postGamePlays(
      f.h.db,
      id,
      asPostEventsBody({
        mode: 'live',
        plays: [plays[3]],
        source: { system: 'outsideScorer' }
      })
    )
    expect(await officialOf(id)).deep.equals({
      status: 'inProgress',
      ...NONE
    })
    expect(await eventsOf(id)).length(4)
  })

  it('undoes a forfeit to the status the game held when it was entered, whatever wrote its lineups digest', async function () {
    const swap = async (gameId: string): Promise<void> => {
      await atomic(f.h.db, async trx => {
        await lockPlayerEdits(trx)
        await swapGameSides(trx, gameId)
      })
    }
    const replace = async (
      gameId: string,
      plays: Array<Record<string, unknown>>
    ): Promise<void> => {
      await postGamePlays(
        f.h.db,
        gameId,
        asPostEventsBody({
          mode: 'replace',
          plays,
          source: { system: 'outsideScorer' }
        })
      )
    }
    const roundTrip = async (gameId: string): Promise<string> => {
      const before = await row(gameId)
      await answerOf(
        await forfeit(gameId, { forfeitingTeamId: TEAMS.away.id }, LEAGUE_ADMIN)
      )
      const held = await row(gameId)
      expect(held.status).equals('final')
      expect(held.status_before_forfeit).equals(before.status)
      const { status } = await answerOf(await undo(gameId, LEAGUE_ADMIN))
      expect(await officialOf(gameId)).deep.equals({ status, ...NONE })
      expect((await row(gameId)).status_before_forfeit).equals(null)
      return status
    }

    // An outside game live-posted, then finished by a whole replace post
    // with no final_score play: its digest stays, and it is final.
    const { id: posted, plays } = await outsideLiveGame(3)
    await replace(posted, plays)
    const finished = await row(posted)
    expect([finished.status, finished.lineups_digest == null]).deep.equals([
      'final',
      false
    ])
    expect(await roundTrip(posted)).equals('final')

    // Its sides swapped before the first pitch (a digest no post wrote),
    // then given whole by a replace post.
    const swapped = await makeGame({
      home: TEAMS.away.id,
      away: TEAMS.home.id,
      divisionId: f.playoffs
    })
    await swap(swapped)
    expect((await row(swapped)).lineups_digest).not.equals(null)
    await replace(swapped, plays)
    expect((await row(swapped)).status).equals('final')
    expect(await roundTrip(swapped)).equals('final')

    // A live outside game, under way.
    const { id: live } = await outsideLiveGame(3)
    expect(await roundTrip(live)).equals('inProgress')

    // Before the first pitch, its sides swapped.
    const unplayed = await makeGame({
      home: TEAMS.away.id,
      away: TEAMS.home.id,
      divisionId: f.playoffs
    })
    await swap(unplayed)
    expect(await roundTrip(unplayed)).equals('scheduled')
  })

  it('keeps the status a post to a forfeited game makes for its undo, as the post would have left the game', async function () {
    // Forfeited while under way, then played to both scores by a replace
    // post: still final under its result, and final once it is undone.
    const { id, plays } = await outsideLiveGame(3)
    await answerOf(
      await forfeit(id, { forfeitingTeamId: TEAMS.away.id }, LEAGUE_ADMIN)
    )
    expect((await row(id)).status_before_forfeit).equals('inProgress')
    await postGamePlays(
      f.h.db,
      id,
      asPostEventsBody({
        mode: 'replace',
        plays,
        source: { system: 'outsideScorer' }
      })
    )
    const played = await row(id)
    expect([
      played.status,
      played.official_result,
      played.status_before_forfeit
    ]).deep.equals(['final', 'forfeit', 'final'])
    expect(await answerOf(await undo(id, LEAGUE_ADMIN))).deep.equals({
      status: 'final',
      officialResult: null
    })
  })

  it('tells only the game, not its teams or division, of a post to a forfeited game that moves its played score', async function () {
    const { id, session } = await scoredGame()
    await answerOf(
      await forfeit(id, { forfeitingTeamId: TEAMS.home.id }, LEAGUE_ADMIN)
    )
    const before = await row(id)
    await forgetHeard()
    await score(session, () => [ball])
    session.close()
    const found = await heardSince()
    const after = await row(id)
    // The post stored another played score, which once told every list.
    expect([after.home_score, after.away_score]).not.deep.equals([
      before.home_score,
      before.away_score
    ])
    const scopes = found
      .filter(({ channel }) => channel === SCREEN_SCOPES_CHANNEL)
      .map(({ payload }) => payload)
    expect(
      scopes.filter(scope => 'teamId' in scope || 'divisionId' in scope)
    ).deep.equals([])
  })

  it('refuses a team scorer’s reset of a division game’s forfeit, which only someone who may undo it may reset', async function () {
    const { id, session } = await scoredGame()
    session.close()
    await answerOf(
      await forfeit(id, { forfeitingTeamId: TEAMS.away.id }, LEAGUE_ADMIN)
    )
    const game = await row(id)
    const swap = {
      homeTeamId: game.home_team_id,
      awayTeamId: game.away_team_id,
      generation: game.play_generation,
      playsDigest: await gamePlaysDigest(f.h.db, game)
    }
    const refused = await call('POST', `/games/${id}/swap-sides`, swap, SCORER)
    expect(refused.status).equals(409)
    expect(await messageOf(refused)).equals(FORFEIT_HELD)
    expect(await row(id)).deep.equals(game)
    const reset = await call(
      'POST',
      `/games/${id}/swap-sides`,
      swap,
      SITE_ADMIN
    )
    expect(reset.status, await reset.clone().text()).equals(200)
    expect(await officialOf(id)).deep.equals({ status: 'scheduled', ...NONE })
  })

  it('resets a forfeited game TeamStation scored to scheduled with no result, refuses the reset of one with no plays, and a withdrawal leaves no result to count or undo', async function () {
    const { id, session } = await scoredGame()
    session.close()
    await answerOf(
      await forfeit(id, { forfeitingTeamId: TEAMS.away.id }, LEAGUE_ADMIN)
    )
    const game = await row(id)
    const reset = await call(
      'POST',
      `/games/${id}/swap-sides`,
      {
        homeTeamId: game.home_team_id,
        awayTeamId: game.away_team_id,
        generation: game.play_generation,
        playsDigest: await gamePlaysDigest(f.h.db, game)
      },
      SITE_ADMIN
    )
    expect(reset.status, await reset.clone().text()).equals(200)
    expect(await officialOf(id)).deep.equals({ status: 'scheduled', ...NONE })

    // A forfeit with no plays was not scored here: no reset; the undo is its way back.
    const unplayed = await makeGame()
    await answerOf(await forfeit(unplayed, { forfeitingTeamId: robins }))
    const held = await row(unplayed)
    const refused = await call(
      'POST',
      `/games/${unplayed}/swap-sides`,
      {
        homeTeamId: held.home_team_id,
        awayTeamId: held.away_team_id,
        generation: held.play_generation,
        playsDigest: await gamePlaysDigest(f.h.db, held)
      },
      HOME_ADMIN
    )
    expect(refused.status).equals(409)
    expect(await messageOf(refused)).equals(SCORED_ELSEWHERE)
    expect(await row(unplayed)).deep.equals(held)
    await answerOf(await undo(unplayed))

    // A withdrawal: a division of its own, so its table and records hold
    // only this game, typed in 5–4 and forfeited by the visitors.
    const division = makeId('division')
    await f.h.db
      .insertInto('divisions')
      .values({
        id: division,
        league_id: f.leagueA,
        name: 'Demo Withdrawals',
        year: 2027,
        starts_on: '2027-03-01',
        ends_on: '2027-05-31',
        game_rules: JSON.stringify(SLOWPITCH)
      })
      .execute()
    const larks = await teamIn(division, 'Demo Larks')
    const wrens = await teamIn(division, 'Demo Wrens')
    await grant(DIVISION_ADMIN, 'division', division, 'admin')
    await grant(AWAY_ADMIN, 'team', wrens, 'admin')
    const withdrawn = await makeGame({
      home: larks,
      away: wrens,
      divisionId: division,
      status: 'final',
      homeScore: 5,
      awayScore: 4
    })
    await answerOf(await forfeit(withdrawn, { forfeitingTeamId: wrens }))
    const out = await call(
      'POST',
      `/games/${withdrawn}/withdrawals`,
      { teamId: wrens },
      AWAY_ADMIN
    )
    expect(out.status, await out.clone().text()).equals(200)
    expect(await officialOf(withdrawn)).deep.equals({
      status: 'cancelled',
      ...NONE
    })
    const standings = await call(
      'GET',
      `/divisions/${division}/standings`,
      undefined,
      DIVISION_ADMIN
    )
    expect(standings.status).equals(200)
    for (const team of (await standings.json()) as Array<
      Record<string, unknown>
    >)
      expect(team, String(team.teamId)).deep.include({
        w: 0,
        l: 0,
        t: 0,
        runsFor: 0,
        runsAgainst: 0
      })
    expect(
      (await teamRecords(f.h.db, { teamIds: [larks, wrens] })).map(record => [
        record.w,
        record.l,
        record.t
      ])
    ).deep.equals([])
    const schedule = await call(
      'GET',
      `/teams/${larks}/games?limit=50`,
      undefined,
      DIVISION_ADMIN
    )
    expect(schedule.status).equals(200)
    const listed = JSON.stringify(await schedule.json())
    const rowOf = JSON.parse(listed) as
      | Array<Record<string, unknown>>
      | { events?: Array<Record<string, unknown>>; games?: unknown }
    const entries = (
      Array.isArray(rowOf)
        ? rowOf
        : ((rowOf.events ?? rowOf.games) as Array<Record<string, unknown>>)
    ).filter(entry => entry.id === withdrawn || entry.gameId === withdrawn)
    expect(entries.length, listed).equals(1)
    expect(entries[0]).deep.include({
      homeScore: 5,
      awayScore: 4,
      officialResult: null
    })
    const none = await undo(withdrawn)
    expect(none.status).equals(409)
    expect(await messageOf(none)).equals('This game has no forfeit')

    // With no division: forfeited by the home team's admin, then withdrawn.
    const undivided = await makeGame({ divisionId: null })
    await answerOf(
      await forfeit(undivided, { forfeitingTeamId: f.teamA }, HOME_ADMIN)
    )
    expect(
      (
        await call(
          'POST',
          `/games/${undivided}/withdrawals`,
          { teamId: f.teamA },
          HOME_ADMIN
        )
      ).status
    ).equals(200)
    const gone = await undo(undivided, HOME_ADMIN)
    expect(gone.status).equals(409)
    expect(await messageOf(gone)).equals('This game has no forfeit')
  })

  it('drops the result of a game Game Settings cancels, then takes a replaced team and a restore, and a later pitch puts it under way', async function () {
    const forfeited = await makeGame()
    await answerOf(await forfeit(forfeited, { forfeitingTeamId: robins }))
    /** An accepted Game Settings proposal: answers the game it leaves. */
    const propose = async (
      game: string,
      change: Record<string, unknown>,
      key: string
    ): Promise<string> => {
      const scheduling = await call(
        'GET',
        `/games/${game}/scheduling`,
        undefined,
        DIVISION_ADMIN
      )
      expect(scheduling.status).equals(200)
      const read = (await scheduling.json()) as {
        game: Record<string, unknown>
        version: string
      }
      const sent = await call(
        'POST',
        '/game-requests',
        {
          sender: { kind: 'division', id: f.divisionA },
          gameId: game,
          expected: read.version,
          game: { ...read.game, ...change },
          idempotencyKey: key
        },
        DIVISION_ADMIN
      )
      const text = await sent.text()
      expect(sent.status, text).equals(201)
      const proposal = JSON.parse(text) as { status: string; gameId: string }
      expect(proposal.status, text).equals('accepted')
      return proposal.gameId
    }
    expect(
      await propose(forfeited, { status: 'cancelled' }, 'forfeit-cancel')
    ).equals(forfeited)
    expect(await officialOf(forfeited)).deep.equals({
      status: 'cancelled',
      ...NONE
    })
    // The forfeit's lock went with it: the game stores nothing scored.
    const unlocked = await row(forfeited)
    expect([unlocked.locked_rules, unlocked.locked_at]).deep.equals([
      null,
      null
    ])
    // The forfeiting team replaced while the game is cancelled.
    const finches = await teamIn(f.divisionA, 'Demo Finches')
    const game = await propose(
      forfeited,
      { status: 'cancelled', awayTeamId: finches },
      'forfeit-replace'
    )
    expect((await row(game)).away_team_id).equals(finches)
    expect(await officialOf(game)).deep.equals({ status: 'cancelled', ...NONE })
    expect((await officialOf(forfeited)).official_result).equals(null)
    expect(
      await propose(game, { status: 'scheduled' }, 'forfeit-restore')
    ).equals(game)
    expect(await officialOf(game)).deep.equals({ status: 'scheduled', ...NONE })
    expect((await detailOf(game)).officialResult).equals(null)

    const restored = await row(game)
    expect([restored.locked_rules, restored.locked_at]).deep.equals([
      null,
      null
    ])
    await postGamePlays(
      f.h.db,
      game,
      asPostEventsBody({
        mode: 'live',
        source: { system: 'teamstation' },
        plays: [],
        currentPlay: {
          about: {
            atBatIndex: 0,
            inning: 1,
            halfInning: 'top',
            isComplete: false
          },
          playEvents: [{ isPitch: true, details: { code: 'B' } }]
        }
      })
    )
    expect(await officialOf(game)).deep.equals({
      status: 'inProgress',
      ...NONE
    })
  })

  it('moves a placeholder’s forfeit to the real team a later import names, which carries the loss', async function () {
    // A start a week ahead, whatever day the test runs.
    const DAY = 86_400_000
    const now = Date.now()
    const dateOf = (ms: number): string =>
      new Date(ms).toISOString().slice(0, 10)
    const division = makeId('division')
    await f.h.db
      .insertInto('divisions')
      .values({
        id: division,
        league_id: f.leagueA,
        name: 'Demo Imports',
        year: new Date(now - 30 * DAY).getUTCFullYear(),
        starts_on: dateOf(now - 30 * DAY),
        ends_on: dateOf(now + 90 * DAY)
      })
      .execute()
    const herons = await teamIn(division, 'Demo Herons')
    const real = await teamIn(division, 'Demo Kestrels')
    await f.h.db
      .updateTable('teams')
      .set({ league_id: f.leagueA })
      .where('id', 'in', [herons, real])
      .execute()
    await grant(DIVISION_ADMIN, 'division', division, 'admin')
    await f.h.db
      .insertInto('division_team_parents')
      .values({ division_id: division, team_id: herons })
      .execute()
    const importer = {
      userId: userIdOfGumbo(DIVISION_ADMIN),
      isAdmin: false,
      scopes: []
    }
    const externalId = { system: 'otherLeague', id: 'forfeit-placeholder' }
    const startAt = new Date(
      Math.floor((now + 7 * DAY) / 1000) * 1000
    ).toISOString()
    const first = await scheduleGames(f.h.db, {
      teamId: herons,
      rows: [
        {
          opponent: { name: 'Demo Placeholders' },
          side: 'home',
          startAt,
          externalId
        }
      ],
      actor: importer
    })
    const [made] = first.results
    if (made.result === 'error') throw new Error(made.error.message)
    const game = made.gameId
    const placeholder = (await row(game)).away_team_id
    expect(placeholder).not.equals(real)
    await answerOf(await forfeit(game, { forfeitingTeamId: placeholder }))

    const second = await scheduleGames(f.h.db, {
      teamId: herons,
      rows: [
        {
          opponent: { teamId: real },
          side: 'home',
          startAt,
          externalId
        }
      ],
      actor: importer
    })
    expect(second.results[0], JSON.stringify(second.results)).deep.include({
      gameId: game,
      result: 'updated'
    })
    expect(await officialOf(game)).deep.equals({
      status: 'final',
      official_result: 'forfeit',
      forfeiting_team_id: real,
      official_home_score: 9,
      official_away_score: 0
    })
    expect((await row(game)).away_team_id).equals(real)
    // Entered ahead of its start, it is not played, nor counted, yet.
    expect(await teamRecords(f.h.db, { teamIds: [real] })).deep.equals([])
    await f.h.db
      .updateTable('games')
      .set({ start_at: new Date(now - 7 * DAY) })
      .where('id', '=', game)
      .execute()
    const [record] = await teamRecords(f.h.db, { teamIds: [real] })
    expect(record).deep.include({
      w: 0,
      l: 1,
      t: 0,
      runsFor: 0,
      runsAgainst: 9
    })
  })

  it('takes a division admin’s schedule key, and refuses one that may only score', async function () {
    const game = await makeGame()
    const schedule = await keyFor(DIVISION_ADMIN, ['schedule:write'])
    await answerOf(await forfeit(game, { forfeitingTeamId: robins }, schedule))
    await answerOf(await undo(game, schedule))
    const scoring = await keyFor(DIVISION_ADMIN, ['gameEvents:write'])
    for (const refused of [
      await forfeit(game, { forfeitingTeamId: robins }, scoring),
      await undo(game, scoring)
    ]) {
      expect(refused.status).equals(403)
      expect(await messageOf(refused)).equals('This API key cannot do that')
    }
    expect(await officialOf(game)).deep.equals({ status: 'scheduled', ...NONE })
  })

  /**
   * Demo Spring, a season of a league of its own, holds West, East and
   * North; Demo Last Year is another season's division, and Demo Cup and
   * its league are elsewhere. The Finches play in West, the Terns in East,
   * neither under any division's management, so no division's admin manages
   * either. The Terns left North this season, and play in Last Year too.
   */
  const between = async (): Promise<{
    west: string
    east: string
    cup: string
    finches: string
    terns: string
    division: (values: {
      name: string
      league?: string | null
      season?: string | null
    }) => Promise<string>
    game: (
      values?: Partial<NonNullable<Parameters<typeof makeGame>[0]>>
    ) => Promise<string>
    /** Everybody the new right is for, by the division they are of. */
    admins: Record<'west' | 'east' | 'league' | 'cup' | 'cupLeague', number>
    /** Admins of the divisions the Terns are in, or were, but not for this game. */
    others: { north: number; lastYear: number }
  }> => {
    const league = makeId('league')
    const cupLeague = makeId('league')
    await f.h.db
      .insertInto('leagues')
      .values([
        { id: league, name: 'Demo Harbor League' },
        { id: cupLeague, name: 'Demo Cup League' }
      ])
      .execute()
    const season = makeId('season')
    const before = makeId('season')
    await f.h.db
      .insertInto('seasons')
      .values(
        [
          { id: season, name: 'Demo Spring', year: 2027 },
          { id: before, name: 'Demo Last Spring', year: 2026 }
        ].map(({ id, name, year }) => ({
          id,
          league_id: league,
          name,
          starts_on: `${year}-03-01`,
          ends_on: `${year}-12-31`,
          timezone: 'UTC'
        }))
      )
      .execute()
    const division = async (values: {
      name: string
      league?: string | null
      season?: string | null
    }): Promise<string> => {
      const id = makeId('division')
      await f.h.db
        .insertInto('divisions')
        .values({
          id,
          league_id: values.league === undefined ? league : values.league,
          season_id: values.season === undefined ? season : values.season,
          name: values.name,
          year: 2027,
          starts_on: '2027-03-01',
          ends_on: '2027-12-31',
          game_rules: JSON.stringify(SLOWPITCH)
        })
        .execute()
      return id
    }
    const west = await division({ name: 'Demo West' })
    const east = await division({ name: 'Demo East' })
    const north = await division({ name: 'Demo North' })
    const lastYear = await division({ name: 'Demo Last Year', season: before })
    const cup = await division({
      name: 'Demo Cup',
      league: cupLeague,
      season: null
    })
    const finches = await teamIn(west, 'Demo Finches')
    const terns = await teamIn(east, 'Demo Terns')
    await joins(north, terns, false, new Date('2025-06-01T00:00:00Z'))
    await joins(lastYear, terns)
    const admins = {
      west: await person(nextPerson++),
      east: await person(nextPerson++),
      league: await person(nextPerson++),
      cup: await person(nextPerson++),
      cupLeague: await person(nextPerson++)
    }
    const others = {
      north: await person(nextPerson++),
      lastYear: await person(nextPerson++)
    }
    await grant(admins.west, 'division', west, 'admin')
    await grant(admins.east, 'division', east, 'admin')
    await grant(admins.league, 'league', league, 'admin')
    await grant(admins.cup, 'division', cup, 'admin')
    await grant(admins.cupLeague, 'league', cupLeague, 'admin')
    await grant(others.north, 'division', north, 'admin')
    await grant(others.lastYear, 'division', lastYear, 'admin')
    return {
      west,
      east,
      cup,
      finches,
      terns,
      division,
      game: async (values = {}) =>
        await makeGame({
          home: finches,
          away: terns,
          divisionId: west,
          ...values
        }),
      admins,
      others
    }
  }
  let nextPerson = 300

  const read = async (gameId: string, user: number): Promise<GameForfeit> => {
    const response = await call(
      'GET',
      `/games/${gameId}/forfeit`,
      undefined,
      user
    )
    const text = await response.text()
    expect(response.status, text).equals(200)
    const raw = JSON.parse(text) as Record<string, unknown>
    expect(Object.keys(raw).sort()).deep.equals([
      'both',
      'result',
      'score',
      'teamIds',
      'undo'
    ])
    return asGameForfeit(raw)
  }
  const nothing = (result: OfficialResult | null = null): GameForfeit => ({
    teamIds: [],
    both: false,
    undo: false,
    result,
    score: null
  })
  /**
   * Holds the read to the routes: each thing it allows the route then does,
   * recording the score it said, and each it does not the route refuses.
   * Leaves the game as it found it. Answers the read.
   */
  const agrees = async (gameId: string, user: number): Promise<GameForfeit> => {
    const said = await read(gameId, user)
    // The game page's gear says the same of its own.
    expect((await detailOf(gameId, user)).canForfeit, `${user} gear`).equals(
      allowsForfeit(said)
    )
    const { home_team_id: home, away_team_id: away } = await row(gameId)
    const undoer = SITE_ADMIN
    const before = await officialOf(gameId)
    for (const body of [
      { forfeitingTeamId: home },
      { forfeitingTeamId: away },
      { both: true as const }
    ]) {
      const label = `${user} ${JSON.stringify(body)}`
      const may =
        'both' in body
          ? said.both
          : said.teamIds.includes(body.forfeitingTeamId)
      const response = await forfeit(gameId, body, user)
      if (!may) {
        expect([403, 404, 409], label).include(response.status)
        expect(await officialOf(gameId), label).deep.equals(before)
        continue
      }
      const { officialResult } = await answerOf(response)
      if ('both' in body)
        expect(
          [officialResult?.homeScore, officialResult?.awayScore],
          label
        ).deep.equals([0, 0])
      else
        expect(
          body.forfeitingTeamId === home
            ? [officialResult?.awayScore, officialResult?.homeScore]
            : [officialResult?.homeScore, officialResult?.awayScore],
          label
        ).deep.equals([said.score?.winner, said.score?.loser])
      // Back to what was held: nothing, or the same result again.
      if (before.official_result == null)
        await answerOf(await undo(gameId, undoer))
      else
        await answerOf(
          await forfeit(
            gameId,
            before.official_result === 'doubleForfeit'
              ? { both: true }
              : { forfeitingTeamId: before.forfeiting_team_id },
            undoer
          )
        )
      expect(await officialOf(gameId), label).deep.equals(before)
    }
    const undone = await undo(gameId, user)
    if (said.undo) {
      await answerOf(undone)
      await answerOf(
        await forfeit(
          gameId,
          before.official_result === 'doubleForfeit'
            ? { both: true }
            : { forfeitingTeamId: before.forfeiting_team_id },
          undoer
        )
      )
    } else expect([403, 404, 409], `${user} DELETE`).include(undone.status)
    expect(await officialOf(gameId), `${user} after`).deep.equals(before)
    return said
  }

  it('frees the rules of a game whose only pitch was taken back under its forfeit, once that is undone, and keeps a scored game’s', async function () {
    const locked = async (id: string): Promise<boolean> =>
      (
        await f.h.db
          .selectFrom('games')
          .select(['locked_at', 'locked_rules', 'home_division_id'])
          .where('id', '=', id)
          .executeTakeFirstOrThrow()
      ).locked_at != null
    const id = await makeGame({
      home: TEAMS.home.id,
      away: TEAMS.away.id,
      divisionId: f.playoffs
    })
    const session = await open(id)
    await score(session, session => [confirmed(session), ball])
    expect(await locked(id)).equals(true)
    expect((await forfeit(id, { both: true }, LEAGUE_ADMIN)).status).equals(200)
    expect(session.undo()).not.equals(null)
    await session.flush()
    expect(session.problem).equals(null)
    expect(await locked(id), 'held under the forfeit').equals(true)
    expect((await undo(id, LEAGUE_ADMIN)).status).equals(200)
    expect(await locked(id)).equals(false)

    const scored = await scoredGame()
    expect(
      (await forfeit(scored.id, { both: true }, LEAGUE_ADMIN)).status
    ).equals(200)
    expect((await undo(scored.id, LEAGUE_ADMIN)).status).equals(200)
    expect(await locked(scored.id)).equals(true)
  })

  it('lets an admin of either team’s division or its league forfeit a game a person made, undo it, and replace the other’s forfeit', async function () {
    const w = await between()
    // Filed in either team's division.
    for (const divisionId of [w.west, w.east]) {
      const game = await w.game({ divisionId })
      for (const admin of [w.admins.west, w.admins.east, w.admins.league]) {
        for (const body of [
          { forfeitingTeamId: w.finches },
          { forfeitingTeamId: w.terns },
          { both: true }
        ])
          await answerOf(await forfeit(game, body, admin))
        await answerOf(await undo(game, admin))
      }
      // Either may take the other's back, or enter another over it.
      await answerOf(await forfeit(game, { both: true }, w.admins.west))
      await answerOf(
        await forfeit(game, { forfeitingTeamId: w.finches }, w.admins.east)
      )
      expect((await officialOf(game)).forfeiting_team_id).equals(w.finches)
      expect((await undo(game, w.admins.west)).status).equals(200)
    }
  })

  it('gives the new right to nobody else, and says who has it', async function () {
    const w = await between()
    const game = await w.game()
    const [teamAdmin, coach, plain] = [
      await person(nextPerson++),
      await person(nextPerson++),
      await person(nextPerson++)
    ]
    await grant(teamAdmin, 'team', w.terns, 'admin')
    await grant(coach, 'team', w.terns, 'coach')
    await member(plain, w.terns)
    // Another division the Terns are in, or left, whose admins see the
    // Terns' games because they are members of the team.
    await member(w.others.north, w.terns)
    await member(w.others.lastYear, w.terns)
    const refusedOf = async (act: 'forfeit' | 'undo'): Promise<void> => {
      for (const user of [
        w.others.north,
        w.others.lastYear,
        teamAdmin,
        coach,
        plain
      ]) {
        const refused =
          act === 'forfeit'
            ? await forfeit(game, { forfeitingTeamId: w.terns }, user)
            : await undo(game, user)
        expect(refused.status, `${act} by ${user}`).equals(403)
        expect(await messageOf(refused)).equals(
          act === 'forfeit'
            ? "Only an admin of either team's division, or of its league, may forfeit this game"
            : "Only an admin of either team's division, or of its league, may undo this forfeit"
        )
      }
    }
    await refusedOf('forfeit')
    await answerOf(await forfeit(game, { both: true }, w.admins.east))
    await refusedOf('undo')
    expect((await officialOf(game)).official_result).equals('doubleForfeit')
    // An outsider, and a member of a team not in the game, are told nothing.
    for (const user of [OUTSIDER, MEMBER]) {
      expect((await forfeit(game, { both: true }, user)).status).equals(404)
      expect((await undo(game, user)).status).equals(404)
    }
  })

  it('takes a crossover’s divisions from its own row, wherever its teams have moved', async function () {
    const w = await between()
    const both = await w.game({ cross: w.cup, countsInBoth: true })
    const allowed = [
      w.admins.west,
      w.admins.league,
      w.admins.cup,
      w.admins.cupLeague
    ]
    for (const admin of allowed) {
      await answerOf(await forfeit(both, { forfeitingTeamId: w.terns }, admin))
      await answerOf(await undo(both, admin))
    }
    // The Terns play in East this season, but not this game.
    expect((await forfeit(both, { both: true }, w.admins.east)).status).equals(
      404
    )
    // They leave both: the row still says the Cup.
    await f.h.db
      .updateTable('division_teams')
      .set({ active: false })
      .where('team_id', '=', w.terns)
      .execute()
    for (const admin of allowed) {
      await answerOf(await forfeit(both, { both: true }, admin))
      await answerOf(await undo(both, admin))
    }

    // Counting only where it is filed: the Cup's admins gain nothing.
    const filed = await w.game({ cross: w.cup, countsInBoth: false })
    for (const admin of [w.admins.cup, w.admins.cupLeague]) {
      expect((await forfeit(filed, { both: true }, admin)).status).equals(404)
      await member(admin, w.finches)
      const refused = await forfeit(filed, { both: true }, admin)
      expect(refused.status).equals(403)
      expect(await messageOf(refused)).equals(
        'Only an admin of its division or league may forfeit this game'
      )
    }
    await answerOf(await forfeit(filed, { both: true }, w.admins.west))
    expect((await undo(filed, w.admins.cup)).status).equals(403)
  })

  it('gives no new right where a team’s division for the game can’t be told, and keeps the filed division’s', async function () {
    const w = await between()
    const startAt = new Date('2027-06-15T17:00:00Z')
    const day = (date: string): Date => new Date(`${date}T00:00:00Z`)
    const visitors = async (
      places: Array<[division: string, joined: string, active: boolean]>
    ): Promise<string> => {
      const id = makeId('team')
      await f.h.db
        .insertInto('teams')
        .values({ id, name: 'Demo Wanderers' })
        .execute()
      for (const [division, joined, active] of places)
        await joins(division, id, active, day(joined))
      return id
    }
    const south = await w.division({ name: 'Demo South' })
    // The other division's admin is on the Finches, so sees each game.
    await member(w.admins.east, w.finches)
    for (const [label, places] of [
      ['in no division of the season', []],
      ['first joined after the game', [[w.east, '2027-06-16', true]]],
      [
        'moved after the game',
        [
          [south, '2027-03-01', false],
          [w.east, '2027-06-20', true]
        ]
      ],
      [
        'went back to a division it had left',
        [
          [w.east, '2027-03-01', true],
          [south, '2027-05-01', false]
        ]
      ]
    ] as Array<[string, Array<[string, string, boolean]>]>) {
      const game = await w.game({ away: await visitors(places), startAt })
      const refused = await forfeit(game, { both: true }, w.admins.east)
      expect(refused.status, label).equals(403)
      expect(await messageOf(refused), label).equals(
        'Only an admin of its division or league may forfeit this game'
      )
      expect(await read(game, w.admins.east), label).deep.equals(nothing())
      await answerOf(await forfeit(game, { both: true }, w.admins.west))
      expect((await undo(game, w.admins.east)).status, label).equals(403)
      await answerOf(await undo(game, w.admins.west))
    }

    // One that moved before the game is told: its new division's admin may.
    const moved = await w.game({
      away: await visitors([
        [south, '2027-03-01', false],
        [w.east, '2027-05-01', true]
      ]),
      startAt
    })
    await answerOf(await forfeit(moved, { both: true }, w.admins.east))

    // A division in no season: only its own admins, and its league's.
    const friendly = await w.game({ divisionId: w.cup, startAt })
    expect(
      (await forfeit(friendly, { both: true }, w.admins.east)).status
    ).equals(403)
    await answerOf(await forfeit(friendly, { both: true }, w.admins.cupLeague))
    await answerOf(await undo(friendly, w.admins.cup))
  })

  it('lets a scorer reset a forfeited game’s sides only as an admin of either team’s division', async function () {
    const w = await between()
    // The scoring fixture's teams, in the two divisions for this season.
    await joins(w.west, TEAMS.home.id)
    await joins(w.east, TEAMS.away.id)
    const id = await makeGame({
      home: TEAMS.home.id,
      away: TEAMS.away.id,
      divisionId: w.west
    })
    const session = await open(id)
    await score(session, session => [confirmed(session), ball, ...walked])
    session.close()
    await answerOf(await forfeit(id, { both: true }, w.admins.west))
    const game = await row(id)
    const swap = {
      homeTeamId: game.home_team_id,
      awayTeamId: game.away_team_id,
      generation: game.play_generation,
      playsDigest: await gamePlaysDigest(f.h.db, game)
    }
    const refused = await call('POST', `/games/${id}/swap-sides`, swap, SCORER)
    expect(refused.status).equals(409)
    expect(await messageOf(refused)).equals(FORFEIT_HELD)
    await grant(w.admins.east, 'team', TEAMS.away.id, 'scorekeeper')
    const reset = await call(
      'POST',
      `/games/${id}/swap-sides`,
      swap,
      w.admins.east
    )
    expect(reset.status, await reset.clone().text()).equals(200)
    expect(await officialOf(id)).deep.equals({ status: 'scheduled', ...NONE })
  })

  it('reads what POST and DELETE would answer each caller, and what a forfeit would record', async function () {
    const w = await between()
    const teamAdmin = await person(nextPerson++)
    const coach = await person(nextPerson++)
    const scorer = await person(nextPerson++)
    await grant(teamAdmin, 'team', w.terns, 'admin')
    await grant(coach, 'team', w.terns, 'coach')
    await grant(scorer, 'team', w.terns, 'scorekeeper')
    const full = {
      teamIds: [w.finches, w.terns],
      both: true,
      undo: false,
      result: null,
      score: { winner: 7, loser: 0 }
    }
    // The published description names these fields, all of them, always there.
    const { GameForfeit } = openApiDocument('0.0.0').components.schemas as {
      GameForfeit: { properties: object; required: string[] }
    }
    const { properties, required } = GameForfeit
    expect(required).has.members(Object.keys(full))
    expect(properties).has.all.keys(Object.keys(full))
    const people = [
      SITE_ADMIN,
      ...Object.values(w.admins),
      w.others.north,
      teamAdmin,
      coach,
      scorer,
      OUTSIDER
    ]
    /** Who the read allows everything, for a game of these two teams. */
    const allowedOf = async (game: string): Promise<number[]> => {
      const allowed: number[] = []
      for (const user of people) {
        const said = await agrees(game, user)
        if (said.both) allowed.push(user)
        expect(said, String(user)).deep.equals(said.both ? full : nothing())
      }
      return allowed
    }
    const { west, east, league, cup, cupLeague } = w.admins
    expect(await allowedOf(await w.game()), 'made by a person').deep.equals([
      SITE_ADMIN,
      west,
      east,
      league
    ])
    expect(
      await allowedOf(await w.game({ cross: w.cup, countsInBoth: true })),
      'the Auto-Scheduler’s'
    ).deep.equals([SITE_ADMIN, west, league, cup, cupLeague])

    // With no division: each team's admin, their own team alone.
    const undivided = await w.game({ divisionId: null })
    expect(await agrees(undivided, teamAdmin)).deep.include({
      teamIds: [w.terns],
      both: false,
      undo: false,
      // The hosts play by their own division's rules, softball's.
      score: { winner: 7, loser: 0 }
    })
    for (const user of [west, east, coach, scorer, OUTSIDER])
      expect(await agrees(undivided, user), String(user)).deep.equals(nothing())

    // Cancelled: nothing for anybody.
    const cancelled = await w.game({ status: 'cancelled' })
    for (const user of [SITE_ADMIN, west, east, teamAdmin])
      expect(await agrees(cancelled, user), String(user)).deep.equals(nothing())

    // Holding a forfeit, which its result is served for to everybody.
    const held = await w.game()
    const { officialResult } = await answerOf(
      await forfeit(held, { forfeitingTeamId: w.terns }, west)
    )
    for (const user of [SITE_ADMIN, west, east, league])
      expect(await agrees(held, user), String(user)).deep.equals({
        ...full,
        undo: true,
        result: officialResult
      })
    for (const user of [cup, teamAdmin, coach, OUTSIDER])
      expect(await agrees(held, user), String(user)).deep.equals(
        nothing(officialResult)
      )
    // A held one the caller may not undo leaves them nothing of their own.
    const theirs = await w.game({ divisionId: null })
    const byHome = await answerOf(
      await forfeit(theirs, { forfeitingTeamId: w.finches }, SITE_ADMIN)
    )
    expect(await agrees(theirs, teamAdmin)).deep.equals(
      nothing(byHome.officialResult)
    )

    // A game whose teams have both left its division: the filed one's admin.
    const left = await w.game({ startAt: new Date('2027-07-01T17:00:00Z') })
    await f.h.db
      .updateTable('division_teams')
      .set({ active: false })
      .where('team_id', 'in', [w.finches, w.terns])
      .execute()
    expect(await allowedOf(left), 'both teams gone').deep.equals([
      SITE_ADMIN,
      west,
      league
    ])

    // A rule changed since is what it says, and records.
    await f.h.db
      .updateTable('divisions')
      .set({
        game_rules: JSON.stringify({ set: 'baseball' })
      })
      .where('id', '=', w.west)
      .execute()
    expect((await agrees(left, west)).score).deep.equals({
      winner: 9,
      loser: 0
    })

    const missing = await call(
      'GET',
      `/games/${makeId('game')}/forfeit`,
      undefined,
      west
    )
    expect(missing.status).equals(404)
    const signedOut = await fetch(`${f.h.origin}/api/v1/games/${left}/forfeit`)
    expect(signedOut.status).equals(401)
  })

  it('costs somebody who administers nothing no read more on the game’s page, and never asks where its teams play', async function () {
    const w = await between()
    const game = await w.game()
    const asked = async (user: number): Promise<string[]> => {
      // Once unrecorded, so that nothing first-time is counted.
      await detailOf(game, user)
      const { sent } = await recordStatements(
        async () => await detailOf(game, user)
      )
      return sent.map(statement => statement.text)
    }
    const reads = (texts: string[]): number =>
      // `knownTeamDivisions` alone reads the filed division beside theirs.
      texts.filter(text => text.includes('as "filed"')).length
    // Whom the fixture calls an outsider administers a league of his own.
    const nobody = await person(nextPerson++)
    expect(reads(await asked(nobody)), 'an outsider').equals(0)
    expect((await detailOf(game, nobody)).canForfeit).equals(false)
    // The right itself is worked out with no statement at all.
    const row = await f.h.db
      .selectFrom('games')
      .selectAll()
      .where('id', '=', game)
      .executeTakeFirstOrThrow()
    const { result, sent } = await recordStatements(
      async () =>
        await forfeitAllowed(
          f.h.db,
          { userId: userIdOfGumbo(nobody), isAdmin: false },
          row,
          {
            isAdmin: false,
            leagueIds: new Set(),
            divisionIds: new Set(),
            teamIds: new Set()
          }
        )
    )
    expect(result).deep.equals({ teamIds: [], both: false, undo: false })
    expect(sent.map(statement => statement.text)).deep.equals([])
    expect(reads(await asked(w.admins.east)), 'an admin').equals(1)
    expect((await detailOf(game, w.admins.east)).canForfeit).equals(true)
  })

  it('gives whoever may only forfeit no other right, and no sight of the game’s notes or arrival time', async function () {
    const w = await between()
    const teamAdmin = await person(nextPerson++)
    await grant(teamAdmin, 'team', w.terns, 'admin')
    const NOTES = 'Meet by the north gate'
    const game = await w.game({ notes: NOTES, arrivalTimeDelta: 30 })
    const { west, east, league } = w.admins
    /** What each sees of the private lines, as before the new right. */
    const sees = async (): Promise<void> => {
      const hosts = (await (
        await call('GET', `/games/${game}`, undefined, west)
      ).json()) as Record<string, unknown>
      expect(hosts).deep.include({ nonMemberView: false, notes: NOTES })
      const other = (await (
        await call('GET', `/games/${game}`, undefined, east)
      ).json()) as Record<string, unknown>
      expect(other).deep.include({
        nonMemberView: true,
        notes: null,
        arrivalTimeDelta: null
      })
      for (const admin of [west, east, league]) {
        const scheduling = await call(
          'GET',
          `/games/${game}/scheduling`,
          undefined,
          admin
        )
        expect(scheduling.status, String(admin)).equals(403)
        expect(JSON.stringify(await read(game, admin))).not.includes(NOTES)
      }
      const scheduler = await call(
        'GET',
        `/games/${game}/scheduling`,
        undefined,
        teamAdmin
      )
      expect(scheduler.status).equals(200)
      expect(await scheduler.text()).includes(NOTES)
    }
    await sees()
    await answerOf(await forfeit(game, { forfeitingTeamId: w.terns }, east))
    await sees()
    await answerOf(await undo(game, east))
    await sees()

    // A Save, a withdrawal and a move stay refused.
    const { game: intent, version } = (await (
      await call('GET', `/games/${game}/scheduling`, undefined, teamAdmin)
    ).json()) as { game: Record<string, unknown>; version: string }
    const before = await row(game)
    for (const [admin, division] of [
      [west, w.west],
      [east, w.east],
      [league, w.west]
    ] as const) {
      const saved = await call(
        'POST',
        '/game-requests',
        {
          sender: { kind: 'team', id: w.terns },
          gameId: game,
          expected: version,
          game: { ...intent, venue: 'Demo Park' },
          idempotencyKey: `forfeit-only-${admin}`
        },
        admin
      )
      expect(saved.status, `a Save by ${admin}`).equals(403)
      for (const teamId of [w.finches, w.terns]) {
        const withdrawn = await call(
          'POST',
          `/games/${game}/withdrawals`,
          { teamId },
          admin
        )
        expect(withdrawn.status, `a withdrawal by ${admin}`).equals(403)
      }
      if (admin === league) continue
      const moved = await call(
        'PUT',
        `/games/${game}/division`,
        { divisionId: division === w.west ? w.east : w.west },
        admin
      )
      expect([403, 404], `a move by ${admin}`).include(moved.status)
    }
    expect(await row(game)).deep.equals(before)
  })

  it('reads in a bounded number of queries, whatever the caller administers', async function () {
    const w = await between()
    const game = await w.game()
    const many = await person(nextPerson++)
    const counted = async (user: number): Promise<number> => {
      const { sent } = await recordStatements(
        async () => await read(game, user)
      )
      return sent.length
    }
    await grant(many, 'division', w.east, 'admin')
    const one = await counted(many)
    for (let i = 0; i < 12; i++)
      await grant(
        many,
        'division',
        await w.division({ name: `Demo Extra ${i}` }),
        'admin'
      )
    expect(await counted(many)).equals(one)
    // The session, the roles, the game, its divisions and its rules.
    expect(one).below(45)
  })

  it('lets a key that may read schedules read what may be forfeited, and no other', async function () {
    const game = await makeGame()
    const path = `/games/${game}/forfeit`
    const schedule = await keyFor(DIVISION_ADMIN, ['schedule:read'])
    const said = await call('GET', path, undefined, schedule)
    expect(said.status).equals(200)
    expect(asGameForfeit(await said.json()).both).equals(true)
    const scoring = await keyFor(DIVISION_ADMIN, ['gameEvents:write'])
    expect((await call('GET', path, undefined, scoring)).status).equals(403)
  })
})
