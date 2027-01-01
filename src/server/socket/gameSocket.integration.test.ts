import { EventEmitter } from 'node:events'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { PassThrough } from 'node:stream'

import { expect } from 'chai'
import express from 'express'
import { Kysely, PostgresDialect } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'
import WebSocket from 'ws'

import { asPostedEdits } from '../../common/api'
import {
  BASEBALL_GAME_RULES,
  type GameRulesForGame
} from '../../common/gameRules/forGame'
import {
  GAME_SOCKET_PROTOCOL,
  type GameSocketReply,
  MINIMUM_SAVE_PROTOCOL,
  type PlayEditsData,
  PROTOCOL_HEADER
} from '../../common/gameSocket'
import type { CurrentPlay, GumboPlay } from '../../common/gumboPlay'
import { makeId } from '../../common/ids'
import type { ScoringAction } from '../../common/scoring/actions'
import { newSetup } from '../../common/scoring/lineup'
import type { ScoringMutation } from '../../common/scoring/scoringMutation'
import { type EventStore, ScoringSession } from '../../common/scoring/session'
import { userIdOfGumbo } from '../../common/userId'
import { migrations } from '../../migrate/migrations'
import { migrateUp } from '../../migrate/runner'
import { testDatabaseUrl } from '../../migrate/testDatabase'
import { mintUserId } from '../../test/historicalUserIds'
import { insertFixtureUsers } from '../../test/insertFixtureUsers'
import { hashToken } from '../auth/tokens'
import type { ChangeFeed, FeedChannel, FeedHandlers } from '../changeFeed/feed'
import { FEED_APPLICATION_NAME, PostgresFeed } from '../changeFeed/postgresFeed'
import { type Database, makeDatabase } from '../db/database'
import { loadGameRules } from '../gameRules/loadGameRules'
import { jsonBody } from '../jsonBody'
import { withActor } from '../middleware/withAuth'
import { errorHandler } from '../middleware/withErrors'
import { eventRoutes } from '../routes/events'
import { readWalkUpSong } from '../routes/walkUpSongs'
import { notifyGameChange } from './gameChanges'
import {
  attachGameSocket,
  type GameSocketHandle,
  MAX_SUBSCRIPTIONS
} from './gameSocket'
import { SCREEN_NOTICE_SPREAD_MS } from './spread'

const adminUrl = testDatabaseUrl
const scratchName = `teamstation_game_socket_${Date.now()}_${process.pid}`
const scratchUrl = adminUrl.replace(/\/[^/]*$/, `/${scratchName}`)

const SCORER = 'tok_socket_scorer_0000000000000000'
const VIEWER = 'tok_socket_viewer_0000000000000000'
const OTHER = 'tok_socket_other_00000000000000000'
const FADING = 'tok_socket_fading_0000000000000000'

const wait = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/** A `ws` client that keeps every frame it is sent. */
interface Listener {
  ws: WebSocket
  frames: GameSocketReply[]
  closed: Promise<number>
  send: (frame: unknown) => void
  /** Resolves with the first frame from `from` on that matches. */
  next: (
    match: (frame: GameSocketReply) => boolean,
    from?: number
  ) => Promise<GameSocketReply>
}

