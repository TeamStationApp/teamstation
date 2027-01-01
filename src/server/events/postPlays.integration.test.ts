import type { AddressInfo } from 'node:net'

import { expect } from 'chai'
import express from 'express'
import type { Kysely, Selectable } from 'kysely'
import { after, afterEach, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import {
  asGameDetail,
  type SaveLineupsBody,
  TeamStationClient
} from '../../common/api'
import { HttpError } from '../../common/errors'
import {
  answeredRules,
  asGameRulesForGame,
  BASEBALL_GAME_RULES,
  type GameRulesForGame
} from '../../common/gameRules/forGame'
import type { StoredGameRules } from '../../common/gameRules/stored'
import { GAME_SOCKET_PROTOCOL, PROTOCOL_HEADER } from '../../common/gameSocket'
import { asPostEventsBody } from '../../common/gumboPlay'
import { makeId } from '../../common/ids'
import type { ScoringAction } from '../../common/scoring/actions'
import { recordOf } from '../../common/scoring/gumbo'
import * as importedRecord from '../../common/scoring/importedRecord'
import { newSetup } from '../../common/scoring/lineup'
import {
  type EventStore,
  ScoringSession,
  type SessionContext
} from '../../common/scoring/session'
import {
  EMPTY_SPOT,
  type GameSetup,
  type GameState,
  POSITIONS,
  SELF_PITCH_ID,
  setupOf,
  type Side
} from '../../common/scoring/state'
import { foldsLikeBaseball } from '../../common/servedGameRules'
import { teamsOfRow } from '../../common/teamLists'
import { userIdOfGumbo } from '../../common/userId'
import { migrations } from '../../migrate/migrations'
import { migrateUp } from '../../migrate/runner'
import { testDatabaseUrl } from '../../migrate/testDatabase'
import { insertFixtureUsers } from '../../test/insertFixtureUsers'
import { game as fixture, TEAMS } from '../../test/scoringGames'
import { softballGame } from '../../test/softballRules'
import type { Actor } from '../auth/sessions'
import { type Database, makeDatabase } from '../db/database'
import { resolvedGame } from '../gameRules/loadGameRules'
import { releaseGameRules, RULES_CHANGED } from '../gameRules/lock'
import { jsonBody } from '../jsonBody'
import type { MediaContext } from '../media/mediaContext'
import { errorHandler } from '../middleware/withErrors'
import { eventRoutes } from '../routes/events'
import { gameRulesRoutes } from '../routes/gameRules'
import { lineupRoutes } from '../routes/lineups'
import { teamRoutes } from '../routes/teams'
import { addPlayEvents } from './playEventTimes'
import { gamePlaysDigest, postGamePlays } from './postPlays'

/**
 * The rules a game is played under are locked by the post that first stores
 * anything scored, refused when a later post was folded under other rules,
 * and released when a post or a reset leaves the game storing nothing scored.
 */

const media: MediaContext = {
  ffmpegPath: 'ffmpeg',
  mediaRoot: '/tmp',
  mediaSecret: 'secret',
  publicUrl: 'http://127.0.0.1',
  space: {
    endpoint: '',
    region: '',
    bucket: '',
    accessKeyId: '',
    secretAccessKey: '',
    pathStyle: false
  }
}

const SCORER: Actor = {
  userId: userIdOfGumbo(500),
  isAdmin: true,
  scopes: []
}
/** The scorer through an API key he made, as a kit or an import posts. */
const KEYED: Actor = {
  ...SCORER,
  apiKey: { id: 'uak_rules_lock', permissions: new Set(['gameEvents:write']) }
}

/** Two divisions' own rules, as they store them, and a game's under each. */
const RULES_A = { set: 'ipride', homeRunLimit: 5 } as const
const RULES_C = { set: 'ipride', homeRunLimit: 1 } as const
const IPRIDE_A = softballGame({ homeRunLimit: 5 })
const IPRIDE_C = softballGame({ homeRunLimit: 1 })

const LEAGUE = 'lea_rules_lock'
const OTHER_LEAGUE = 'lea_rules_lock_other'
/** A season whose two divisions play iPride: A at home, C away. */
const IPRIDE_SEASON = 'szn_rules_ipride'
const DIVISION_A = 'div_rules_a'
const DIVISION_C = 'div_rules_c'
/** A season whose two divisions set no rules: Baseball. */
const BASEBALL_SEASON = 'szn_rules_baseball'
const DIVISION_X = 'div_rules_x'
const DIVISION_Y = 'div_rules_y'
/** A season of the other league, whose rules the league alone sets. */
const LEAGUE_SEASON = 'szn_rules_league'
const DIVISION_P = 'div_rules_p'
const DIVISION_Q = 'div_rules_q'

type GameRow = Selectable<Database['games']>

/** The rules a game resolves to today. */
const resolvedRules = async (
  db: Kysely<Database>,
  gameId: string
): Promise<GameRulesForGame> => (await resolvedGame(db, gameId)).rules

describe('the rules a game locks at its first pitch', function () {
  this.timeout(120000)
  const name = `teamstation_post_rules_${process.pid}_${Date.now()}`
  let admin: Pool
  let db: Kysely<Database>
  let server: ReturnType<express.Express['listen']> | undefined
  let base = ''
  /** The rules the next save carries; null for none. */
  let posting: GameRulesForGame | null = null
  /** Whether the routes are called through the scorer's API key. */
  let keyed = false
  /** Every post of plays the sessions made, with its answer. */
  let posts: Array<{
    body: Record<string, unknown>
    headers: Record<string, string>
    status: number
    answer: Record<string, unknown>
  }> = []

  before(async () => {
    admin = new Pool({ connectionString: testDatabaseUrl })
    await admin.query(`create database ${name}`)
    const url = testDatabaseUrl.replace(/\/[^/]*$/, `/${name}`)
    const pool = new Pool({ connectionString: url })
    await migrateUp(pool, migrations)
    await pool.end()
    db = makeDatabase(url)
    await insertFixtureUsers(
      db,
      [...Array.from({ length: 20 }, (_, i) => i + 1), 500].map(id => ({
        id,
        legacyId: makeId('user'),
        display_name: 'Hank Aaron',
        is_admin: id === 500
      }))
    )
    await db
      .insertInto('teams')
      .values([
        { id: TEAMS.away.id, name: TEAMS.away.name },
        { id: TEAMS.home.id, name: TEAMS.home.name }
      ])
      .execute()
    // Ten a side: the fixture's nine and one more each.
    await db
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
    await db
      .insertInto('leagues')
      .values([
        { id: LEAGUE, name: 'Rules League' },
        { id: OTHER_LEAGUE, name: 'Other League' }
      ])
      .execute()
    const dates = {
      starts_on: '2026-03-01',
      ends_on: '2026-08-31',
      timezone: 'America/Los_Angeles'
    }
    await db
      .insertInto('seasons')
      .values([
        { id: IPRIDE_SEASON, league_id: LEAGUE, name: 'iPride', ...dates },
        { id: BASEBALL_SEASON, league_id: LEAGUE, name: 'Plain', ...dates },
        {
          id: LEAGUE_SEASON,
          league_id: OTHER_LEAGUE,
          name: 'League',
          ...dates
        }
      ])
      .execute()
    const division = (
      id: string,
      leagueId: string,
      seasonId: string,
      name: string,
      rules?: StoredGameRules
    ): {
      id: string
      league_id: string
      season_id: string
      name: string
      year: number
      starts_on: string
      ends_on: string
      game_rules: string | null
    } => ({
      id,
      league_id: leagueId,
      season_id: seasonId,
      name,
      year: 2026,
      starts_on: dates.starts_on,
      ends_on: dates.ends_on,
      game_rules: rules == null ? null : JSON.stringify(rules)
    })
    await db
      .insertInto('divisions')
      .values([
        division(DIVISION_A, LEAGUE, IPRIDE_SEASON, 'A Division', RULES_A),
        division(DIVISION_C, LEAGUE, IPRIDE_SEASON, 'C Division', RULES_C),
        division(DIVISION_X, LEAGUE, BASEBALL_SEASON, 'Majors'),
        division(DIVISION_Y, LEAGUE, BASEBALL_SEASON, 'Minors'),
        division(DIVISION_P, OTHER_LEAGUE, LEAGUE_SEASON, 'P Division'),
        division(DIVISION_Q, OTHER_LEAGUE, LEAGUE_SEASON, 'Q Division')
      ])
      .execute()
    const joined = new Date()
    await db
      .insertInto('division_teams')
      .values(
        [
          [DIVISION_A, TEAMS.home.id],
          [DIVISION_C, TEAMS.away.id],
          [DIVISION_X, TEAMS.home.id],
          [DIVISION_Y, TEAMS.away.id],
          [DIVISION_P, TEAMS.home.id],
          [DIVISION_Q, TEAMS.away.id]
        ].map(([divisionId, teamId]) => ({
          division_id: divisionId,
          team_id: teamId,
          active: true,
          joined_at: joined
        }))
      )
      .execute()

    const app = express()
    app.use(jsonBody)
    app.use((req, _res, next) => {
      req.actor = keyed ? KEYED : SCORER
      next()
    })
    app.use('/api/v1', eventRoutes(db))
    app.use('/api/v1', lineupRoutes(db))
    app.use('/api/v1', gameRulesRoutes(db))
    app.use('/api/v1', teamRoutes(db, media))
    app.use(errorHandler)
    server = app.listen(0, '127.0.0.1')
    await new Promise<void>(resolve => server?.once('listening', resolve))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`
  })

  after(async () => {
    server?.close()
    await db?.destroy()
    await admin.query(`drop database if exists ${name} with (force)`)
    await admin.end()
  })

  afterEach(() => {
    posting = null
    keyed = false
    posts = []
  })

  const newGame = async (
    id: string,
    divisionId: string | null
  ): Promise<void> => {
    await db
      .insertInto('games')
      .values({
        id,
        home_team_id: TEAMS.home.id,
        away_team_id: TEAMS.away.id,
        division_id: divisionId,
        start_at: new Date()
      })
      .execute()
  }
  const row = async (id: string): Promise<GameRow> =>
    await db
      .selectFrom('games')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirstOrThrow()
  const lockOf = async (
    id: string
  ): Promise<{
    rules: GameRulesForGame | null
    at: Date | null
    snapshot: Array<string | null>
  }> => {
    const game = await row(id)
    return {
      rules: asGameRulesForGame(game.locked_rules),
      at: game.locked_at,
      snapshot: [game.home_division_id, game.away_division_id]
    }
  }
  const unlocked = async (id: string): Promise<void> => {
    const game = await row(id)
    expect({
      locked_rules: game.locked_rules,
      locked_at: game.locked_at,
      home_division_id: game.home_division_id,
      away_division_id: game.away_division_id
    }).deep.equals({
      locked_rules: null,
      locked_at: null,
      home_division_id: null,
      away_division_id: null
    })
  }
  /** Whether the game stores a play, or an at-bat past its lineups. */
  const scoring = async (id: string): Promise<boolean> =>
    (await eventsOf(id)).length > 0 || (await row(id)).currentPlay != null
  const eventsOf = async (id: string): Promise<unknown[]> =>
    (
      await db
        .selectFrom('events')
        .select(['atBatIndex', 'gumbo'])
        .where('gameId', '=', id)
        .orderBy('atBatIndex')
        .execute()
    ).map(event => [event.atBatIndex, event.gumbo])
  const call = async (
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {}
  ): Promise<{ status: number; body: Record<string, unknown> }> => {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers
      },
      body: body === undefined ? undefined : JSON.stringify(body)
    })
    return {
      status: response.status,
      body: (await response.json()) as Record<string, unknown>
    }
  }

  /**
   * The app's client against the routes. Each post of plays carries the
   * rules the test is posting (`posting`) in place of the session's, and is
   * kept with its answer.
   */
  const client = new TeamStationClient({
    baseUrl: 'http://placeholder/api/v1',
    token: 'token',
    fetch: async (input, init) => {
      const url = (input as string).replace('http://placeholder/api/v1', base)
      const post = init?.method === 'POST' && /\/games\/[^/]+\/events/.test(url)
      if (!post) return await fetch(url, init)
      const body = JSON.parse(init.body as string) as Record<string, unknown>
      delete body.rules
      if (posting != null) body.rules = posting
      const headers = Object.fromEntries(new Headers(init.headers).entries())
      const response = await fetch(url, {
        ...init,
        body: JSON.stringify(body)
      })
      const text = await response.text()
      posts.push({
        body,
        headers,
        status: response.status,
        answer: JSON.parse(text) as Record<string, unknown>
      })
      return new Response(text, {
        status: response.status,
        headers: response.headers
      })
    }
  })
  const store: EventStore = {
    load: async id => await client.gameEvents(id),
    save: async (id, change, handoff) =>
      await client.saveGameEvents(id, change, handoff)
  }
  const exchanged = (setup: GameSetup): GameSetup => ({
    ...setup,
    sides: { home: setup.sides.away, away: setup.sides.home }
  })
  const contextFor = (
    id: string,
    options: { swapped?: boolean; rules?: GameRulesForGame; setup?: GameSetup }
  ): SessionContext => {
    const setup = options.setup ?? setupOf(fixture())
    return {
      gamePk: id,
      teams:
        options.swapped === true
          ? { home: TEAMS.away, away: TEAMS.home }
          : TEAMS,
      setup: options.swapped === true ? exchanged(setup) : setup,
      rules: options.rules ?? BASEBALL_GAME_RULES
    }
  }
  const open = async (
    id: string,
    options: {
      swapped?: boolean
      rules?: GameRulesForGame
      setup?: GameSetup
    } = {}
  ): Promise<ScoringSession> =>
    await ScoringSession.open(store, id, contextFor(id, options), {
      setTimer: () => null,
      clearTimer: () => undefined
    })
  /** Applies the actions and saves them, as a scorer's device does. */
  const score = async (
    session: ScoringSession,
    actions: (session: ScoringSession) => ScoringAction[]
  ): Promise<void> => {
    for (const action of actions(session))
      expect(
        session.apply(action).problems,
        JSON.stringify(action)
      ).deep.equals([])
    await session.flush()
  }
  const accepted = async (
    session: ScoringSession,
    actions: (session: ScoringSession) => ScoringAction[]
  ): Promise<void> => {
    await score(session, actions)
    expect(session.problem).equals(null)
    expect(posts.map(post => post.status)).not.include(409)
  }
  const confirmed = (session: ScoringSession): ScoringAction => ({
    type: 'lineup',
    kind: 'roster',
    setup: setupOf(session.state),
    confirmed: ['away', 'home']
  })
  /** The lineups confirmed and the first pitch thrown. */
  const firstPitch = (session: ScoringSession): ScoringAction[] => [
    confirmed(session),
    { type: 'pitch', call: 'B' }
  ]
  const ball: ScoringAction = { type: 'pitch', call: 'B' }
  const walked: ScoringAction[] = [
    { type: 'result', eventType: 'intent_walk' },
    { type: 'gameFlow', kind: 'closePlay' }
  ]
  const undo = async (session: ScoringSession): Promise<void> => {
    expect(session.undo().problems).deep.equals([])
    await session.flush()
  }
  /** A session's refusals, as their answers carried them. */
  const refusals = (): Array<Record<string, unknown>> =>
    posts.filter(post => post.status === 409).map(post => post.answer)

  it('locks the rules, the time and both divisions at the first pitch, and keeps them after', async function () {
    await newGame('gam_rules_pitch', DIVISION_A)
    const resolved = await resolvedRules(db, 'gam_rules_pitch')
    expect(resolved.homeRunLimit).deep.equals({ home: 5, away: 1 })
    const session = await open('gam_rules_pitch', { rules: resolved })
    posting = resolved
    await accepted(session, firstPitch)
    const locked = await lockOf('gam_rules_pitch')
    expect(locked.rules).deep.equals(resolved)
    expect(locked.at).instanceOf(Date)
    expect(locked.snapshot).deep.equals([DIVISION_A, DIVISION_C])
    // A second pitch leaves the lock as it was.
    await accepted(session, () => [ball])
    expect(await lockOf('gam_rules_pitch')).deep.equals(locked)
    session.close()
  })

  it('locks at the first stored play of a game with none, and a second play leaves it', async function () {
    await newGame('gam_rules_play', DIVISION_X)
    const stolen = (index: number): unknown => ({
      about: { atBatIndex: index, inning: 1, halfInning: 'top' },
      result: { eventType: 'stolen_base', awayScore: null, homeScore: null }
    })
    const post = async (plays: unknown[]): Promise<void> => {
      await postGamePlays(
        db,
        'gam_rules_play',
        asPostEventsBody({ plays, source: { system: 'manual' } })
      )
    }
    await post([])
    await unlocked('gam_rules_play')
    await post([stolen(0)])
    const locked = await lockOf('gam_rules_play')
    expect(locked.rules).deep.equals(await resolvedRules(db, 'gam_rules_play'))
    expect(locked.rules).deep.equals(BASEBALL_GAME_RULES)
    expect(locked.snapshot).deep.equals([DIVISION_X, DIVISION_Y])
    await post([stolen(0), stolen(1)])
    expect(await lockOf('gam_rules_play')).deep.equals(locked)
  })

  it('leaves a game unlocked after a pregame post and a lineups save', async function () {
    await newGame('gam_rules_pregame', DIVISION_A)
    const session = await open('gam_rules_pregame', {
      rules: IPRIDE_A,
      setup: tenASide(IPRIDE_A)
    })
    posting = IPRIDE_A
    await accepted(session, session => [confirmed(session)])
    await unlocked('gam_rules_pregame')
    const state = session.state
    session.close()
    const read = await call('GET', '/games/gam_rules_pregame/lineups')
    expect(read.status).equals(200)
    const saved = await call('POST', '/games/gam_rules_pregame/lineups', {
      ...lineupsBody(state, 'home'),
      base: read.body.digest
    })
    expect(saved.status, JSON.stringify(saved.body)).equals(200)
    await unlocked('gam_rules_pregame')
  })

  it('locks the rules the scorer posted when the league changed them after he opened the game', async function () {
    await newGame('gam_rules_opened', DIVISION_P)
    await setLeague(OTHER_LEAGUE, RULES_C)
    const opened = await resolvedRules(db, 'gam_rules_opened')
    expect(opened).deep.equals(IPRIDE_C)
    const session = await open('gam_rules_opened', { rules: opened })
    await setLeague(OTHER_LEAGUE, RULES_A)
    posting = opened
    await accepted(session, firstPitch)
    expect((await lockOf('gam_rules_opened')).rules).deep.equals(opened)
    session.close()
    await setLeague(OTHER_LEAGUE, null)
  })

  it('refuses a later post folded under other rules with the locked rules, writing nothing', async function () {
    await newGame('gam_rules_stale', DIVISION_X)
    const scorer = await open('gam_rules_stale', { rules: IPRIDE_C })
    posting = IPRIDE_C
    await accepted(scorer, firstPitch)
    const accepted_ = posts.at(-1)!
    const before = {
      game: await row('gam_rules_stale'),
      events: await eventsOf('gam_rules_stale')
    }

    posts = []
    const other = await open('gam_rules_stale', { rules: IPRIDE_A })
    posting = IPRIDE_A
    await score(other, () => [ball])
    expect(other.problem).not.equals(null)
    const [refused] = refusals()
    expect(refused).deep.include({
      code: 'conflict',
      message: RULES_CHANGED
    })
    expect(refused.details).deep.equals({
      stale: true,
      reason: 'rulesChanged',
      rules: IPRIDE_C
    })
    expect(posts.every(post => post.status === 409)).equals(true)
    expect(await row('gam_rules_stale')).deep.equals(before.game)
    expect(await eventsOf('gam_rules_stale')).deep.equals(before.events)
    other.close()
    scorer.close()

    // An accepted save sent again is answered as before, whatever its rules.
    const again = await call(
      'POST',
      '/games/gam_rules_stale/events',
      accepted_.body,
      Object.fromEntries(
        Object.entries(accepted_.headers).filter(
          ([key]) => key !== 'content-length'
        )
      )
    )
    expect(again.status, JSON.stringify(again.body)).equals(200)
    expect(await row('gam_rules_stale')).deep.equals(before.game)
  })

  /** The other league asks at game start: 5 for the home division, 1 for the visitors'. */
  const asking = async (work: () => Promise<void>): Promise<void> => {
    const limit = async (rules: StoredGameRules | null): Promise<void> => {
      await db
        .updateTable('divisions')
        .set({ game_rules: rules == null ? null : JSON.stringify(rules) })
        .where('id', '=', DIVISION_Q)
        .execute()
    }
    await setLeague(OTHER_LEAGUE, { ...RULES_A, betweenDivisions: 'choose' })
    await limit({ homeRunLimit: 1 })
    try {
      await work()
    } finally {
      await limit(null)
      await setLeague(OTHER_LEAGUE, null)
    }
  }
  const setAnswer = async (id: string, answer: string): Promise<void> => {
    await db
      .updateTable('games')
      .set({ home_run_rule: answer as 'own' })
      .where('id', '=', id)
      .execute()
  }

  it('stores the answer the first scored save brings, with its lock', async function () {
    await asking(async () => {
      await newGame('gam_rules_brings', DIVISION_P)
      const asked = await resolvedRules(db, 'gam_rules_brings')
      expect(asked.pending).deep.equals(['homeRuns'])
      posting = answeredRules(asked, 'lower')
      const session = await open('gam_rules_brings', { rules: posting })
      await accepted(session, session => [confirmed(session)])
      // The lineups alone answer nothing.
      expect((await row('gam_rules_brings')).home_run_rule).equals(null)
      await accepted(session, () => [ball])
      session.close()
      expect((await row('gam_rules_brings')).home_run_rule).equals('lower')
      expect((await lockOf('gam_rules_brings')).rules).deep.equals(posting)
    })
  })

  it('keeps the first answer over a save’s other one: taken where both fold alike, refused where they do not', async function () {
    await asking(async () => {
      await newGame('gam_rules_second', DIVISION_P)
      const asked = await resolvedRules(db, 'gam_rules_second')
      await setAnswer('gam_rules_second', 'home')
      const first = answeredRules(asked, 'home')
      const lower = await open('gam_rules_second', {
        rules: answeredRules(asked, 'lower')
      })
      posting = answeredRules(asked, 'lower')
      await score(lower, firstPitch)
      expect(refusals().at(-1)?.details).deep.include({
        reason: 'rulesChanged',
        rules: first
      })
      lower.close()
      expect(await scoring('gam_rules_second')).equals(false)
      await unlocked('gam_rules_second')

      posts = []
      const higher = await open('gam_rules_second', {
        rules: answeredRules(asked, 'higher')
      })
      posting = answeredRules(asked, 'higher')
      await accepted(higher, firstPitch)
      higher.close()
      expect((await row('gam_rules_second')).home_run_rule).equals('home')
      expect((await lockOf('gam_rules_second')).rules).deep.equals(first)
    })
  })

  it('refuses a scored save that still asks, once the game has an answer, and takes it under the game’s rules', async function () {
    await asking(async () => {
      await newGame('gam_rules_unheard', DIVISION_P)
      const asked = await resolvedRules(db, 'gam_rules_unheard')
      expect(asked.pending).deep.equals(['homeRuns'])
      await setAnswer('gam_rules_unheard', 'lower')
      const answered = answeredRules(asked, 'lower')
      const ended: ScoringAction = {
        type: 'gameFlow',
        kind: 'endHalf',
        keepAtBat: true
      }
      const older = await open('gam_rules_unheard', { rules: asked })
      posting = asked
      await score(older, session => [confirmed(session), ended])
      expect(refusals().at(-1)?.details).deep.include({
        reason: 'rulesChanged',
        rules: answered
      })
      older.close()
      await unlocked('gam_rules_unheard')

      posts = []
      const rebuilt = await open('gam_rules_unheard', { rules: answered })
      posting = answered
      await accepted(rebuilt, session => [confirmed(session), ended])
      rebuilt.close()
      expect((await row('gam_rules_unheard')).home_run_rule).equals('lower')
      expect((await lockOf('gam_rules_unheard')).rules).deep.equals(answered)
    })
  })

  it('locks what an answered save was scored under, and stores no answer, once the league stopped asking', async function () {
    let answered = IPRIDE_A
    await asking(async () => {
      await newGame('gam_rules_stopped', DIVISION_P)
      answered = answeredRules(
        await resolvedRules(db, 'gam_rules_stopped'),
        'lower'
      )
    })
    posting = answered
    const session = await open('gam_rules_stopped', { rules: answered })
    await accepted(session, firstPitch)
    session.close()
    expect((await row('gam_rules_stopped')).home_run_rule).equals(null)
    expect((await lockOf('gam_rules_stopped')).rules).deep.equals(answered)
  })

  it('answers a save built on an older state superseded before it looks at its rules', async function () {
    await newGame('gam_rules_older', DIVISION_A)
    const winner = await open('gam_rules_older', { rules: IPRIDE_A })
    const loser = await open('gam_rules_older', { rules: IPRIDE_C })
    posting = await resolvedRules(db, 'gam_rules_older')
    await accepted(winner, firstPitch)
    const before = await row('gam_rules_older')
    posts = []
    posting = IPRIDE_C
    await score(loser, firstPitch)
    expect(posts[0].status).equals(200)
    expect(posts[0].answer.superseded).equals(true)
    expect(await row('gam_rules_older')).deep.equals(before)
    winner.close()
    loser.close()
  })

  it('keeps the answer through a swap and a reset', async function () {
    await asking(async () => {
      await newGame('gam_rules_kept', DIVISION_P)
      const asked = await resolvedRules(db, 'gam_rules_kept')
      await setAnswer('gam_rules_kept', 'home')
      const swap = async (extra: object = {}): Promise<void> => {
        const game = await row('gam_rules_kept')
        const swapped = await call('POST', '/games/gam_rules_kept/swap-sides', {
          homeTeamId: game.home_team_id,
          awayTeamId: game.away_team_id,
          ...extra
        })
        expect(swapped.status, JSON.stringify(swapped.body)).equals(200)
        expect((await row('gam_rules_kept')).home_run_rule).equals('home')
      }
      await swap()
      // The limit of the team that is home now.
      expect(
        (await resolvedRules(db, 'gam_rules_kept')).homeRunLimit
      ).deep.equals({ home: 1, away: 1 })
      await swap()
      posting = answeredRules(asked, 'home')
      const session = await open('gam_rules_kept', { rules: posting })
      await accepted(session, firstPitch)
      session.close()
      const game = await row('gam_rules_kept')
      await swap({
        generation: game.play_generation,
        playsDigest: await gamePlaysDigest(db, game)
      })
      await unlocked('gam_rules_kept')
      expect(await resolvedRules(db, 'gam_rules_kept')).deep.include({
        pending: [],
        answer: 'home'
      })
    })
  })

  it('accepts a Baseball session’s post on a Baseball game locked with its divisions, and refuses it on an iPride one', async function () {
    // Locked by a post with no rules: what the game resolves to, Baseball.
    await newGame('gam_rules_baseball', DIVISION_X)
    const resolved = await resolvedRules(db, 'gam_rules_baseball')
    const scorer = await open('gam_rules_baseball')
    posting = null
    await accepted(scorer, firstPitch)
    const locked = await lockOf('gam_rules_baseball')
    expect(locked.rules).deep.equals(resolved)
    expect(locked.snapshot.slice(0, 2)).deep.equals([DIVISION_X, DIVISION_Y])
    // A tool's session that opens on Baseball posts it.
    posting = BASEBALL_GAME_RULES
    const before = (await eventsOf('gam_rules_baseball')).length
    await accepted(scorer, () => [...walked])
    expect((await eventsOf('gam_rules_baseball')).length).equals(before + 1)
    expect(await lockOf('gam_rules_baseball')).deep.equals(locked)
    // Without rules too, the lock stays.
    posting = null
    await accepted(scorer, () => [ball])
    expect(await lockOf('gam_rules_baseball')).deep.equals(locked)
    scorer.close()

    await newGame('gam_rules_ipride', DIVISION_X)
    const ipride = await open('gam_rules_ipride', { rules: IPRIDE_C })
    posting = IPRIDE_C
    await accepted(ipride, firstPitch)
    ipride.close()
    const held = {
      game: await row('gam_rules_ipride'),
      events: await eventsOf('gam_rules_ipride')
    }
    posts = []
    const tool = await open('gam_rules_ipride')
    posting = BASEBALL_GAME_RULES
    await score(tool, () => [ball])
    expect(
      refusals().map(answer => (answer.details as { reason?: string }).reason)
    ).include('rulesChanged')
    expect(await row('gam_rules_ipride')).deep.equals(held.game)
    expect(await eventsOf('gam_rules_ipride')).deep.equals(held.events)
    tool.close()

    // The first post of a Baseball session locks Baseball, with the
    // divisions the game resolves to.
    posts = []
    await newGame('gam_rules_tool', DIVISION_A)
    const first = await open('gam_rules_tool')
    posting = BASEBALL_GAME_RULES
    await accepted(first, firstPitch)
    const tooled = await lockOf('gam_rules_tool')
    expect(tooled.rules).deep.equals(BASEBALL_GAME_RULES)
    expect(tooled.snapshot).deep.equals([DIVISION_A, DIVISION_C])
    first.close()
  })

  it('saves and reads back a game whose home side pitches to itself, the stand-in kept as the stand-in', async function () {
    await newGame('gam_rules_selfpitch', DIVISION_A)
    const resolved = await resolvedRules(db, 'gam_rules_selfpitch')
    expect(foldsLikeBaseball(resolved)).equals(false)
    const scorer = await open('gam_rules_selfpitch', { rules: resolved })
    posting = resolved
    const toItself: ScoringAction = {
      type: 'lineup',
      kind: 'position',
      side: 'home',
      position: 'P',
      player: SELF_PITCH_ID
    }
    await accepted(scorer, session => [
      confirmed(session),
      toItself,
      ball,
      ...walked,
      ball
    ])
    expect(posts.length).above(0)
    expect(posts.map(post => post.status)).deep.equals(posts.map(() => 200))
    scorer.close()
    expect((await eventsOf('gam_rules_selfpitch')).length).above(0)
    // Read back, as the next device opens it, and scored on.
    const next = await open('gam_rules_selfpitch', { rules: resolved })
    expect(next.state.liveData.boxscore.teams.home.defense.P).equals(
      SELF_PITCH_ID
    )
    posts = []
    await accepted(next, () => [ball])
    expect(posts.map(post => post.status)).deep.equals([200])
    next.close()
  })

  it('refuses a record whose stored setup puts the stand-in at P on a Baseball game, with no lineup action to try', async function () {
    await newGame('gam_rules_selfpitch_stored', DIVISION_X)
    const scorer = await open('gam_rules_selfpitch_stored')
    await accepted(scorer, session => [confirmed(session), ball, ...walked])
    scorer.close()
    const held = {
      game: await row('gam_rules_selfpitch_stored'),
      events: await eventsOf('gam_rules_selfpitch_stored')
    }
    expect(held.events.length).above(0)
    // The same records, their actions untouched, each setup's home P made
    // the stand-in.
    const plays = held.events.map(event => {
      const gumbo = structuredClone((event as [number, unknown])[1]) as {
        teamStation: {
          setupBefore: {
            sides?: Record<Side, { defense: Record<string, unknown> }>
            teams?: Record<string, { defense: Record<string, unknown> }>
          }
        }
      }
      const setup = gumbo.teamStation.setupBefore
      const home = setup.sides?.home ?? setup.teams![TEAMS.home.id]
      home.defense.P = SELF_PITCH_ID
      return gumbo
    })
    const refused: unknown = await postGamePlays(
      db,
      'gam_rules_selfpitch_stored',
      asPostEventsBody({ plays, source: { system: 'teamstation' } })
    ).then(
      () => null,
      (error: unknown) => error
    )
    expect(refused).instanceOf(HttpError)
    expect((refused as HttpError).status).equals(409)
    expect((refused as HttpError).message).equals(
      `${TEAMS.home.name} has an invalid or duplicate defender.`
    )
    expect(await row('gam_rules_selfpitch_stored')).deep.equals(held.game)
    expect(await eventsOf('gam_rules_selfpitch_stored')).deep.equals(
      held.events
    )
  })

  it('saves and reads back an order with empty spots, each an automatic out', async function () {
    await newGame('gam_rules_short', DIVISION_A)
    const resolved = await resolvedRules(db, 'gam_rules_short')
    expect(resolved.rules).deep.include({ missingBatter: 'out' })
    const scorer = await open('gam_rules_short', { rules: resolved })
    posting = resolved
    const spots = (session: ScoringSession): number[] =>
      session.state.liveData.boxscore.teams.away.battingOrder
    await accepted(scorer, session => [
      confirmed(session),
      {
        type: 'lineup',
        kind: 'battingOrder',
        side: 'away',
        order: [spots(session)[0], EMPTY_SPOT, ...spots(session).slice(1)]
      },
      ball,
      ...walked,
      ball
    ])
    expect(posts.map(post => post.status)).deep.equals(posts.map(() => 200))
    const order = [...spots(scorer)]
    scorer.close()
    const next = await open('gam_rules_short', { rules: resolved })
    expect(spots(next)).deep.equals(order)
    expect(
      next.state.liveData.plays.allPlays.map(play => play.result.eventType)
    ).include('ts_automatic_out')
    next.close()
  })

  it('refuses a record whose stored setup leaves a spot empty on a Baseball game', async function () {
    await newGame('gam_rules_short_stored', DIVISION_X)
    const scorer = await open('gam_rules_short_stored')
    await accepted(scorer, session => [confirmed(session), ball, ...walked])
    scorer.close()
    const held = await eventsOf('gam_rules_short_stored')
    expect(held.length).above(0)
    const plays = held.map(event => {
      const gumbo = structuredClone((event as [number, unknown])[1]) as {
        teamStation: {
          setupBefore: {
            sides?: Record<Side, { battingOrder: number[] }>
            teams?: Record<string, { battingOrder: number[] }>
          }
        }
      }
      const setup = gumbo.teamStation.setupBefore
      const home = setup.sides?.home ?? setup.teams![TEAMS.home.id]
      home.battingOrder[1] = EMPTY_SPOT
      return gumbo
    })
    const refused: unknown = await postGamePlays(
      db,
      'gam_rules_short_stored',
      asPostEventsBody({ plays, source: { system: 'teamstation' } })
    ).then(
      () => null,
      (error: unknown) => error
    )
    expect(refused).instanceOf(HttpError)
    expect((refused as HttpError).status).equals(409)
    expect((refused as HttpError).message).equals(
      `${TEAMS.home.name} cannot leave a spot empty under this game's rules.`
    )
    expect(await eventsOf('gam_rules_short_stored')).deep.equals(held)
  })

  it('locks what the game resolves to for an API key’s post with no rules', async function () {
    await newGame('gam_rules_none', DIVISION_A)
    const resolved = await resolvedRules(db, 'gam_rules_none')
    const session = await open('gam_rules_none', { rules: resolved })
    posting = null
    keyed = true
    await accepted(session, firstPitch)
    expect((await lockOf('gam_rules_none')).rules).deep.equals(resolved)
    session.close()
  })

  it('refuses a person’s post with no rules at protocol 9 to a game that does not fold like Baseball, unlocked or locked, with its rules, and takes it on a Baseball game and from an API key', async function () {
    // A session opened on a detail read before Game Rules folds as Baseball
    // and posts no rules.
    const unruled = async (
      id: string,
      actions: (session: ScoringSession) => ScoringAction[]
    ): Promise<{ refusal: Record<string, unknown> }> => {
      posts = []
      posting = null
      const session = await open(id)
      await score(session, actions)
      expect(session.problem).not.equals(null)
      session.close()
      expect(posts).not.have.length(0)
      for (const post of posts) {
        expect(post.status, JSON.stringify(post.answer)).equals(409)
        expect(post.body).not.to.have.property('rules')
        expect(post.headers[PROTOCOL_HEADER]).equals(
          String(GAME_SOCKET_PROTOCOL)
        )
      }
      expect(posts[0].answer).deep.include({
        code: 'conflict',
        message: RULES_CHANGED
      })
      return { refusal: posts[0].answer }
    }
    await newGame('gam_rules_unruled', DIVISION_A)
    try {
      // Unlocked: refused with what the game resolves to, and nothing is
      // written or locked.
      const resolved = await resolvedRules(db, 'gam_rules_unruled')
      expect(foldsLikeBaseball(resolved)).equals(false)
      const before = await row('gam_rules_unruled')
      const first = await unruled('gam_rules_unruled', firstPitch)
      expect(first.refusal.details).deep.equals({
        stale: true,
        reason: 'rulesChanged',
        rules: JSON.parse(JSON.stringify(resolved))
      })
      await unlocked('gam_rules_unruled')
      expect(await row('gam_rules_unruled')).deep.equals(before)
      expect(await eventsOf('gam_rules_unruled')).deep.equals([])

      // An API key's post with no rules is taken, as before, and locks what
      // the game resolves to.
      posts = []
      keyed = true
      const kit = await open('gam_rules_unruled')
      await accepted(kit, firstPitch)
      kit.close()
      keyed = false
      const locked = await lockOf('gam_rules_unruled')
      expect(locked.rules).deep.equals(resolved)

      // Locked: the division moves on, and the post is refused with the
      // locked rules, not the new resolution; the lock and plays stay.
      await setDivision(DIVISION_A, RULES_C)
      expect(
        (await resolvedRules(db, 'gam_rules_unruled')).homeRunLimit
      ).not.deep.equals(resolved.homeRunLimit)
      const held = {
        game: await row('gam_rules_unruled'),
        events: await eventsOf('gam_rules_unruled')
      }
      const later = await unruled('gam_rules_unruled', () => [ball])
      expect(later.refusal.details).deep.equals({
        stale: true,
        reason: 'rulesChanged',
        rules: JSON.parse(JSON.stringify(locked.rules))
      })
      expect(await row('gam_rules_unruled')).deep.equals(held.game)
      expect(await eventsOf('gam_rules_unruled')).deep.equals(held.events)
      expect(await lockOf('gam_rules_unruled')).deep.equals(locked)
    } finally {
      await setDivision(DIVISION_A, RULES_A)
    }

    // A Baseball game takes the same post, and locks Baseball.
    await newGame('gam_rules_unruled_plain', DIVISION_X)
    posts = []
    posting = null
    const plain = await open('gam_rules_unruled_plain')
    await accepted(plain, firstPitch)
    plain.close()
    expect(posts.every(post => !('rules' in post.body))).equals(true)
    const baseball = await lockOf('gam_rules_unruled_plain')
    expect(baseball.rules).deep.equals(
      await resolvedRules(db, 'gam_rules_unruled_plain')
    )
    expect(foldsLikeBaseball(baseball.rules!)).equals(true)
  })

  it('locks an outside scorer’s game and converts its records with the locked rules', async function () {
    const folded: Array<{ setup: unknown; rules: unknown }> = []
    const records = importedRecord as unknown as Record<
      'importedSetup' | 'importedRecords',
      (...args: unknown[]) => unknown
    >
    const realSetup = records.importedSetup
    const realRecords = records.importedRecords
    records.importedSetup = (...args: unknown[]) => {
      folded.push({ setup: args[3], rules: undefined })
      return realSetup(...args)
    }
    records.importedRecords = (...args: unknown[]) => {
      folded.push({
        setup: undefined,
        rules: (args[1] as { rules?: unknown }).rules
      })
      return realRecords(...args)
    }
    const single = (index: number): unknown => ({
      about: { atBatIndex: index, inning: 1, halfInning: 'top' },
      result: { eventType: 'single', awayScore: null, homeScore: null },
      matchup: { batter: { id: 1 }, pitcher: { id: 10 } }
    })
    const outside = async (id: string, plays: unknown[]): Promise<void> => {
      await postGamePlays(db, id, asPostEventsBody({ plays }))
    }
    try {
      await newGame('gam_rules_outside', DIVISION_A)
      await setDivision(DIVISION_A, RULES_C)
      await outside('gam_rules_outside', [single(0)])
      const locked = await lockOf('gam_rules_outside')
      expect(locked.rules?.homeRunLimit).deep.equals({ home: 1, away: 1 })
      expect(folded.map(fold => fold.rules).filter(Boolean)).deep.equals([
        JSON.parse(JSON.stringify(locked.rules))
      ])
      expect(folded.map(fold => fold.setup).filter(Boolean)).deep.equals([
        locked.rules!.rules
      ])
      // The division moves on; the game converts with its locked rules.
      await setDivision(DIVISION_A, RULES_A)
      folded.length = 0
      await outside('gam_rules_outside', [single(0), single(1)])
      expect(await lockOf('gam_rules_outside')).deep.equals(locked)
      expect(
        folded
          .map(
            fold =>
              (fold.rules as GameRulesForGame | undefined)?.homeRunLimit.home
          )
          .filter(Boolean)
      ).deep.equals([1])

      // The importer's events, on a game whose plays hold no lock, lock it.
      await releaseGameRules(db, 'gam_rules_outside')
      folded.length = 0
      await addPlayEvents(db, 'gam_rules_outside', {
        plays: [
          {
            atBatIndex: 0,
            playEvents: [
              {
                type: 'pitch',
                isPitch: true,
                startTime: '2026-04-01T18:00:00Z',
                details: {
                  call: { code: 'B', description: 'Ball' },
                  code: 'B',
                  description: 'Ball',
                  isInPlay: false,
                  isStrike: false,
                  isBall: true,
                  isOut: false
                },
                count: { balls: 1, strikes: 0, outs: 0 }
              }
            ]
          }
        ]
      })
      const patched = await lockOf('gam_rules_outside')
      expect(patched.rules?.homeRunLimit).deep.equals({ home: 5, away: 1 })
      expect(
        folded
          .map(
            fold =>
              (fold.rules as GameRulesForGame | undefined)?.homeRunLimit.home
          )
          .filter(Boolean)
      ).deep.equals([5])

      // A post that empties the game, with no at-bat stored, releases it.
      await outside('gam_rules_outside', [])
      await unlocked('gam_rules_outside')

      // One that keeps an outside at-bat still stores something scored.
      await newGame('gam_rules_at_bat', DIVISION_A)
      await outside('gam_rules_at_bat', [single(0)])
      await db
        .updateTable('games')
        .set({
          currentPlay: JSON.stringify({
            about: {
              atBatIndex: 1,
              inning: 1,
              halfInning: 'top',
              isComplete: false
            },
            playEvents: [{ isPitch: true, details: { call: { code: 'B' } } }]
          })
        })
        .where('id', '=', 'gam_rules_at_bat')
        .execute()
      const kept = await lockOf('gam_rules_at_bat')
      await outside('gam_rules_at_bat', [])
      expect(await lockOf('gam_rules_at_bat')).deep.equals(kept)
      expect(kept.rules).not.equals(null)
    } finally {
      records.importedSetup = realSetup
      records.importedRecords = realRecords
      await setDivision(DIVISION_A, RULES_A)
    }
  })

  it('replays the post with the rules it locked: a tenth fielder at SF', async function () {
    await newGame('gam_rules_ten', DIVISION_X)
    const setup = tenASide(IPRIDE_C)
    expect(setup.sides.home.defense.SF).a('number')
    const session = await open('gam_rules_ten', { rules: IPRIDE_C, setup })
    posting = IPRIDE_C
    await accepted(session, firstPitch)
    session.close()
    const game = await row('gam_rules_ten')
    expect(asGameRulesForGame(game.locked_rules)).deep.equals(IPRIDE_C)
    const record = recordOf(game.currentPlay, teamsOfRow(game))
    expect(record?.setupBefore.sides.home.defense.SF).equals(
      setup.sides.home.defense.SF
    )
  })

  it('clears the lock with a reset, and the next first pitch locks again', async function () {
    await newGame('gam_rules_reset', DIVISION_A)
    const session = await open('gam_rules_reset', { rules: IPRIDE_A })
    posting = await resolvedRules(db, 'gam_rules_reset')
    await accepted(session, firstPitch)
    session.close()
    expect((await lockOf('gam_rules_reset')).rules).not.equals(null)
    const game = await row('gam_rules_reset')
    const reset = await call('POST', '/games/gam_rules_reset/swap-sides', {
      homeTeamId: game.home_team_id,
      awayTeamId: game.away_team_id,
      generation: game.play_generation,
      playsDigest: await gamePlaysDigest(db, game)
    })
    expect(reset.status, JSON.stringify(reset.body)).equals(200)
    expect(reset.body.generation).equals(game.play_generation + 1)
    await unlocked('gam_rules_reset')
    posting = await resolvedRules(db, 'gam_rules_reset')
    const again = await open('gam_rules_reset', {
      swapped: true,
      rules: posting
    })
    await accepted(again, firstPitch)
    again.close()
    const relocked = await lockOf('gam_rules_reset')
    // The sides were swapped with the reset: the away team now hosts.
    expect(relocked.snapshot.slice(0, 2)).deep.equals([DIVISION_C, DIVISION_A])
    expect(relocked.rules?.homeRunLimit).deep.equals({ home: 1, away: 5 })
  })

  it('releases the lock when the first pitch is taken back, so a swap carries none and the next pitch locks the new sides', async function () {
    await newGame('gam_rules_back', DIVISION_A)
    const session = await open('gam_rules_back', { rules: IPRIDE_A })
    posting = await resolvedRules(db, 'gam_rules_back')
    await accepted(session, firstPitch)
    const first = await lockOf('gam_rules_back')
    expect(first.rules?.homeRunLimit).deep.equals({ home: 5, away: 1 })
    expect(first.snapshot.slice(0, 2)).deep.equals([DIVISION_A, DIVISION_C])
    await undo(session)
    expect(session.problem).equals(null)
    expect(posts.at(-1)?.status).equals(200)
    session.close()
    await unlocked('gam_rules_back')
    const read = await call('GET', '/games/gam_rules_back/rules')
    expect(read.status).equals(200)
    expect(read.body.locked).equals(false)

    const game = await row('gam_rules_back')
    const swapped = await call('POST', '/games/gam_rules_back/swap-sides', {
      homeTeamId: game.home_team_id,
      awayTeamId: game.away_team_id
    })
    expect(swapped.status, JSON.stringify(swapped.body)).equals(200)
    expect(swapped.body.reset).deep.equals({ atBats: 0, innings: 0 })
    await unlocked('gam_rules_back')
    const detail = await call('GET', '/games/gam_rules_back')
    expect(detail.status).equals(200)
    const served = asGameDetail(detail.body).rules
    expect(served?.homeRunLimit).deep.equals({ home: 1, away: 5 })

    const again = await open('gam_rules_back', { swapped: true, rules: served })
    posting = served ?? null
    await accepted(again, firstPitch)
    again.close()
    const relocked = await lockOf('gam_rules_back')
    expect(relocked.rules?.homeRunLimit).deep.equals({ home: 1, away: 5 })
    expect(relocked.snapshot.slice(0, 2)).deep.equals([DIVISION_C, DIVISION_A])
  })

  it('releases the lock when the only stored play is taken back, and keeps it for a later pitch or play', async function () {
    await newGame('gam_rules_walk', DIVISION_X)
    const session = await open('gam_rules_walk')
    await accepted(session, session => [confirmed(session), ...walked])
    expect((await eventsOf('gam_rules_walk')).length).equals(1)
    const locked = await lockOf('gam_rules_walk')
    expect(locked.rules).not.equals(null)
    // Each take-back that leaves something scored keeps the lock; the one
    // that leaves no play and only the lineups releases it.
    for (let undone = 0; await scoring('gam_rules_walk'); undone++) {
      expect(undone).below(6)
      expect(await lockOf('gam_rules_walk')).deep.equals(locked)
      await undo(session)
      expect(session.problem).equals(null)
    }
    expect(await eventsOf('gam_rules_walk')).deep.equals([])
    await unlocked('gam_rules_walk')
    session.close()

    await newGame('gam_rules_later', DIVISION_X)
    const later = await open('gam_rules_later')
    await accepted(later, session => [...firstPitch(session), ball])
    const pitched = await lockOf('gam_rules_later')
    await undo(later)
    expect((await row('gam_rules_later')).currentPlay).not.equals(null)
    expect(await lockOf('gam_rules_later')).deep.equals(pitched)
    later.close()

    await newGame('gam_rules_two', DIVISION_X)
    const two = await open('gam_rules_two')
    await accepted(two, session => [confirmed(session), ...walked, ...walked])
    expect((await eventsOf('gam_rules_two')).length).equals(2)
    const played = await lockOf('gam_rules_two')
    for (
      let undone = 0;
      (await eventsOf('gam_rules_two')).length > 1;
      undone++
    ) {
      expect(undone).below(6)
      await undo(two)
      expect(two.problem).equals(null)
    }
    expect((await eventsOf('gam_rules_two')).length).equals(1)
    expect(await lockOf('gam_rules_two')).deep.equals(played)
    two.close()

    // A take-back folded under other rules is refused, and the lock stays.
    await newGame('gam_rules_other', DIVISION_X)
    const other = await open('gam_rules_other')
    await accepted(other, firstPitch)
    const held = await lockOf('gam_rules_other')
    posts = []
    posting = IPRIDE_C
    await undo(other)
    expect(
      refusals().map(answer => (answer.details as { reason?: string }).reason)
    ).include('rulesChanged')
    expect(await lockOf('gam_rules_other')).deep.equals(held)
    other.close()
  })

  async function setLeague(
    id: string,
    rules: StoredGameRules | null
  ): Promise<void> {
    await db
      .updateTable('leagues')
      .set({ game_rules: rules == null ? null : JSON.stringify(rules) })
      .where('id', '=', id)
      .execute()
  }
  async function setDivision(
    id: string,
    rules: StoredGameRules | null
  ): Promise<void> {
    await db
      .updateTable('divisions')
      .set({ game_rules: rules == null ? null : JSON.stringify(rules) })
      .where('id', '=', id)
      .execute()
  }
})

/** Both teams' ten players, fielded as `rules` field them. */
function tenASide(rules: GameRulesForGame): GameSetup {
  const roster = (
    ids: number[]
  ): Array<{
    userId: string
    gumboId: number
    shortName: string
    jersey: string
  }> =>
    ids.map((id, i) => ({
      userId: userIdOfGumbo(id),
      gumboId: id,
      shortName: `Player ${i + 1}`,
      jersey: String(id)
    }))
  return newSetup(
    TEAMS,
    {
      away: roster([1, 2, 3, 4, 5, 6, 7, 8, 9, 19]),
      home: roster([10, 11, 12, 13, 14, 15, 16, 17, 18, 20])
    },
    false,
    rules.rules
  )
}

/** One side's lineup as the game holds it, as a lineups save names it. */
function lineupsBody(state: GameState, side: Side): SaveLineupsBody {
  const team = state.liveData.boxscore.teams[side]
  const players = team.players.map(id => {
    const player = state.gameData.players[id]
    return {
      gumboId: player.id,
      fullName: player.fullName,
      jersey: player.jersey
    }
  })
  const index = (id: number): number => team.players.indexOf(id)
  const defense: SaveLineupsBody['defense'] = {}
  for (const position of POSITIONS) {
    const id = team.defense[position]
    if (id != null) defense[position] = index(id)
  }
  return {
    side,
    base: '',
    players,
    battingOrder: team.battingOrder.map(index),
    defense
  }
}