/** U14: the server end, on a real HTTP server and a scratch database. */
describe('the game socket (U14)', function () {
  this.timeout(60000)

  let adminPool: Pool | undefined
  let db: Kysely<Database> | undefined
  let server: ReturnType<express.Express['listen']> | undefined
  let socket: GameSocketHandle | undefined
  let base = ''
  let socketUrl = ''
  let now = 1_000_000
  const signals = new EventEmitter()
  /** Games whose visibility check throws, as a database out of connections. */
  const failing = new Set<string>()
  const logged: string[] = []
  const listeners: Listener[] = []
  let songsTimeOut = false

  const taken = new Set<number>()
  const mint = (): { userId: number; legacyId: string } => {
    const minted = mintUserId(id => taken.has(id))
    taken.add(minted.userId)
    return minted
  }
  const scorer = mint()
  const viewer = mint()
  const other = mint()
  const fading = mint()
  const awayPlayers = Array.from({ length: 10 }, mint)
  const homePlayers = Array.from({ length: 9 }, mint)
  const awayTeam = makeId('team')
  const homeTeam = makeId('team')
  const strangers = makeId('team')
  const TEAMS = {
    away: { id: awayTeam, name: 'Away' },
    home: { id: homeTeam, name: 'Home' }
  }
  const rosterOf = (
    users: Array<{ userId: number }>
  ): Array<{
    userId: string
    gumboId: number
    shortName: string
    jersey: string
  }> =>
    users.map((user, i) => ({
      userId: userIdOfGumbo(user.userId),
      gumboId: user.userId,
      shortName: `P${i + 1}`,
      jersey: String(i + 1)
    }))
  const setup = newSetup(TEAMS, {
    away: rosterOf(awayPlayers),
    home: rosterOf(homePlayers)
  })
  setup.sides.away.battingOrder = setup.sides.away.battingOrder.slice(0, 9)
  const scored = makeId('game')
  const hidden = makeId('game')
  // One more than the cap, so a socket can ask for two past it at once.
  const many = Array.from({ length: MAX_SUBSCRIPTIONS + 1 }, () =>
    makeId('game')
  )

  async function listen(token?: string): Promise<Listener> {
    const ws = new WebSocket(
      socketUrl,
      token == null ? {} : { headers: { authorization: `Bearer ${token}` } }
    )
    const frames: GameSocketReply[] = []
    const waiting: Array<() => void> = []
    ws.on('message', data => {
      frames.push(
        JSON.parse((data as Buffer).toString('utf8')) as GameSocketReply
      )
      for (const wake of waiting.splice(0)) wake()
    })
    const closed = new Promise<number>(resolve => {
      ws.on('close', code => {
        resolve(code)
      })
    })
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => {
        resolve()
      })
      ws.once('error', reject)
    })
    const listener: Listener = {
      ws,
      frames,
      closed,
      send: frame => {
        ws.send(typeof frame === 'string' ? frame : JSON.stringify(frame))
      },
      next: async (match, from = 0) => {
        const deadline = Date.now() + 3000
        for (;;) {
          const found = frames.slice(from).find(match)
          if (found != null) return found
          if (Date.now() > deadline)
            throw new Error(`No such frame in ${JSON.stringify(frames)}`)
          await new Promise<void>(resolve => {
            waiting.push(resolve)
            setTimeout(resolve, 50)
          })
        }
      }
    }
    listeners.push(listener)
    return listener
  }

  /** The upgrade's HTTP status, for one that is refused. */
  async function refusedWith(
    url: string,
    headers: Record<string, string> = {}
  ): Promise<number> {
    return await new Promise((resolve, reject) => {
      const ws = new WebSocket(url, { headers })
      ws.on('unexpected-response', (_req, res) => {
        resolve(res.statusCode ?? 0)
        ws.terminate()
      })
      ws.on('open', () => {
        reject(new Error('The upgrade was accepted'))
      })
      ws.on('error', () => undefined)
    })
  }

  async function subscribed(
    listener: Listener,
    gameId: string,
    id = makeId('game')
  ): Promise<GameSocketReply> {
    const from = listener.frames.length
    listener.send({
      type: 'subscribe',
      gameId,
      id,
      protocol: GAME_SOCKET_PROTOCOL
    })
    return await listener.next(frame => 'id' in frame && frame.id === id, from)
  }

  /**
   * The events route, as the scoring screen's store, posting as the scorer:
   * with `rules`, the rules the game was served with, as the app posts them.
   */
  const storeOf = (gameId: string, rules?: GameRulesForGame): EventStore => ({
    load: async () => {
      const response = await fetch(`${base}/games/${gameId}/events`, {
        headers: {
          [PROTOCOL_HEADER]: String(GAME_SOCKET_PROTOCOL),
          authorization: `Bearer ${SCORER}`
        }
      })
      const read = (await response.json()) as {
        plays: Array<{ gumbo: GumboPlay }>
        currentPlay: CurrentPlay | null
        scoringMutation?: ScoringMutation
      }
      return {
        plays: read.plays.map(row => row.gumbo),
        currentPlay: read.currentPlay,
        scoringMutation: read.scoringMutation
      }
    },
    save: async (_gameId, change) => {
      const response = await fetch(`${base}/games/${gameId}/events`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [PROTOCOL_HEADER]: String(GAME_SOCKET_PROTOCOL),
          authorization: `Bearer ${SCORER}`
        },
        body: JSON.stringify({
          mode: 'live',
          source: { system: 'teamstation' },
          scoringBase: change.scoringBase,
          scoringMutation: change.scoringMutation,
          plays: change.plays,
          remove: change.remove,
          ...(change.currentPlay === undefined
            ? {}
            : { currentPlay: change.currentPlay }),
          ...(rules === undefined ? {} : { rules })
        })
      })
      const answer: unknown = await response.json()
      expect(response.status, JSON.stringify(answer)).equals(200)
      // A live post answers its edits: the session reads their digests.
      return asPostedEdits(answer)
    }
  })
  const store = storeOf(scored)
  let session: ScoringSession | undefined
  async function apply(...actions: ScoringAction[]): Promise<void> {
    for (const action of actions)
      expect(
        session!.apply(action).problems,
        JSON.stringify(action)
      ).deep.equals([])
    await session!.flush()
    expect(session!.problem).equals(null)
  }
  const strike: ScoringAction = { type: 'pitch', call: 'C' }
  const ball: ScoringAction = { type: 'pitch', call: 'B' }

  /** The kinds of change a listener heard for the scored game from `from`. */
  const kindsHeard = (listener: Listener, from: number): string[] =>
    listener.frames
      .slice(from)
      .filter(frame => frame.type === 'change' && frame.gameId === scored)
      .map(frame => (frame.type === 'change' ? frame.kind : ''))

  /** Waits until a post's `playEdits` and `game` have arrived, and a little more. */
  async function settled(listener: Listener, from: number): Promise<string[]> {
    await listener.next(
      frame => frame.type === 'change' && frame.kind === 'game',
      from
    )
    await listener.next(
      frame => frame.type === 'change' && frame.kind === 'playEdits',
      from
    )
    await wait(150)
    return kindsHeard(listener, from).sort()
  }

  /**
   * Waits until nothing is connected to the scratch database. A pool's end()
   * resolves before its clients have hung up, and a drop `with (force)` that
   * terminates one of them raises an error on a pool nobody listens to.
   */
  async function hungUp(admin: Pool): Promise<void> {
    const deadline = Date.now() + 10_000
    for (;;) {
      const { rows } = await admin.query<{ pid: number; query: string }>(
        'select pid, query from pg_stat_activity where datname = $1',
        [scratchName]
      )
      if (rows.length === 0) return
      if (Date.now() > deadline)
        throw new Error(
          `Still connected to ${scratchName}: ${JSON.stringify(rows)}`
        )
      await wait(20)
    }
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
    const at = new Date()
    await insertFixtureUsers(
      db,
      [scorer, viewer, other, fading, ...awayPlayers, ...homePlayers].map(
        user => ({
          id: user.userId,
          legacyId: user.legacyId,
          display_name: `User ${user.userId}`,
          is_admin: user === scorer,
          created_at: at,
          updated_at: at
        })
      )
    )
    await db
      .insertInto('auth_sessions')
      .values(
        (
          [
            [scorer, SCORER],
            [viewer, VIEWER],
            [other, OTHER],
            [fading, FADING]
          ] as const
        ).map(([user, token]) => ({
          id: `ses_${token}`,
          user_id: userIdOfGumbo(user.userId),
          token_hash: hashToken(token),
          created_at: at,
          expires_at: new Date(at.getTime() + 3_600_000)
        }))
      )
      .execute()
    await db
      .insertInto('teams')
      .values([
        { id: homeTeam, name: 'Home', kind: 'full' },
        { id: awayTeam, name: 'Away', kind: 'full' },
        { id: strangers, name: 'Strangers', kind: 'full' }
      ])
      .execute()
    await db
      .insertInto('games')
      .values([
        {
          id: scored,
          home_team_id: homeTeam,
          away_team_id: awayTeam,
          start_at: at
        },
        {
          id: hidden,
          home_team_id: strangers,
          away_team_id: strangers,
          start_at: at
        },
        ...many.map(id => ({
          id,
          home_team_id: homeTeam,
          away_team_id: strangers,
          start_at: at
        }))
      ])
      .execute()
    await db
      .insertInto('memberships')
      .values(
        [viewer, other, fading].map(user => ({
          id: makeId('membership'),
          user_id: userIdOfGumbo(user.userId),
          team_id: homeTeam,
          role: 'member'
        }))
      )
      .execute()

    const app = express()
    app.use(jsonBody)
    app.use(withActor(db))
    app.use('/api/v1', eventRoutes(db))
    app.use(errorHandler)
    server = app.listen(0, '127.0.0.1')
    await new Promise<void>(resolve => server?.once('listening', resolve))
    const port = (server.address() as AddressInfo).port
    base = `http://127.0.0.1:${port}/api/v1`
    socketUrl = `ws://127.0.0.1:${port}/socket`
    socket = attachGameSocket(server, db, scratchUrl, {
      pingMs: 100,
      recheckMs: 60_000,
      clock: () => now,
      stopSignals: signals,
      resyncSpreadMs: 0,
      fanout: {
        coalesceMs: 20,
        log: () => undefined,
        readSong: async (reader, teamId, userId) => {
          if (songsTimeOut)
            throw new Error('timeout exceeded when trying to connect')
          return await readWalkUpSong(reader, teamId, userId)
        }
      },
      log: message => {
        logged.push(message)
      },
      checkGame: async (gameId, check) => {
        if (failing.has(gameId))
          throw new Error('sorry, too many clients already')
        return await check()
      }
    })
    await socket.fanout.listening
    session = await ScoringSession.open(store, scored, {
      gamePk: scored,
      teams: TEAMS,
      setup,
      rules: BASEBALL_GAME_RULES
    })
  })

  after(async function () {
    for (const listener of listeners) listener.ws.terminate()
    // The socket's LISTEN connection, awaited until it has hung up.
    await socket?.close()
    if (server != null) {
      const closing = server
      await new Promise<void>(resolve => {
        closing.close(() => {
          resolve()
        })
        closing.closeAllConnections()
      })
    }
    if (db != null) await db.destroy()
    if (adminPool != null) {
      await hungUp(adminPool)
      await adminPool.query(
        `drop database if exists ${scratchName} with (force)`
      )
      await adminPool.end()
    }
  })

  describe('the upgrade', function () {
    it('is refused with 401 with no token, or a bad one', async function () {
      expect(await refusedWith(socketUrl)).equals(401)
      expect(
        await refusedWith(socketUrl, { authorization: 'Bearer tok_nobody' })
      ).equals(401)
      expect(
        await refusedWith(socketUrl, { cookie: 'ts_session=tok_nobody' })
      ).equals(401)
    })

    it('takes an API key only with game events read', async function () {
      const keyOf = async (
        secret: string,
        permissions: string[]
      ): Promise<void> => {
        await db!
          .insertInto('user_api_keys')
          .values({
            id: makeId('userApiKey'),
            user_id: userIdOfGumbo(viewer.userId),
            name: 'Socket key',
            token_hash: hashToken(secret),
            secret_sealed: 'v1.unused',
            permissions
          })
          .execute()
      }
      await keyOf('tsk_socket_team_reader', ['team:read'])
      await keyOf('tsk_socket_game_reader', ['gameEvents:read'])
      expect(
        await refusedWith(socketUrl, {
          authorization: 'Bearer tsk_socket_team_reader'
        })
      ).equals(403)
      const listener = await listen('tsk_socket_game_reader')
      expect(await subscribed(listener, scored, 'k1')).deep.equals({
        type: 'subscribed',
        gameId: scored,
        id: 'k1'
      })
      listener.ws.close()
      await listener.closed
    })

    it('is refused with 404 anywhere but /socket', async function () {
      expect(
        await refusedWith(socketUrl.replace('/socket', '/api/v1/socket'), {
          authorization: `Bearer ${VIEWER}`
        })
      ).equals(404)
    })

    it('tells an upgrade starved at sign-in to come back, and only that one', async function () {
      const feed: ChangeFeed = {
        subscribe: () => ({
          listening: Promise.resolve(),
          stop: () => undefined
        }),
        publishEphemeral: async () => undefined,
        close: async () => undefined
      }
      /** A socket server signing in on this pool, and how it refuses `VIEWER`. */
      const refusal = async (
        pool: Pool
      ): Promise<{ status?: number; retryAfter?: string | string[] }> => {
        const plain = createServer()
        const starved = new Kysely<Database>({
          dialect: new PostgresDialect({ pool })
        })
        const handle = attachGameSocket(plain, starved, scratchUrl, {
          feed,
          stopSignals: null,
          fanout: { log: () => undefined }
        })
        await new Promise<void>(resolve =>
          plain.listen(0, '127.0.0.1', resolve)
        )
        const { port } = plain.address() as AddressInfo
        try {
          return await new Promise((resolve, reject) => {
            const ws = new WebSocket(`ws://127.0.0.1:${port}/socket`, {
              headers: { authorization: `Bearer ${VIEWER}` }
            })
            ws.on('unexpected-response', (_req, res) => {
              resolve({
                status: res.statusCode,
                retryAfter: res.headers['retry-after']
              })
              ws.terminate()
            })
            ws.on('open', () => {
              reject(new Error('The upgrade was accepted'))
            })
            ws.on('error', () => undefined)
          })
        } finally {
          await handle.close()
          await new Promise(resolve => plain.close(resolve))
        }
      }

      const small = new Pool({
        connectionString: scratchUrl,
        max: 1,
        connectionTimeoutMillis: 50
      })
      const held = await small.connect()
      try {
        expect(await refusal(small)).deep.equals({
          status: 503,
          retryAfter: '1'
        })
      } finally {
        held.release()
        await small.end()
      }

      const absent = new Pool({
        connectionString: scratchUrl.replace(scratchName, `${scratchName}_no`)
      })
      try {
        expect(await refusal(absent)).deep.equals({
          status: 500,
          retryAfter: undefined
        })
      } finally {
        await absent.end()
      }
    })

    it('declines a scoreboard path without writing a response', function () {
      const raw = new PassThrough()
      const req = {
        url: '/api/v1/scoreboard/gam_x/dashboard',
        headers: {}
      } as unknown as IncomingMessage
      expect(socket?.acceptUpgrade(req, raw, Buffer.alloc(0))).equals(false)
      expect(raw.writableEnded).equals(false)
      raw.destroy()
    })

    it('is taken with the session cookie, as a browser sends it', async function () {
      const ws = new WebSocket(socketUrl, {
        headers: { cookie: `ts_session=${VIEWER}` }
      })
      await new Promise<void>((resolve, reject) => {
        ws.once('open', resolve)
        ws.once('error', reject)
      })
      ws.terminate()
    })
  })

  describe('subscribing', function () {
    it('answers subscribed for a game it can see, and notFound for one it cannot', async function () {
      const listener = await listen(VIEWER)
      expect(await subscribed(listener, scored, 'c1')).deep.equals({
        type: 'subscribed',
        gameId: scored,
        id: 'c1'
      })
      expect(await subscribed(listener, hidden, 'c2')).deep.include({
        type: 'error',
        id: 'c2',
        gameId: hidden,
        code: 'notFound'
      })
      expect(await subscribed(listener, 'gam_nosuch', 'c3')).deep.include({
        type: 'error',
        code: 'notFound'
      })
      // Twice is once.
      expect(await subscribed(listener, scored, 'c4')).deep.equals({
        type: 'subscribed',
        gameId: scored,
        id: 'c4'
      })
      expect(socket!.fanout.games()).to.include(scored)
      listener.ws.close()
      expect(await listener.closed).equals(1005)
    })

    it('refuses the twenty-first game with tooMany', async function () {
      const listener = await listen(VIEWER)
      await subscribed(listener, scored)
      for (const gameId of many.slice(0, MAX_SUBSCRIPTIONS - 1))
        expect((await subscribed(listener, gameId)).type).equals('subscribed')
      const refused = await subscribed(listener, many[MAX_SUBSCRIPTIONS - 1])
      expect(refused).deep.include({ type: 'error', code: 'tooMany' })
      // One already held is still answered.
      expect((await subscribed(listener, many[0])).type).equals('subscribed')
      // Many at once cannot pass the limit between them either.
      listener.send({ type: 'unsubscribe', gameId: many[0], id: 'u1' })
      await listener.next(frame => 'id' in frame && frame.id === 'u1')
      const from = listener.frames.length
      listener.send({
        type: 'subscribe',
        gameId: many[0],
        id: 'r1',
        protocol: GAME_SOCKET_PROTOCOL
      })
      listener.send({
        type: 'subscribe',
        gameId: many[MAX_SUBSCRIPTIONS - 1],
        id: 'r2',
        protocol: GAME_SOCKET_PROTOCOL
      })
      const first = await listener.next(
        frame => 'id' in frame && frame.id === 'r1',
        from
      )
      const second = await listener.next(
        frame => 'id' in frame && frame.id === 'r2',
        from
      )
      // The place goes to the one sent first.
      expect(first.type).equals('subscribed')
      expect(second).deep.include({ type: 'error', code: 'tooMany' })
      listener.ws.terminate()
    })

    it('refuses a burst past the cap in the order it was sent', async function () {
      const listener = await listen(VIEWER)
      const games = [scored, ...many]
      expect(games.length).equals(MAX_SUBSCRIPTIONS + 2)
      games.forEach((gameId, i) => {
        listener.send({
          type: 'subscribe',
          gameId,
          id: `s${i}`,
          protocol: GAME_SOCKET_PROTOCOL
        })
      })
      const answers = []
      for (let i = 0; i < games.length; i++)
        answers.push(
          await listener.next(frame => 'id' in frame && frame.id === `s${i}`)
        )
      expect(
        answers.slice(0, MAX_SUBSCRIPTIONS).map(answer => answer.type)
      ).deep.equals(Array(MAX_SUBSCRIPTIONS).fill('subscribed'))
      for (const answer of answers.slice(MAX_SUBSCRIPTIONS))
        expect(answer).deep.include({ type: 'error', code: 'tooMany' })
      listener.ws.terminate()
    })

    it('gives back the place of a game it cannot see', async function () {
      const listener = await listen(VIEWER)
      for (const gameId of many.slice(0, MAX_SUBSCRIPTIONS - 1))
        expect((await subscribed(listener, gameId)).type).equals('subscribed')
      // The last place, held while the hidden game is checked, then freed.
      expect(await subscribed(listener, hidden)).deep.include({
        code: 'notFound'
      })
      expect((await subscribed(listener, scored)).type).equals('subscribed')
      expect(
        await subscribed(listener, many[MAX_SUBSCRIPTIONS - 1])
      ).deep.include({ code: 'tooMany' })
      listener.ws.terminate()
    })

    it('answers a check that throws with internal, frees its place, and goes on', async function () {
      const listener = await listen(VIEWER)
      for (const gameId of many.slice(0, MAX_SUBSCRIPTIONS - 1))
        expect((await subscribed(listener, gameId)).type).equals('subscribed')
      const from = listener.frames.length
      const before = logged.length
      failing.add(scored)
      try {
        // The last place, held while the check fails, and a request behind it.
        listener.send({
          type: 'subscribe',
          gameId: scored,
          id: 'x1',
          protocol: GAME_SOCKET_PROTOCOL
        })
        listener.send({ type: 'unsubscribe', gameId: scored, id: 'x2' })
        await listener.next(frame => 'id' in frame && frame.id === 'x2', from)
      } finally {
        failing.delete(scored)
      }
      expect(listener.frames.slice(from)).deep.equals([
        {
          type: 'error',
          id: 'x1',
          gameId: scored,
          code: 'internal',
          message: 'The server could not subscribe; try again'
        },
        { type: 'unsubscribed', gameId: scored, id: 'x2' }
      ])
      expect(logged.slice(before)).deep.equals([
        `game socket: subscribe ${scored}: Error: sorry, too many clients already`
      ])
      // Its place was given back: the twentieth game is admitted...
      expect(
        (await subscribed(listener, many[MAX_SUBSCRIPTIONS - 1])).type
      ).equals('subscribed')
      expect(await subscribed(listener, scored)).deep.include({
        code: 'tooMany'
      })
      // ...and once there is room, the game that failed subscribes as usual.
      listener.send({
        type: 'unsubscribe',
        gameId: many[MAX_SUBSCRIPTIONS - 1],
        id: 'x3'
      })
      expect((await subscribed(listener, scored)).type).equals('subscribed')
      expect(socket!.fanout.games()).to.include(scored)
      listener.ws.terminate()
    })

    it('answers the same game asked for twice at once alike', async function () {
      const listener = await listen(VIEWER)
      for (const [gameId, prefix] of [
        [scored, 'd'],
        [hidden, 'h']
      ] as const) {
        listener.send({
          type: 'subscribe',
          gameId,
          id: `${prefix}1`,
          protocol: GAME_SOCKET_PROTOCOL
        })
        listener.send({
          type: 'subscribe',
          gameId,
          id: `${prefix}2`,
          protocol: GAME_SOCKET_PROTOCOL
        })
      }
      const answer = async (id: string): Promise<GameSocketReply> =>
        await listener.next(frame => 'id' in frame && frame.id === id)
      expect((await answer('d1')).type).equals('subscribed')
      expect((await answer('d2')).type).equals('subscribed')
      expect(await answer('h1')).deep.include({ code: 'notFound' })
      expect(await answer('h2')).deep.include({ code: 'notFound' })
      listener.ws.terminate()
    })
  })

  describe('unsubscribing', function () {
    it('undoes a subscribe it follows, even one still being checked', async function () {
      const listener = await listen(VIEWER)
      // Never subscribed to by any other test, so no one else watches it.
      const gameId = many[MAX_SUBSCRIPTIONS]
      listener.send({
        type: 'subscribe',
        gameId,
        id: 'a1',
        protocol: GAME_SOCKET_PROTOCOL
      })
      listener.send({ type: 'unsubscribe', gameId, id: 'a2' })
      await listener.next(frame => 'id' in frame && frame.id === 'a2')
      expect(
        listener.frames.map(frame => ('id' in frame ? frame.id : frame.type))
      ).deep.equals(['a1', 'a2'])
      expect(listener.frames.map(frame => frame.type)).deep.equals([
        'subscribed',
        'unsubscribed'
      ])
      expect(socket!.fanout.games()).not.to.include(gameId)
      // And a subscribe after that is the one that stands.
      listener.send({
        type: 'subscribe',
        gameId,
        id: 'a3',
        protocol: GAME_SOCKET_PROTOCOL
      })
      listener.send({ type: 'unsubscribe', gameId, id: 'a4' })
      listener.send({
        type: 'subscribe',
        gameId,
        id: 'a5',
        protocol: GAME_SOCKET_PROTOCOL
      })
      await listener.next(frame => 'id' in frame && frame.id === 'a5')
      expect(listener.frames.slice(2).map(frame => frame.type)).deep.equals([
        'subscribed',
        'unsubscribed',
        'subscribed'
      ])
      expect(socket!.fanout.games()).to.include(gameId)
      listener.send({ type: 'unsubscribe', gameId, id: 'a6' })
      await listener.next(frame => 'id' in frame && frame.id === 'a6')
      expect(socket!.fanout.games()).not.to.include(gameId)
      listener.ws.terminate()
    })

    it('frees the place of a subscribe it undid', async function () {
      const listener = await listen(VIEWER)
      for (const gameId of many.slice(0, MAX_SUBSCRIPTIONS - 1))
        expect((await subscribed(listener, gameId)).type).equals('subscribed')
      listener.send({
        type: 'subscribe',
        gameId: scored,
        id: 'f1',
        protocol: GAME_SOCKET_PROTOCOL
      })
      listener.send({ type: 'unsubscribe', gameId: scored, id: 'f2' })
      await listener.next(frame => 'id' in frame && frame.id === 'f2')
      expect(
        (await subscribed(listener, many[MAX_SUBSCRIPTIONS - 1])).type
      ).equals('subscribed')
      listener.ws.terminate()
    })
    it('frees a place when the unsubscribe arrives, not when its subscribe is done', async function () {
      // QA's case F: 22 subscribe/unsubscribe pairs to different games, sent
      // in one burst, never hold more than one game in the order sent.
      const listener = await listen(VIEWER)
      const games = [scored, ...many, hidden]
      expect(games.length).greaterThan(MAX_SUBSCRIPTIONS + 1)
      games.forEach((gameId, i) => {
        listener.send({
          type: 'subscribe',
          gameId,
          id: `p${i}`,
          protocol: GAME_SOCKET_PROTOCOL
        })
        listener.send({ type: 'unsubscribe', gameId, id: `q${i}` })
      })
      for (let i = 0; i < games.length; i++)
        await listener.next(frame => 'id' in frame && frame.id === `q${i}`)
      const answers = (prefix: string): string[] =>
        games.map(
          (_, i) =>
            listener.frames.find(
              frame => 'id' in frame && frame.id === `${prefix}${i}`
            )!.type
        )
      expect(answers('p')).deep.equals([
        ...Array(games.length - 1).fill('subscribed'),
        'error'
      ])
      expect(answers('q')).deep.equals(Array(games.length).fill('unsubscribed'))
      // Each game's answers still come in the order sent.
      games.forEach((_, i) => {
        const at = (id: string): number =>
          listener.frames.findIndex(frame => 'id' in frame && frame.id === id)
        expect(at(`p${i}`)).lessThan(at(`q${i}`))
      })
      expect(
        listener.frames.some(
          frame => frame.type === 'error' && frame.code === 'tooMany'
        )
      ).equals(false)
      // Nothing is left holding a place: a full burst is admitted after it.
      const from = listener.frames.length
      many.slice(0, MAX_SUBSCRIPTIONS + 1).forEach((gameId, i) => {
        listener.send({
          type: 'subscribe',
          gameId,
          id: `r${i}`,
          protocol: GAME_SOCKET_PROTOCOL
        })
      })
      const burst = []
      for (let i = 0; i <= MAX_SUBSCRIPTIONS; i++)
        burst.push(
          await listener.next(
            frame => 'id' in frame && frame.id === `r${i}`,
            from
          )
        )
      expect(
        burst.slice(0, MAX_SUBSCRIPTIONS).map(frame => frame.type)
      ).deep.equals(Array(MAX_SUBSCRIPTIONS).fill('subscribed'))
      expect(burst[MAX_SUBSCRIPTIONS]).deep.include({
        type: 'error',
        code: 'tooMany'
      })
      listener.ws.terminate()
    })
  })

  describe('the protocol', function () {
    it('answers bad JSON, a frame of the wrong shape and a binary frame with malformed', async function () {
      const listener = await listen(VIEWER)
      listener.send('{ not json')
      expect(await listener.next(frame => frame.type === 'error')).deep.include(
        { code: 'malformed' }
      )
      listener.send({ type: 'subscribe', id: 'x1' })
      expect(
        await listener.next(frame => 'id' in frame && frame.id === 'x1')
      ).deep.include({ type: 'error', code: 'malformed' })
      listener.send('null')
      listener.ws.send(Buffer.from('{"type":"ping","id":"b1"}'), {
        binary: true
      })
      await wait(100)
      expect(
        listener.frames.filter(
          frame => frame.type === 'error' && frame.code === 'malformed'
        )
      ).lengthOf(4)
      listener.ws.terminate()
    })

    it('answers ping with pong, and unsubscribe with unsubscribed', async function () {
      const listener = await listen(VIEWER)
      listener.send({ type: 'ping', id: 'p1' })
      expect(await listener.next(frame => frame.type === 'pong')).deep.equals({
        type: 'pong',
        id: 'p1'
      })
      listener.send({ type: 'unsubscribe', gameId: scored, id: 'u1' })
      expect(
        await listener.next(frame => frame.type === 'unsubscribed')
      ).deep.equals({ type: 'unsubscribed', gameId: scored, id: 'u1' })
      listener.ws.terminate()
    })

    it('closes a frame over 4 KB with 1009', async function () {
      const listener = await listen(VIEWER)
      listener.send({ type: 'ping', id: 'x'.repeat(5000) })
      expect(await listener.closed).equals(1009)
    })
  })

  describe('the protocol version', function () {
    // `forbidden` is among the codes an app older than the protocol reads
    // (`notFound`, `malformed`, `tooMany`, `internal` and `forbidden`), so it
    // hears a refused subscribe and reads the game on its own.
    const UPDATE_REQUIRED = {
      type: 'error',
      code: 'forbidden',
      reason: 'updateRequired',
      message: 'Update TeamStation to keep following games.'
    }

    it('subscribes protocol 3 and 5, refuses none, 1 or 2 with updateRequired, and sends the refused nothing later', async function () {
      // Only a save of plays and a replay need 7: an app of protocol 3
      // still follows.
      expect(GAME_SOCKET_PROTOCOL).equals(9)
      const watcher = await listen(VIEWER)
      watcher.send({ type: 'subscribe', gameId: scored, id: 'w1', protocol: 3 })
      expect(
        await watcher.next(frame => 'id' in frame && frame.id === 'w1')
      ).deep.include({ type: 'subscribed', gameId: scored })
      watcher.ws.terminate()
      const current = await listen(VIEWER)
      const unnamed = await listen(VIEWER)
      const older = await listen(VIEWER)
      const previous = await listen(VIEWER)
      expect((await subscribed(current, scored)).type).equals('subscribed')
      unnamed.send({ type: 'subscribe', gameId: scored, id: 'n1' })
      older.send({ type: 'subscribe', gameId: scored, id: 'o1', protocol: 1 })
      previous.send({
        type: 'subscribe',
        gameId: scored,
        id: 'p1',
        protocol: 2
      })
      expect(
        await unnamed.next(frame => 'id' in frame && frame.id === 'n1')
      ).deep.equals({ ...UPDATE_REQUIRED, id: 'n1' })
      expect(
        await older.next(frame => 'id' in frame && frame.id === 'o1')
      ).deep.equals({ ...UPDATE_REQUIRED, id: 'o1' })
      expect(
        await previous.next(frame => 'id' in frame && frame.id === 'p1')
      ).deep.equals({ ...UPDATE_REQUIRED, id: 'p1' })
      await db!.transaction().execute(async trx => {
        await notifyGameChange(trx, { game: scored, kind: 'game' })
      })
      await current.next(frame => frame.type === 'change')
      await wait(100)
      for (const refused of [unnamed, older, previous])
        expect(
          refused.frames.filter(
            frame => frame.type === 'subscribed' || frame.type === 'change'
          )
        ).deep.equals([])
      for (const listener of [current, unnamed, older, previous])
        listener.ws.terminate()
    })

    it('refuses a screen scope with protocol 2 or none as updateRequired, and holds one with 3, told with no revision', async function () {
      const unnamed = await listen(VIEWER)
      const previous = await listen(VIEWER)
      const current = await listen(VIEWER)
      unnamed.send({ type: 'subscribe', scope: 'home', id: 'h1' })
      previous.send({
        type: 'subscribe',
        scope: 'event',
        gameId: scored,
        id: 'h2',
        protocol: 2
      })
      current.send({
        type: 'subscribe',
        scope: 'home',
        id: 'h3',
        protocol: GAME_SOCKET_PROTOCOL
      })
      expect(
        await unnamed.next(frame => 'id' in frame && frame.id === 'h1')
      ).deep.equals({ ...UPDATE_REQUIRED, id: 'h1' })
      expect(
        await previous.next(frame => 'id' in frame && frame.id === 'h2')
      ).deep.equals({ ...UPDATE_REQUIRED, id: 'h2' })
      expect(
        await current.next(frame => 'id' in frame && frame.id === 'h3')
      ).deep.equals({ type: 'subscribed', scope: 'home', id: 'h3' })
      socket!.screenScopes.notified(JSON.stringify({ gameId: scored }))
      expect(await current.next(frame => frame.type === 'changed')).deep.equals(
        { type: 'changed', scope: 'home', gameId: scored }
      )
      await wait(100)
      for (const refused of [unnamed, previous])
        expect(
          refused.frames.filter(
            frame => frame.type === 'subscribed' || frame.type === 'changed'
          )
        ).deep.equals([])
      for (const listener of [unnamed, previous, current])
        listener.ws.terminate()
    })

    it('tells a post’s notice as the post’s on the changed frame, to an event and to home', async function () {
      const event = await listen(VIEWER)
      const home = await listen(VIEWER)
      event.send({
        type: 'subscribe',
        scope: 'event',
        gameId: scored,
        id: 'e1',
        protocol: GAME_SOCKET_PROTOCOL
      })
      home.send({
        type: 'subscribe',
        scope: 'home',
        id: 'h1',
        protocol: GAME_SOCKET_PROTOCOL
      })
      await event.next(frame => 'id' in frame && frame.id === 'e1')
      await home.next(frame => 'id' in frame && frame.id === 'h1')
      socket!.screenScopes.notified(
        JSON.stringify({ gameId: scored, byPost: true })
      )
      expect(await event.next(frame => frame.type === 'changed')).deep.equals({
        type: 'changed',
        scope: 'event',
        gameId: scored,
        byPost: true
      })
      expect(await home.next(frame => frame.type === 'changed')).deep.equals({
        type: 'changed',
        scope: 'home',
        gameId: scored,
        byPost: true
      })
      for (const listener of [event, home]) listener.ws.terminate()
    })

    it('refuses this protocol where the server asks for the next', async function () {
      const plain = createServer()
      const strict = attachGameSocket(plain, db!, scratchUrl, {
        feed: {
          subscribe: () => ({
            listening: Promise.resolve(),
            stop: () => undefined
          }),
          publishEphemeral: async () => undefined,
          close: async () => undefined
        },
        stopSignals: null,
        minimumProtocol: GAME_SOCKET_PROTOCOL + 1
      })
      await new Promise<void>(resolve => plain.listen(0, '127.0.0.1', resolve))
      const mainUrl = socketUrl
      socketUrl = `ws://127.0.0.1:${(plain.address() as AddressInfo).port}/socket`
      try {
        const listener = await listen(VIEWER)
        listener.send({
          type: 'subscribe',
          gameId: scored,
          id: 'v2',
          protocol: GAME_SOCKET_PROTOCOL
        })
        expect(
          await listener.next(frame => 'id' in frame && frame.id === 'v2')
        ).deep.equals({ ...UPDATE_REQUIRED, id: 'v2' })
        listener.send({
          type: 'subscribe',
          gameId: scored,
          id: 'v3',
          protocol: GAME_SOCKET_PROTOCOL + 1
        })
        expect(
          await listener.next(frame => 'id' in frame && frame.id === 'v3')
        ).deep.include({ type: 'subscribed', gameId: scored })
        listener.ws.terminate()
      } finally {
        socketUrl = mainUrl
        await strict.close()
        await new Promise(resolve => plain.close(resolve))
      }
    })

    describe('a game whose rules do not fold like Baseball', function () {
      const RULES_KEY = 'tsk_socket_rules_scorer'
      // Teams of their own, so the first pitches here set no default lineup
      // the main game's teams would otherwise take at theirs.
      const RULES_TEAMS = {
        away: { id: makeId('team'), name: 'Rules Away' },
        home: { id: makeId('team'), name: 'Rules Home' }
      }
      const rulesSetup = newSetup(RULES_TEAMS, {
        away: rosterOf(awayPlayers),
        home: rosterOf(homePlayers)
      })
      rulesSetup.sides.away.battingOrder =
        rulesSetup.sides.away.battingOrder.slice(0, 9)
      before(async function () {
        await db!
          .insertInto('teams')
          .values([
            { id: RULES_TEAMS.home.id, name: 'Rules Home', kind: 'full' },
            { id: RULES_TEAMS.away.id, name: 'Rules Away', kind: 'full' }
          ])
          .execute()
        await db!
          .insertInto('memberships')
          .values({
            id: makeId('membership'),
            user_id: userIdOfGumbo(viewer.userId),
            team_id: RULES_TEAMS.home.id,
            role: 'member'
          })
          .execute()
        await db!
          .insertInto('user_api_keys')
          .values({
            id: makeId('userApiKey'),
            user_id: userIdOfGumbo(scorer.userId),
            name: 'Rules key',
            token_hash: hashToken(RULES_KEY),
            secret_sealed: 'v1.unused',
            permissions: ['gameEvents:read']
          })
          .execute()
      })

      /** A new game between the two teams, in no league, with these rules as their own. */
      async function gameWith(gameRules: unknown): Promise<string> {
        const id = makeId('game')
        await db!
          .updateTable('teams')
          .set({
            game_rules: gameRules == null ? null : JSON.stringify(gameRules)
          })
          .where('id', 'in', [RULES_TEAMS.home.id, RULES_TEAMS.away.id])
          .execute()
        await db!
          .insertInto('games')
          .values({
            id,
            home_team_id: RULES_TEAMS.home.id,
            away_team_id: RULES_TEAMS.away.id,
            start_at: new Date()
          })
          .execute()
        return id
      }

      /** Subscribes at this protocol. */
      async function subscribedAt(
        listener: Listener,
        gameId: string,
        protocol: number
      ): Promise<void> {
        const id = makeId('game')
        const from = listener.frames.length
        listener.send({ type: 'subscribe', gameId, id, protocol })
        expect(
          await listener.next(frame => 'id' in frame && frame.id === id, from)
        ).deep.include({ type: 'subscribed', gameId })
      }

      /** The kinds of change a listener heard for a game from `from`. */
      const kindsOf = (
        listener: Listener,
        gameId: string,
        from: number
      ): string[] =>
        listener.frames
          .slice(from)
          .filter(frame => frame.type === 'change' && frame.gameId === gameId)
          .map(frame => (frame.type === 'change' ? frame.kind : ''))

      /** The last `playEdits` data a listener heard for a game from `from`. */
      const editsOf = (
        listener: Listener,
        gameId: string,
        from: number
      ): PlayEditsData => {
        const frame = listener.frames
          .slice(from)
          .findLast(
            frame =>
              frame.type === 'change' &&
              frame.gameId === gameId &&
              frame.kind === 'playEdits'
          )
        if (frame?.type !== 'change' || frame.kind !== 'playEdits')
          throw new Error(`No play edits in ${JSON.stringify(listener.frames)}`)
        return frame.data
      }

      /**
       * Scores the first pitch, which has every viewer read the game again as
       * its lineups appear, then a second, whose frames are compared. Answers
       * where each listener's frames for the second pitch begin.
       */
      async function twoPitches(
        gameId: string,
        listeners: Listener[]
      ): Promise<number[]> {
        // As the app scores it: folded with the rules the game serves, which
        // each save carries.
        const rules = await loadGameRules(db!, gameId)
        const scoring = await ScoringSession.open(
          storeOf(gameId, rules),
          gameId,
          { gamePk: gameId, teams: RULES_TEAMS, setup: rulesSetup, rules }
        )
        const pitch = async (action: ScoringAction): Promise<number[]> => {
          const from = listeners.map(listener => listener.frames.length)
          expect(scoring.apply(action).problems).deep.equals([])
          await scoring.flush()
          expect(scoring.problem).equals(null)
          for (const [i, listener] of listeners.entries()) {
            for (const kind of ['game', 'playEdits'])
              await listener.next(
                frame =>
                  frame.type === 'change' &&
                  frame.gameId === gameId &&
                  frame.kind === kind,
                from[i]
              )
          }
          await wait(150)
          return from
        }
        await pitch(ball)
        return await pitch(strike)
      }

      it('sends a person’s app below 9 only the re-read frame of its play edits, in order, and 9 and a key the edits', async function () {
        const ruled = await gameWith({ set: 'ipride', homeRunLimit: 1 })
        const current = await listen(VIEWER)
        const older = await listen(VIEWER)
        const key = await listen(RULES_KEY)
        await subscribedAt(current, ruled, GAME_SOCKET_PROTOCOL)
        await subscribedAt(older, ruled, 8)
        await subscribedAt(key, ruled, 8)
        const [atCurrent, atOlder, atKey] = await twoPitches(ruled, [
          current,
          older,
          key
        ])
        const edits = editsOf(current, ruled, atCurrent)
        expect(edits.edits).deep.equals([])
        expect(edits.currentPlay).to.have.nested.property('about.atBatIndex', 0)
        expect(editsOf(older, ruled, atOlder)).deep.equals({
          generation: edits.generation,
          digest: edits.digest,
          namesDigest: edits.namesDigest,
          fromDigest: null,
          edits: null
        })
        expect(editsOf(key, ruled, atKey).edits).deep.equals([])
        // The re-read frame waited on the game's rules, and the frames after
        // it waited on it: the older app hears them in the order made.
        const heard = kindsOf(current, ruled, atCurrent)
        expect(heard).includes('playEdits').and.includes('game')
        expect(kindsOf(older, ruled, atOlder)).deep.equals(heard)
        const from = older.frames.length
        await db!.transaction().execute(async trx => {
          await notifyGameChange(trx, { game: ruled, kind: 'game' })
        })
        await older.next(
          frame =>
            frame.type === 'change' &&
            frame.gameId === ruled &&
            frame.kind === 'game',
          from
        )
        expect(kindsOf(older, ruled, atOlder)).deep.equals([...heard, 'game'])
        for (const listener of [current, older, key]) listener.ws.terminate()
      })

      it('sends a person’s app below 9 the edits on a Baseball game', async function () {
        const plain = await gameWith(null)
        const current = await listen(VIEWER)
        const older = await listen(VIEWER)
        await subscribedAt(current, plain, GAME_SOCKET_PROTOCOL)
        await subscribedAt(older, plain, 8)
        const [atCurrent, atOlder] = await twoPitches(plain, [current, older])
        const edits = editsOf(current, plain, atCurrent)
        expect(edits.edits).deep.equals([])
        expect(editsOf(older, plain, atOlder)).deep.equals(edits)
        for (const listener of [current, older]) listener.ws.terminate()
      })
    })
  })

  describe('delivery', function () {
    it('encodes a change once for all who hear it', async function () {
      const listeners = [await listen(VIEWER), await listen(OTHER)]
      for (const listener of listeners) await subscribed(listener, scored)
      const marks = listeners.map(listener => listener.frames.length)
      const stringify = JSON.stringify
      let changes = 0
      JSON.stringify = ((value: unknown, ...rest: []) => {
        if ((value as { type?: string } | null)?.type === 'change') changes += 1
        return stringify(value, ...rest)
      }) as typeof JSON.stringify
      try {
        await db!.transaction().execute(async trx => {
          await notifyGameChange(trx, { game: scored, kind: 'game' })
        })
        const heard = await Promise.all(
          listeners.map(
            async (listener, index) =>
              await listener.next(
                frame => frame.type === 'change' && frame.kind === 'game',
                marks[index]
              )
          )
        )
        expect(heard[0]).deep.equals(heard[1])
      } finally {
        JSON.stringify = stringify
      }
      expect(changes).equals(1)
      for (const listener of listeners) listener.ws.terminate()
    })

    it('delivers play edits and game for a post, and lineups only when they change', async function () {
      const listener = await listen(VIEWER)
      // Watchers below protocol 7 still subscribe, and reread every play
      // edit through the HTTP resource: their frames carry no edits.
      const legacy = await Promise.all([listen(VIEWER), listen(VIEWER)])
      for (let i = 0; i < legacy.length; i++) {
        legacy[i].send({
          type: 'subscribe',
          gameId: scored,
          id: 'old',
          protocol: [3, MINIMUM_SAVE_PROTOCOL - 1][i]
        })
        await legacy[i].next(frame => frame.type === 'subscribed')
      }
      // An API key is exempt, as it is from the HTTP replay gates: its frames
      // carry the edits whatever protocol it names.
      await db!
        .insertInto('user_api_keys')
        .values({
          id: makeId('userApiKey'),
          user_id: userIdOfGumbo(viewer.userId),
          name: 'Older socket key',
          token_hash: hashToken('tsk_socket_older_reader'),
          secret_sealed: 'v1.unused',
          permissions: ['gameEvents:read']
        })
        .execute()
      const keyed = await listen('tsk_socket_older_reader')
      keyed.send({ type: 'subscribe', gameId: scored, id: 'k3', protocol: 3 })
      await keyed.next(frame => frame.type === 'subscribed')
      const quiet = await listen(OTHER)
      await subscribed(listener, scored)
      await subscribed(quiet, scored)
      quiet.send({ type: 'unsubscribe', gameId: scored, id: 'q1' })
      await quiet.next(frame => frame.type === 'unsubscribed')

      // The first pitch begins the game, and the lineups appear with it; it
      // keeps both sides' starting lineups as their defaults.
      let from = listener.frames.length
      await apply(ball)
      expect(await settled(listener, from)).deep.equals([
        'defaultLineup',
        'defaultLineup',
        'game',
        'lineups',
        'playEdits'
      ])
      // It brings the lineups' players into a game that named nobody, with no
      // pregame lineups and no event_players, which can change how the book
      // tells them apart: viewers read again.
      const playsFrame = (): PlayEditsData | undefined => {
        const plays = listener.frames
          .slice(from)
          .find(frame => frame.type === 'change' && frame.kind === 'playEdits')
        return plays?.type === 'change' && plays.kind === 'playEdits'
          ? plays.data
          : undefined
      }
      expect(playsFrame()).deep.include({ edits: null })

      // Another pitch leaves the lineups alone, and names nobody new.
      from = listener.frames.length
      const keyedFrom = keyed.frames.length
      await apply(strike)
      expect(await settled(listener, from)).deep.equals(['game', 'playEdits'])
      const keyedFrame = await keyed.next(
        frame => frame.type === 'change' && frame.kind === 'playEdits',
        keyedFrom
      )
      if (keyedFrame.type !== 'change' || keyedFrame.kind !== 'playEdits')
        throw new Error('Expected play edits')
      expect(keyedFrame.data.edits).to.be.an('array')
      keyed.ws.terminate()
      for (const old of legacy) {
        const frame = old.frames.findLast(
          frame => frame.type === 'change' && frame.kind === 'playEdits'
        )
        if (frame?.type !== 'change' || frame.kind !== 'playEdits')
          throw new Error('Expected play edits')
        expect(frame.data.edits).equals(null)
        expect(frame.data.fromDigest).equals(null)
        expect(frame.data.currentPlay).equals(undefined)
      }
      const edits = playsFrame()
      expect(edits).to.have.keys(
        'generation',
        'fromDigest',
        'digest',
        'namesDigest',
        'edits',
        'currentPlay'
      )
      // No play is stored yet: only the at-bat, with the digest a read of
      // the game gives now.
      expect(edits?.edits).deep.equals([])
      expect(edits?.currentPlay).to.have.nested.property('about.atBatIndex', 0)
      const read = (await (
        await fetch(`${base}/games/${scored}/events`, {
          headers: {
            authorization: `Bearer ${SCORER}`,
            [PROTOCOL_HEADER]: String(GAME_SOCKET_PROTOCOL)
          }
        })
      ).json()) as {
        playsDigest: string
        namesDigest: string
        currentPlay: unknown
      }
      expect(edits?.digest).equals(read.playsDigest)
      // Named from the book a read of the game is named from.
      expect(edits?.namesDigest).to.be.a('string').and.equal(read.namesDigest)
      expect(edits?.fromDigest)
        .to.be.a('string')
        .and.not.equal(read.playsDigest)

      // Strike him out, then pinch-hit for the batter due.
      await apply(strike, strike, { type: 'gameFlow', kind: 'closePlay' })
      await wait(150)
      from = listener.frames.length
      await apply({
        type: 'lineup',
        kind: 'substitute',
        side: 'away',
        player: awayPlayers[9].userId,
        replaces: awayPlayers[1].userId
      })
      expect(await settled(listener, from)).deep.equals([
        'game',
        'lineups',
        'playEdits'
      ])
      const lineups = listener.frames
        .slice(from)
        .find(frame => frame.type === 'change' && frame.kind === 'lineups')
      const away =
        lineups?.type === 'change' && lineups.kind === 'lineups'
          ? lineups.data.away
          : undefined
      expect(away?.teamId).equals(awayTeam)
      expect(JSON.stringify(away?.current)).to.include(
        String(awayPlayers[9].userId)
      )
      // He is on the roster the game's lineups were set from, though in no
      // play yet: the book holds him already, and viewers are sent edits.
      expect(playsFrame()?.edits).to.be.an('array')

      // Undone, it is announced once more.
      from = listener.frames.length
      session!.undo()
      await session!.flush()
      expect(await settled(listener, from)).deep.equals([
        'game',
        'lineups',
        'playEdits'
      ])

      // And a pitch after it is not.
      from = listener.frames.length
      await apply(ball)
      expect(await settled(listener, from)).deep.equals(['game', 'playEdits'])

      // An override's frame, like every other, sends old readers to HTTP.
      from = listener.frames.length
      const oldFrom = legacy.map(old => old.frames.length)
      await apply({ type: 'gameFlow', kind: 'override', outs: 1 })
      await settled(listener, from)
      expect(playsFrame()?.currentPlay).not.equals(undefined)
      for (let i = 0; i < legacy.length; i++) {
        const frame = legacy[i].frames
          .slice(oldFrom[i])
          .find(frame => frame.type === 'change' && frame.kind === 'playEdits')
        if (frame?.type !== 'change' || frame.kind !== 'playEdits')
          throw new Error('Expected play edits')
        expect(frame.data.edits).equals(null)
        expect(frame.data.currentPlay).equals(undefined)
        legacy[i].ws.terminate()
      }

      expect(kindsHeard(quiet, 0)).deep.equals([])
      listener.ws.terminate()
      quiet.ws.terminate()
    })

    it('stops private delivery immediately after permission loss, even with a cached subscription scope', async function () {
      const listener = await listen(FADING)
      await subscribed(listener, scored)
      const control = await listen(SCORER)
      await subscribed(control, scored)
      await db!
        .deleteFrom('memberships')
        .where('user_id', '=', userIdOfGumbo(fading.userId))
        .execute()
      // The earlier subscription cache cannot authorize a later private frame.
      let from = listener.frames.length
      let controlFrom = control.frames.length
      await apply(ball)
      await settled(control, controlFrom)
      expect(kindsHeard(listener, from)).deep.equals([])
      now += 60_000
      from = listener.frames.length
      controlFrom = control.frames.length
      await apply(strike)
      await settled(control, controlFrom)
      expect(kindsHeard(listener, from)).deep.equals([])
      listener.ws.terminate()
      control.ws.terminate()
    })
  })

  describe('keeping alive', function () {
    it('closes a socket that misses two pings, and keeps one that answers', async function () {
      const answers = await listen(VIEWER)
      const silent = new WebSocket(socketUrl, {
        headers: { authorization: `Bearer ${VIEWER}` },
        autoPong: false
      })
      const closed = new Promise<number>(resolve => {
        silent.on('close', resolve)
      })
      await new Promise(resolve => silent.once('open', resolve))
      const started = Date.now()
      expect(await closed).equals(1006)
      expect(Date.now() - started).within(150, 1000)
      expect(answers.ws.readyState).equals(WebSocket.OPEN)
      answers.ws.terminate()
    })
  })

  describe('losing the listener', function () {
    const feedConnections = async (): Promise<number> =>
      (
        await adminPool!.query(
          `select pid from pg_stat_activity
           where datname = $1 and application_name = $2`,
          [scratchName, FEED_APPLICATION_NAME]
        )
      ).rows.length

    it('closes each socket watching a game with 1012 once the feed returns, so its client reconnects and resyncs', async function () {
      const listener = await listen(VIEWER)
      const watchingNothing = await listen(VIEWER)
      await subscribed(listener, scored)
      // Every channel the worker hears shares the one connection.
      expect(await feedConnections()).equals(1)
      const cutAt = Date.now()
      await adminPool!.query(
        `select pg_terminate_backend(pid) from pg_stat_activity
         where datname = $1 and application_name = $2`,
        [scratchName, FEED_APPLICATION_NAME]
      )
      await wait(200)
      expect(listener.ws.readyState).equals(WebSocket.OPEN)
      expect(await listener.closed).equals(1012)
      expect(Date.now() - cutAt).greaterThan(700)
      expect(await feedConnections()).equals(1)
      expect(watchingNothing.ws.readyState).equals(WebSocket.OPEN)
      watchingNothing.ws.terminate()
      // It listens again, and a new socket hears the next change.
      await wait(200)
      const again = await listen(VIEWER)
      await subscribed(again, scored)
      const from = again.frames.length
      await apply(ball)
      await settled(again, from)
      again.ws.terminate()
    })
  })

  describe('a delivery with no connection to be had in time', function () {
    it('closes the game’s sockets with 1012 so their clients reconnect and resync', async function () {
      const listener = await listen(VIEWER)
      await subscribed(listener, scored)
      songsTimeOut = true
      try {
        await notifyGameChange(db!, {
          team: homeTeam,
          kind: 'walkUpSong',
          userId: userIdOfGumbo(mint().userId)
        })
        expect(await listener.closed).equals(1012)
      } finally {
        songsTimeOut = false
      }
    })
  })

  describe('a resync spread over a window', function () {
    const SPREAD_MS = 400
    let feedHandlers: Partial<Record<FeedChannel, FeedHandlers>> = {}
    let spreading: GameSocketHandle | undefined
    let plain: Server | undefined
    let mainUrl = ''

    /** Its feed is in the test's hands, so a gap is one call away. */
    before(async function () {
      const feed: ChangeFeed = {
        subscribe: (channel, handlers) => {
          feedHandlers[channel] = handlers
          return { listening: Promise.resolve(), stop: () => undefined }
        },
        publishEphemeral: async () => undefined,
        close: async () => undefined
      }
      plain = createServer()
      spreading = attachGameSocket(plain, db!, scratchUrl, {
        feed,
        stopSignals: null,
        resyncSpreadMs: SPREAD_MS,
        fanout: {
          coalesceMs: 5,
          log: () => undefined,
          readSong: async () => {
            throw new Error('timeout exceeded when trying to connect')
          }
        }
      })
      const listening = plain
      await new Promise<void>(resolve =>
        listening.listen(0, '127.0.0.1', resolve)
      )
      mainUrl = socketUrl
      socketUrl = `ws://127.0.0.1:${(plain.address() as AddressInfo).port}/socket`
    })

    after(async function () {
      socketUrl = mainUrl
      await spreading?.close()
      await new Promise(resolve => plain?.close(resolve))
      feedHandlers = {}
    })

    const gap = (channel: FeedChannel): void => {
      feedHandlers[channel]?.onListening?.(false)
    }

    it('closes a watcher later, within the window, and leaves alone one that left, stopped watching or came after', async function () {
      const watcher = await listen(VIEWER)
      const leaver = await listen(VIEWER)
      const stopper = await listen(VIEWER)
      const idle = await listen(VIEWER)
      for (const listener of [watcher, leaver, stopper])
        await subscribed(listener, scored)
      const startedAt = Date.now()
      // Leave time to unsubscribe before the scheduled close; an arbitrarily
      // early random timer can close the stopper before its request is handled.
      const random = Math.random
      Math.random = () => 0.9
      try {
        gap('game_changes')
        // Twice is one close for each.
        gap('game_changes')
      } finally {
        Math.random = random
      }
      expect(watcher.ws.readyState).equals(WebSocket.OPEN)
      leaver.ws.terminate()
      const asked = makeId('event')
      stopper.send({ type: 'unsubscribe', gameId: scored, id: asked })
      await stopper.next(frame => 'id' in frame && frame.id === asked)
      const later = await listen(VIEWER)
      await subscribed(later, scored)
      expect(await watcher.closed).equals(1012)
      expect(Date.now() - startedAt).below(SPREAD_MS + 150)
      await wait(SPREAD_MS + 50)
      for (const listener of [stopper, idle, later])
        expect(listener.ws.readyState).equals(WebSocket.OPEN)
      for (const listener of [stopper, idle, later]) listener.ws.terminate()
    })

    it('sends each screen one resync, later, within the window', async function () {
      const screen = await listen(VIEWER)
      const leaver = await listen(VIEWER)
      const noScreen = await listen(VIEWER)
      for (const listener of [screen, leaver]) {
        const id = makeId('event')
        listener.send({
          type: 'subscribe',
          scope: 'home',
          id,
          protocol: GAME_SOCKET_PROTOCOL
        })
        await listener.next(frame => 'id' in frame && frame.id === id)
      }
      const from = screen.frames.length
      const isResync = (frame: GameSocketReply): boolean =>
        frame.type === 'resync'
      gap('screen_scopes')
      gap('screen_scopes')
      expect(screen.frames.slice(from).some(isResync)).equals(false)
      leaver.ws.terminate()
      await wait(SPREAD_MS + 100)
      expect(screen.frames.slice(from).filter(isResync)).to.have.length(1)
      expect(noScreen.frames.some(isResync)).equals(false)
      expect(screen.ws.readyState).equals(WebSocket.OPEN)
      screen.ws.terminate()
      noScreen.ws.terminate()
    })

    it('spreads the close a delivery with no connection owes, once for many', async function () {
      const watcher = await listen(VIEWER)
      await subscribed(watcher, scored)
      const payload = JSON.stringify({
        team: homeTeam,
        kind: 'walkUpSong',
        userId: userIdOfGumbo(mint().userId)
      })
      const startedAt = Date.now()
      feedHandlers.game_changes?.onPayload(payload)
      await wait(20)
      feedHandlers.game_changes?.onPayload(payload)
      expect(await watcher.closed).equals(1012)
      expect(Date.now() - startedAt).below(SPREAD_MS + 150)
    })

    describe('a screen notice with no connection in time', function () {
      let screenHandlers: FeedHandlers | undefined
      let pool: Pool
      let starving: Kysely<Database>
      let handle: GameSocketHandle
      let other: Server
      let parentUrl = ''
      const lines: string[] = []

      before(async function () {
        // One connection, which requests use until a test takes it for itself.
        pool = new Pool({
          connectionString: scratchUrl,
          max: 1,
          connectionTimeoutMillis: 50
        })
        starving = new Kysely<Database>({
          dialect: new PostgresDialect({ pool })
        })
        other = createServer()
        handle = attachGameSocket(other, starving, scratchUrl, {
          feed: {
            subscribe: (channel, handlers) => {
              if (channel === 'screen_scopes') screenHandlers = handlers
              return { listening: Promise.resolve(), stop: () => undefined }
            },
            publishEphemeral: async () => undefined,
            close: async () => undefined
          },
          stopSignals: null,
          resyncSpreadMs: SPREAD_MS,
          recheckMs: 0,
          screenScopes: {
            coalesceMs: 5,
            log: line => {
              lines.push(line)
            }
          },
          log: line => {
            lines.push(line)
          }
        })
        await new Promise<void>(resolve => {
          other.listen(0, '127.0.0.1', resolve)
        })
        parentUrl = socketUrl
        socketUrl = `ws://127.0.0.1:${(other.address() as AddressInfo).port}/socket`
      })

      after(async function () {
        socketUrl = parentUrl
        await handle.close()
        await new Promise(resolve => other.close(resolve))
        await starving.destroy()
      })

      const onScreen = async (
        frame: Record<string, unknown>
      ): Promise<Listener> => {
        const listener = await listen(VIEWER)
        const id = makeId('event')
        listener.send({
          type: 'subscribe',
          id,
          protocol: GAME_SOCKET_PROTOCOL,
          ...frame
        })
        await listener.next(reply => 'id' in reply && reply.id === id)
        return listener
      }
      const isResync = (frame: GameSocketReply): boolean =>
        frame.type === 'resync'

      /** Sends a notice with the pool's one connection taken. */
      const starved = async (
        notice: Record<string, unknown>,
        during: () => Promise<void>
      ): Promise<void> => {
        const taken = await pool.connect()
        try {
          lines.length = 0
          screenHandlers?.onPayload(JSON.stringify(notice))
          await during()
        } finally {
          taken.release()
        }
      }

      it('sends every screen one resync when the game cannot be read', async function () {
        const screens = [
          await onScreen({ scope: 'home' }),
          await onScreen({ scope: 'schedule' })
        ]
        const noScreen = await listen(VIEWER)
        const marks = screens.map(screen => screen.frames.length)
        const startedAt = Date.now()
        await starved({ gameId: scored }, async () => {
          for (const [index, screen] of screens.entries())
            await screen.next(isResync, marks[index])
          expect(Date.now() - startedAt).below(SPREAD_MS + 500)
          await wait(SPREAD_MS + 50)
        })
        for (const [index, screen] of screens.entries()) {
          const heard = screen.frames.slice(marks[index])
          expect(heard.filter(isResync)).to.have.length(1)
          expect(heard.some(frame => frame.type === 'changed')).equals(false)
          expect(screen.ws.readyState).equals(WebSocket.OPEN)
          screen.ws.terminate()
        }
        expect(noScreen.frames.some(isResync)).equals(false)
        expect(
          lines.some(line => line.includes('no database connection in time'))
        ).equals(true)
        noScreen.ws.terminate()
      })

      it('sends a resync only to the screens whose scopes could not be read', async function () {
        const concerned = await onScreen({ scope: 'home' })
        const elsewhere = await onScreen({ scope: 'event', gameId: scored })
        const marks = [concerned.frames.length, elsewhere.frames.length]
        await starved({ teamId: homeTeam }, async () => {
          await concerned.next(isResync, marks[0])
          await wait(SPREAD_MS + 50)
        })
        expect(
          concerned.frames.slice(marks[0]).filter(isResync)
        ).to.have.length(1)
        expect(elsewhere.frames.slice(marks[1]).some(isResync)).equals(false)
        expect(lines.some(line => line.includes('1 screen(s)'))).equals(true)
        concerned.ws.terminate()
        elsewhere.ws.terminate()
      })
    })

    it('lets go of what is still to come when it closes', async function () {
      const other = createServer()
      const handle = attachGameSocket(other, db!, scratchUrl, {
        feed: {
          subscribe: (channel, handlers) => {
            feedHandlers[channel] = handlers
            return { listening: Promise.resolve(), stop: () => undefined }
          },
          publishEphemeral: async () => undefined,
          close: async () => undefined
        },
        stopSignals: null,
        resyncSpreadMs: 60_000
      })
      await new Promise<void>(resolve => other.listen(0, '127.0.0.1', resolve))
      const url = socketUrl
      socketUrl = `ws://127.0.0.1:${(other.address() as AddressInfo).port}/socket`
      const watcher = await listen(VIEWER)
      socketUrl = url
      await subscribed(watcher, scored)
      gap('game_changes')
      await handle.close()
      expect(await watcher.closed).equals(1001)
      await new Promise(resolve => other.close(resolve))
    })
  })

  describe('a screen notice spread over a second (M8b)', function () {
    const SCREENS = 200
    let screenHandlers: FeedHandlers | undefined
    let handle: GameSocketHandle
    let other: Server
    let parentUrl = ''

    /** Its feed is in the test's hands; its notice spread is the default. */
    before(async function () {
      other = createServer()
      handle = attachGameSocket(other, db!, scratchUrl, {
        feed: {
          subscribe: (channel, handlers) => {
            if (channel === 'screen_scopes') screenHandlers = handlers
            return { listening: Promise.resolve(), stop: () => undefined }
          },
          publishEphemeral: async () => undefined,
          close: async () => undefined
        },
        stopSignals: null,
        screenScopes: { coalesceMs: 5, log: () => undefined }
      })
      await new Promise<void>(resolve => other.listen(0, '127.0.0.1', resolve))
      parentUrl = socketUrl
      socketUrl = `ws://127.0.0.1:${(other.address() as AddressInfo).port}/socket`
    })

    after(async function () {
      socketUrl = parentUrl
      await handle.close()
      other.closeAllConnections()
      await new Promise(resolve => other.close(resolve))
    })

    interface Screen {
      listener: Listener
      /** When each `changed` frame arrived. */
      changedAt: number[]
    }

    /** One of the viewer's sockets, holding home. */
    const onHomeOnce = async (): Promise<Screen> => {
      const listener = await listen(VIEWER)
      const changedAt: number[] = []
      listener.ws.on('message', data => {
        const frame = JSON.parse((data as Buffer).toString('utf8')) as {
          type: string
        }
        if (frame.type === 'changed') changedAt.push(Date.now())
      })
      await ask(listener, { type: 'subscribe', scope: 'home' })
      return { listener, changedAt }
    }

    /** `count` of them, opened twenty at a time, as the backlog takes. */
    const onHome = async (count: number): Promise<Screen[]> => {
      const screens: Screen[] = []
      while (screens.length < count)
        screens.push(
          ...(await Promise.all(
            Array.from(
              { length: Math.min(20, count - screens.length) },
              onHomeOnce
            )
          ))
        )
      return screens
    }

    /** Sends a request and waits for the answer to its id. */
    const ask = async (
      listener: Listener,
      frame: Record<string, unknown>
    ): Promise<number> => {
      const id = makeId('event')
      listener.send({ ...frame, id, protocol: GAME_SOCKET_PROTOCOL })
      await listener.next(reply => 'id' in reply && reply.id === id)
      return listener.frames.findIndex(
        reply => 'id' in reply && reply.id === id
      )
    }

    /** The viewer's own change, which every home of theirs is told. */
    const notice = (): number => {
      const at = Date.now()
      screenHandlers?.onPayload(
        JSON.stringify({ userId: userIdOfGumbo(viewer.userId) })
      )
      return at
    }

    const close = (screens: Screen[]): void => {
      for (const { listener } of screens) listener.ws.terminate()
    }

    it('tells 200 screens on one scope at their own moments within a second, none before the notice', async function () {
      const screens = await onHome(SCREENS)
      await wait(50)
      expect(screens.filter(screen => screen.changedAt.length > 0)).deep.equals(
        []
      )
      const noticeAt = notice()
      await wait(SCREEN_NOTICE_SPREAD_MS + 300)
      expect(screens.map(screen => screen.changedAt.length)).deep.equals(
        screens.map(() => 1)
      )
      const offsets = screens.map(screen => screen.changedAt[0] - noticeAt)
      expect(Math.min(...offsets)).at.least(0)
      expect(Math.max(...offsets)).below(SCREEN_NOTICE_SPREAD_MS + 100)
      // Spread over the window, not at once: told together, the 200 would
      // all land in one tenth of it, where a spread puts about 20.
      expect(Math.max(...offsets) - Math.min(...offsets)).above(
        SCREEN_NOTICE_SPREAD_MS / 2
      )
      const tenths = new Map<number, number>()
      for (const offset of offsets) {
        const tenth = Math.floor(offset / (SCREEN_NOTICE_SPREAD_MS / 10))
        tenths.set(tenth, (tenths.get(tenth) ?? 0) + 1)
      }
      expect(Math.max(...tenths.values())).below(SCREENS / 4)
      close(screens)
    })

    it('sends no frame to a screen that left or moved on before its turn', async function () {
      const screens = await onHome(SCREENS)
      const [stayers, leavers, movers] = [
        screens.slice(0, 50),
        screens.slice(50, 125),
        screens.slice(125)
      ]
      notice()
      // The first frame heard: every turn is set by now, most still to come.
      while (stayers.every(screen => screen.changedAt.length === 0))
        await wait(1)
      // Each answer marks when the server let home go: a frame for home after
      // it was sent on the old screen's turn, which is what may not happen.
      const gone = await Promise.all([
        ...leavers.map(
          async ({ listener }) =>
            await ask(listener, { type: 'unsubscribe', scope: 'home' })
        ),
        ...movers.map(
          async ({ listener }) =>
            await ask(listener, { type: 'subscribe', scope: 'schedule' })
        )
      ])
      await wait(SCREEN_NOTICE_SPREAD_MS + 300)
      expect(stayers.map(screen => screen.changedAt.length)).deep.equals(
        stayers.map(() => 1)
      )
      // A mover's new schedule may be told the notice; its home may not.
      const homeChanges = (frames: GameSocketReply[]): GameSocketReply[] =>
        frames.filter(
          frame => frame.type === 'changed' && frame.scope === 'home'
        )
      const left = [...leavers, ...movers]
      const late = left.filter(
        ({ listener }, i) =>
          homeChanges(listener.frames.slice(gone[i] + 1)).length > 0
      )
      expect(late).deep.equals([])
      // Most left inside the window, so their turn came after and was skipped.
      expect(
        left.filter(({ listener }) => homeChanges(listener.frames).length === 0)
          .length
      ).above(left.length / 2)
      close(screens)
    })

    it('logs a notice frame that throws as a screen notice, and still tells the other screens', async function () {
      const screens = await onHome(2)
      // eslint-disable-next-line @typescript-eslint/unbound-method
      const send = WebSocket.prototype.send
      const failing = console.error
      const errors: unknown[] = []
      let thrown = false
      // The server's first `changed` frame fails as it goes out.
      WebSocket.prototype.send = function (
        this: WebSocket,
        ...args: unknown[]
      ): void {
        const [data] = args
        if (
          !thrown &&
          Buffer.isBuffer(data) &&
          data.toString('utf8').includes('"type":"changed"')
        ) {
          thrown = true
          throw new Error('send failed')
        }
        Reflect.apply(send, this, args)
      } as typeof send
      console.error = (line: unknown) => errors.push(line)
      try {
        notice()
        await wait(SCREEN_NOTICE_SPREAD_MS + 300)
      } finally {
        WebSocket.prototype.send = send
        console.error = failing
      }
      expect(errors).deep.equals(['screen notice: Error: send failed'])
      expect(
        screens.map(screen => screen.changedAt.length).sort((a, b) => a - b)
      ).deep.equals([0, 1])
      close(screens)
    })
  })

  describe('stopping', function () {
    it('closes every socket with 1001 when the worker is told to stop', async function () {
      const listener = await listen(VIEWER)
      const before = socket!.size()
      expect(before).above(0)
      signals.emit('SIGTERM')
      expect(await listener.closed).equals(1001)
      await socket!.close()
      expect(signals.listenerCount('SIGTERM')).equals(0)
      // Nothing answers upgrades any more.
      const ws = new WebSocket(socketUrl, {
        headers: { authorization: `Bearer ${VIEWER}` }
      })
      ws.on('error', () => undefined)
      await wait(100)
      expect(ws.readyState).not.equals(WebSocket.OPEN)
      ws.terminate()
    })

    it('listens to the process by default', async function () {
      const plain = createServer()
      const before = process.listenerCount('SIGTERM')
      const handle = attachGameSocket(plain, db!, scratchUrl)
      expect(process.listenerCount('SIGTERM')).equals(before + 1)
      await handle.fanout.listening
      await handle.close()
      expect(process.listenerCount('SIGTERM')).equals(before)
    })

    it('leaves open a feed it was given', async function () {
      const plain = createServer()
      const feed = new PostgresFeed({
        databaseUrl: scratchUrl,
        log: () => undefined
      })
      const handle = attachGameSocket(
        plain,
        db!,
        'postgres://unused.example.test/none',
        {
          feed,
          stopSignals: null
        }
      )
      expect(handle.feed).equals(feed)
      await handle.fanout.listening
      await handle.close()
      const heard: Array<string | undefined> = []
      const { listening } = feed.subscribe('feed_probe', {
        onPayload: payload => {
          heard.push(payload)
        }
      })
      await listening
      await feed.publishEphemeral('feed_probe', 'still open', db!)
      for (let i = 0; i < 100 && heard.length === 0; i++) await wait(20)
      expect(heard).deep.equals(['still open'])
      await feed.close()
    })
  })
})
