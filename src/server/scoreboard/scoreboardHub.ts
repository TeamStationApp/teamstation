import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'

import { captureException } from '@sentry/node'
import { asNumber, asObject, asOptional, asString } from 'cleaners'
import type { Kysely } from 'kysely'
import { type RawData, WebSocket, WebSocketServer } from 'ws'

import { defaultScoreboardSettings } from '../../common/nodeSettings'
import {
  asDashboardCommand,
  asScoreboardUpdate,
  composeScoreboard,
  NO_OVERRIDES,
  SCOREBOARD_CLOSE,
  scoreboardOpen
} from '../../common/scoreboard'
import {
  radarPacket,
  type RadarReading
} from '../../common/scoring/radarSpeeds'
import {
  adminScopes,
  canSeeGame,
  visibleScopes,
  visibleScopesForUsers
} from '../access'
import {
  type Actor,
  actorForToken,
  actorsForTokens,
  keyAllows
} from '../auth/sessions'
import { sessionToken } from '../auth/tokens'
import { type Database, isConnectionUnavailable } from '../db/database'
import { mayRunGame } from '../director/runGames'
import { refreshRadarSpeeds } from '../events/radarSpeeds'
import { speedHoldMs as nodeSpeedHoldMs } from '../nodeSettings'
import { SCOREBOARD_SOCKET_PATH as SOCKET_PATH } from '../socket/upgradePaths'
import { type GameRecord, gameRecord, mayBeGameId } from './gameRecord'
import { logScoreboard, type ScoreboardLogCause } from './scoreboardLog'
import {
  parseScoreboardMessage,
  quit,
  type ScoreboardClient,
  type ScoreboardHash,
  type ScoreboardStore,
  ScoreboardUnavailable,
  type WriteResult
} from './scoreboardStore'

/**
 * A game's scoreboard over WebSockets, on one worker.
 *
 *   /api/v1/scoreboard/<gameId>/socket     anybody: the board as drawn
 *   …/socket?timeline=1                    the game's members: notice of each change
 *   /api/v1/scoreboard/<gameId>/publish    TS Watcher: partial states in
 *   /api/v1/scoreboard/<gameId>/dashboard  the override dashboard
 *
 * Every write, on any worker, is published on one Redis channel with the
 * whole hash after it, so each worker sends every state to its own sockets
 * without reading Redis again. Pub/sub keeps one channel's messages in
 * order, and each game's work here runs on one promise chain, so its sockets
 * see its states in the order they were written. Each socket remembers the
 * last version it was sent and is never sent one that is not newer: a socket
 * that opens mid-burst gets its first state and then only newer ones.
 *
 * Every write the hub makes, which is everything but the game's own scoring,
 * is also logged in Postgres (`scoreboardLog.ts`) by the worker that made it.
 *
 * A `timeline=1` socket is sent no boards. It is a player that draws the
 * board from `GET /games/:gameId/scoreboard-timeline`, and it is sent
 * `{"type":"changed"}` each time that timeline changes, on any worker, so it
 * fetches again. That notice is announced on a channel of its own once
 * everything the timeline reads has committed: by the play post's hook for a
 * game's scoring, and here after the log for every other write. The timeline
 * is read from Postgres and outlives the board in Redis, so such a socket is
 * admitted and kept for as long as the game exists, whether or not its live
 * board is open. What it is told, when a game is being scored and when its
 * dashboard moves, is the timeline's own business, so it is admitted on the
 * timeline's terms: signed in (cookie or `Authorization`, as the publisher
 * and the dashboard are), and able to see the game. The 60 s check asks
 * again. A plain viewer socket stays public, as the board it draws is.
 */

type Kind = 'viewer' | 'publisher' | 'dashboard'

interface Member {
  socket: WebSocket
  kind: Kind
  /** The version of the last state this socket was sent; -1 for none. */
  lastVersion: number
  /** Answered the last ping. */
  alive: boolean
  /** A `timeline=1` viewer: sent change notices, never boards. */
  timeline: boolean
  token?: string
  userId?: string
}

interface Room {
  gameId: string
  record: GameRecord
  members: Set<Member>
  /** This game's work, one step at a time, in order. */
  chain: Promise<void>
  /** When its checks began finding no connection, while they still do. */
  starvedSince?: number
  /** The next of those checks, sooner than the regular one. */
  recheck?: ReturnType<typeof setTimeout>
}

/** The upgrade header that names a socket's worker on an e2e stack (TS_E2E_WORKER_HEADER=1). */
export const WORKER_HEADER = 'x-teamstation-worker'

/** Sets and clears the pitch-speed hold's timer (`ScoreboardHubOptions.holdTimer`). */
export interface HoldTimer {
  set: (fire: () => void, ms: number) => unknown
  clear: (handle: unknown) => void
}

const REAL_HOLD_TIMER: HoldTimer = {
  set: (fire, ms) => setTimeout(fire, ms),
  clear: handle => {
    clearTimeout(handle as ReturnType<typeof setTimeout>)
  }
}

export interface ScoreboardHubOptions {
  db: Kysely<Database>
  store: ScoreboardStore
  /** A connection of its own that the hub subscribes on; already connecting. */
  subscriber: ScoreboardClient
  log: (message: string) => void
  now?: () => number
  /** How often each game with sockets is checked for having closed. */
  checkMs?: number
  /** How soon a check that found no connection is asked again, on average. */
  starvedCheckMs?: number
  /** How long checks may keep finding none before a game's `timeline=1` sockets close. */
  starvedCloseMs?: number
  /** How often every socket is pinged; one that missed the last is dropped. */
  pingMs?: number
  /**
   * How long a pitch speed stays on the board. A newer speed starts this
   * over. When it ends, the hub writes `pitchSpeed: 0` so every listener
   * drops the number. Without it, the node's `scoreboard.speedHoldSec`
   * setting, read again every `SETTINGS_MS`.
   */
  speedHoldMs?: number
  /**
   * What sets and clears the pitch-speed hold's timer: `setTimeout` and
   * `clearTimeout`, unless a test holds the timer itself to fire it when it
   * chooses. Production always takes the default.
   */
  holdTimer?: HoldTimer
  /**
   * Called when a socket has been admitted and joined its game's room, from
   * which point it is sent what the room is sent. A timeline socket is sent
   * nothing on joining, so a test waits on this before writing what it
   * should hear about. Production never sets it. A throw does not undo the
   * admission: the hub keeps the first one and `close()` rethrows it, so the
   * test that set it fails.
   */
  onAdmitted?: (gameId: string, kind: string, timeline: boolean) => void
}

export interface ScoreboardHub {
  handleUpgrade: (req: IncomingMessage, socket: Duplex, head: Buffer) => void
  /**
   * Closes every socket with 1001 and quits both Redis connections, then
   * rethrows, once, the first error an `onAdmitted` threw.
   */
  close: () => Promise<void>
}

const KIND_OF: Record<string, Kind> = {
  socket: 'viewer',
  publish: 'publisher',
  dashboard: 'dashboard'
}
/** Close code for a server that cannot reach Redis: retry, as after 1006. */
const UNAVAILABLE = 1011
/** After a check finds no connection: how soon it asks again, and for how long. */
const STARVED_CHECK_MS = 10_000
const STARVED_CLOSE_MS = 5 * 60_000
const GOING_AWAY = 1001
const BAD_REQUEST = 'HTTP/1.1 400 Bad Request\r\n\r\n'
const CHANGED = JSON.stringify({ type: 'changed' })
/** How often the node's pitch-speed hold setting is read again. */
const SETTINGS_MS = 30000

export function makeScoreboardHub(
  options: ScoreboardHubOptions
): ScoreboardHub {
  const { db, store, subscriber, log } = options
  const now = options.now ?? store.now
  // The node's setting unless a test fixes it, kept current here because a
  // hold is armed in the middle of a message, with nothing to await.
  let speedHoldMs =
    options.speedHoldMs ?? defaultScoreboardSettings.speedHoldSec * 1000
  const holdTimer = options.holdTimer ?? REAL_HOLD_TIMER
  const starvedCheckMs = options.starvedCheckMs ?? STARVED_CHECK_MS
  const starvedCloseMs = options.starvedCloseMs ?? STARVED_CLOSE_MS
  const readHold = (): void => {
    if (options.speedHoldMs != null) return
    nodeSpeedHoldMs(db)
      .then(ms => {
        speedHoldMs = ms
      })
      .catch((error: unknown) => {
        log(`scoreboard: the pitch-speed hold setting: ${describe(error)}`)
      })
  }
  readHold()
  const holdReader = setInterval(readHold, SETTINGS_MS)
  holdReader.unref?.()
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 })
  // On an e2e stack (TS_E2E_WORKER_HEADER=1) a socket's upgrade names the
  // worker process that holds it, so a test can tell the API's workers apart.
  if (process.env.TS_E2E_WORKER_HEADER === '1') {
    wss.on('headers', headers => {
      headers.push(`${WORKER_HEADER}: ${process.pid}`)
    })
  }
  const rooms = new Map<string, Room>()
  const everyone = new Set<Member>()
  /** One hold per game, armed only by a publisher's own pitch speed. */
  const speedHolds = new Map<string, unknown>()
  let closing = false
  /** The first error `options.onAdmitted` threw, until `close()` rethrows it. */
  let admittedError: { error: unknown } | undefined

  // Asked by presence: a test's `holdTimer` may hand back any handle,
  // `undefined` included, and that hold is cleared like any other.
  function clearSpeedHold(gameId: string): void {
    if (!speedHolds.has(gameId)) return
    const timer = speedHolds.get(gameId)
    holdTimer.clear(timer)
    speedHolds.delete(gameId)
  }

  /**
   * A pitch reading is good for `speedHoldMs`, then the board shows no speed.
   *
   * Armed here, on the worker that took the publisher's message, and never
   * from the pub/sub echo of that write — including the zero this timer
   * writes, which would otherwise clear itself forever. The timer is not the
   * socket's: a camera that drops off still owes the listeners a zero.
   */
  function armSpeedHold(gameId: string, startAt: number): void {
    clearSpeedHold(gameId)
    const timer = holdTimer.set(() => {
      speedHolds.delete(gameId)
      store
        .mergeWatcher(gameId, { pitchSpeed: 0 }, startAt)
        .then(async result => {
          await logWrite(gameId, result, 'speedHold', null)
        })
        .catch((error: unknown) => {
          if (error instanceof ScoreboardUnavailable) return
          log(`scoreboard ${gameId}: pitch speed: ${describe(error)}`)
        })
    }, speedHoldMs)
    speedHolds.set(gameId, timer)
  }

  /**
   * Logs a write in the scoreboard log once it has gone through. A failure
   * is reported and costs only the row: the board has changed whether or not
   * the log says so, and the publisher or dashboard that wrote it is not
   * told otherwise.
   */
  async function logWrite(
    gameId: string,
    result: WriteResult,
    cause: ScoreboardLogCause,
    actorId: string | null,
    radar?: Pick<RadarReading, 'pitchSpeed' | 'exitVelocity'>
  ): Promise<void> {
    if (result.kind !== 'written') return
    try {
      await logScoreboard(db, {
        gameId,
        version: result.message.version,
        at: result.now,
        cause,
        radar,
        actorId,
        publisher: result.message.watcher,
        overrides: result.message.overrides ?? NO_OVERRIDES
      })
    } catch (error) {
      log(`scoreboard ${gameId}: scoreboard log: ${describe(error)}`)
      captureException(error)
      return
    }
    // The row has committed, or was not needed: either way a timeline read
    // from now on holds this write.
    try {
      const fromMs =
        radar?.exitVelocity != null || cause === 'reset'
          ? result.now
          : undefined
      await store.announceTimeline(gameId, fromMs)
    } catch (error) {
      if (!(error instanceof ScoreboardUnavailable))
        log(`scoreboard ${gameId}: timeline notice: ${describe(error)}`)
    }
    if (radar != null) {
      try {
        await refreshRadarSpeeds(db, gameId)
      } catch (error) {
        log(`scoreboard ${gameId}: refresh radar speeds: ${describe(error)}`)
        captureException(error)
      }
    }
  }

  /** Runs a step on the game's chain; a failed step is logged, not fatal. */
  function enqueue(room: Room, step: () => Promise<void>): void {
    room.chain = room.chain.then(step).catch((error: unknown) => {
      if (error instanceof ScoreboardUnavailable) return
      log(`scoreboard ${room.gameId}: ${describe(error)}`)
    })
  }

  /** Sends each of the room's sockets the state, unless it has newer. */
  async function deliver(
    room: Room,
    hash: ScoreboardHash,
    only?: Member
  ): Promise<void> {
    // One finding no connection speaks for those after it, who would each wait
    // as long. They stay unsent, not shut: `lastVersion` still owes them this
    // state, and the check that next finds a connection sends it.
    const unasked = new Set<Member>()
    for (const member of only == null ? room.members : [only]) {
      if (member.kind !== 'dashboard') continue
      if (unasked.size > 0) {
        unasked.add(member)
        continue
      }
      try {
        await authorizeCurrent(room, member)
      } catch (error) {
        if (!isConnectionUnavailable(error)) throw error
        unasked.add(member)
        starved(room, error)
      }
    }
    const overrides = hash.overrides ?? NO_OVERRIDES
    const { automated, final } = composeScoreboard({
      baseline: room.record,
      serverNow: store.now(),
      game: hash.game,
      watcher: hash.watcher,
      overrides
    })
    const viewerText = JSON.stringify(final)
    const dashboardText = JSON.stringify({
      type: 'state',
      automated,
      overrides,
      final,
      gameAt: hash.game?.receivedAt ?? null,
      watcherAt: hash.watcher?.receivedAt ?? null
    })
    for (const member of only == null ? room.members : [only]) {
      if (member.kind === 'publisher' || member.timeline) continue
      if (unasked.has(member)) continue
      if (hash.version <= member.lastVersion) continue
      if (member.socket.readyState !== WebSocket.OPEN) continue
      member.lastVersion = hash.version
      member.socket.send(member.kind === 'viewer' ? viewerText : dashboardText)
    }
  }

  /** Reads a game's hash and sends it to whoever has not seen it. */
  async function catchUp(room: Room, only?: Member): Promise<void> {
    const hash = (await store.readScoreboard(room.gameId)) ?? {
      gameId: room.gameId,
      version: 0
    }
    await deliver(room, hash, only)
  }

  function onMessage(text: string): void {
    let message: ReturnType<typeof parseScoreboardMessage>
    try {
      message = parseScoreboardMessage(text)
    } catch (error) {
      log(`scoreboard: unreadable message: ${describe(error)}`)
      return
    }
    const room = rooms.get(message.gameId)
    if (room == null) return
    enqueue(room, async () => {
      if (message.field === 'game') {
        // A scored game may have changed its score or its teams too.
        try {
          room.record = (await gameRecord(db, room.gameId)) ?? room.record
        } catch (error) {
          log(`scoreboard ${room.gameId}: record: ${describe(error)}`)
        }
      }
      await deliver(room, message)
    })
  }

  /** A game's timeline changed: each of its `timeline=1` sockets is told. */
  function onTimeline(text: string): void {
    let notice: ReturnType<typeof asTimelineNotice>
    try {
      notice = asTimelineNotice(JSON.parse(text))
    } catch (error) {
      log(`scoreboard: unreadable timeline notice: ${describe(error)}`)
      return
    }
    const room = rooms.get(notice.gameId)
    if (room != null) noticeTimeline(room, notice.fromMs)
  }

  function noticeTimeline(room: Room, fromMs?: number): void {
    const message =
      fromMs == null ? CHANGED : JSON.stringify({ type: 'changed', fromMs })
    for (const member of room.members) {
      if (!member.timeline) continue
      if (member.socket.readyState !== WebSocket.OPEN) continue
      member.socket.send(message)
    }
  }

  /**
   * Messages published while a connection was down are lost, so each game
   * with sockets is read once whenever either connection is ready again. A
   * timeline notice lost the same way cannot be read back, so each
   * `timeline=1` socket is told its timeline may have changed: its socket
   * stayed open throughout, so nothing else would make it fetch again. The
   * lost notice's `fromMs` is unknown, so the socket reads its whole window,
   * once for each reconnect of this worker's connection.
   */
  function resync(): void {
    for (const room of rooms.values()) {
      noticeTimeline(room, 0)
      enqueue(room, async () => {
        await catchUp(room)
      })
    }
  }

  subscriber.subscribe(store.channel, onMessage).catch((error: unknown) => {
    log(`scoreboard: subscribe: ${describe(error)}`)
  })
  subscriber
    .subscribe(store.timelineChannel, onTimeline)
    .catch((error: unknown) => {
      log(`scoreboard: subscribe: ${describe(error)}`)
    })
  subscriber.on('ready', resync)
  store.onReady(resync)

  /**
   * Every 60 s: a game whose board has closed loses its sockets, 4404, but
   * for its `timeline=1` sockets, which stay until the game is gone.
   */
  const checker = setInterval(() => {
    for (const room of rooms.values()) {
      enqueue(room, async () => {
        await checkRoom(room)
      })
    }
  }, options.checkMs ?? 60_000)

  async function checkRoom(room: Room): Promise<void> {
    try {
      const record = await gameRecord(db, room.gameId)
      const keyExists = await store.exists(room.gameId)
      if (record == null) {
        // The game has gone: everybody is closed, nobody refused.
        for (const member of room.members)
          shut(
            member.socket,
            SCOREBOARD_CLOSE.closed,
            'The scoreboard is closed'
          )
      } else {
        room.record = record
        if (scoreboardOpen(record, keyExists, now())) {
          for (const member of room.members)
            if (member.kind !== 'viewer') await authorizeCurrent(room, member)
        } else {
          // A closed board keeps only its timeline viewers.
          for (const member of room.members)
            if (!member.timeline)
              shut(
                member.socket,
                SCOREBOARD_CLOSE.closed,
                'The scoreboard is closed'
              )
        }
        await stillSee(
          room,
          [...room.members].filter(member => member.timeline)
        )
      }
      const owing = room.starvedSince != null
      room.starvedSince = undefined
      // A dashboard that could not be asked was not sent what it was owed.
      if (owing) await catchUp(room)
    } catch (error) {
      if (!isConnectionUnavailable(error)) throw error
      starved(room, error)
    }
  }

  /**
   * A check found no connection, which says nothing of who may see the game.
   * Sockets closed now would come straight back for the same connections, so
   * they stay and are asked for again soon, each room at its own moment. Who
   * cannot be asked has authority nobody is checking, so every socket that is
   * asked closes if connections stay short for `starvedCloseMs`; a plain viewer,
   * which is public, is not one. A failure on any path counts, and only a check
   * that succeeds starts the time again.
   */
  function starved(room: Room, error: unknown): void {
    // A socket that closed while being admitted has a room nobody is in.
    if (rooms.get(room.gameId) !== room) return
    const at = now()
    room.starvedSince ??= at
    log(`scoreboard ${room.gameId}: asking again: ${describe(error)}`)
    if (at - room.starvedSince >= starvedCloseMs) {
      room.starvedSince = undefined
      for (const member of room.members)
        if (member.kind !== 'viewer' || member.timeline)
          shut(member.socket, UNAVAILABLE, 'The scoreboard is unavailable')
      return
    }
    // Already asking: a publisher's messages must not keep putting it off.
    if (room.recheck != null) return
    room.recheck = setTimeout(
      () => {
        room.recheck = undefined
        if (closing) return
        enqueue(room, async () => {
          await checkRoom(room)
        })
      },
      starvedCheckMs * (0.5 + Math.random())
    )
  }

  /** Every 30 s: a socket that missed the last ping is gone. */
  const pinger = setInterval(() => {
    for (const member of everyone) {
      if (!member.alive) {
        member.socket.terminate()
        continue
      }
      if (member.socket.readyState !== WebSocket.OPEN) continue
      member.alive = false
      member.socket.ping()
    }
  }, options.pingMs ?? 30_000)

  function join(gameId: string, record: GameRecord, member: Member): Room {
    let room = rooms.get(gameId)
    if (room == null) {
      room = { gameId, record, members: new Set(), chain: Promise.resolve() }
      rooms.set(gameId, room)
    }
    room.record = record
    room.members.add(member)
    return room
  }

  function leave(gameId: string, member: Member): void {
    everyone.delete(member)
    const room = rooms.get(gameId)
    if (room == null) return
    room.members.delete(member)
    if (room.members.size === 0) {
      clearTimeout(room.recheck)
      rooms.delete(gameId)
    }
  }

  /**
   * Decides whether a socket may stay, and joins it to its game. The first
   * state is read on the game's chain, after the socket has joined, so it is
   * ordered with every message around it.
   */
  async function admit(
    req: IncomingMessage,
    member: Member,
    gameId: string
  ): Promise<Room | undefined> {
    const { socket, kind } = member
    // No game has an id like this, so there is nothing to sign in to or to
    // wait for Redis about: it is unknown, and the client should stop.
    if (!mayBeGameId(gameId)) {
      shut(socket, SCOREBOARD_CLOSE.closed, 'The scoreboard is closed')
      return undefined
    }
    let room: Room
    try {
      if (!store.reachable()) throw new ScoreboardUnavailable()
      let runner: Actor | undefined
      if (kind !== 'viewer' || member.timeline) {
        const token = sessionToken(
          headerOf(req.headers.authorization),
          headerOf(req.headers.cookie)
        )
        runner = token == null ? undefined : await actorForToken(db, token)
        if (runner == null) {
          shut(socket, SCOREBOARD_CLOSE.notSignedIn, 'Sign in to continue')
          return undefined
        }
        // A key runs a scoreboard only with game events write, and reads a
        // timeline only with game events read.
        if (
          !keyAllows(
            runner,
            kind === 'viewer' ? 'gameEvents:read' : 'gameEvents:write'
          )
        ) {
          shut(
            socket,
            SCOREBOARD_CLOSE.notAllowed,
            'This API key cannot do that'
          )
          return undefined
        }
        member.token = token
        member.userId = runner.userId
      }
      // A timeline's history can outlive its current scoreboard, so it
      // waits only for a fresh reconnect, and reads the game after it: the
      // record it is judged on is no older than the wait.
      if (member.timeline) await store.whenReady()
      const record = await gameRecord(db, gameId)
      let open = false
      if (record != null && member.timeline) open = true
      else if (record != null)
        open = scoreboardOpen(record, await store.exists(gameId), now())
      if (record == null || !open) {
        shut(socket, SCOREBOARD_CLOSE.closed, 'The scoreboard is closed')
        return undefined
      }
      if (
        kind !== 'viewer' &&
        runner != null &&
        !mayRunGame(
          await adminScopes(db, runner.userId, runner.isAdmin),
          record
        )
      ) {
        shut(socket, SCOREBOARD_CLOSE.notAllowed, 'You do not run this game')
        return undefined
      }
      // What `GET /games/:gameId/scoreboard-timeline` asks before it
      // answers, asked of the record read above; a game deleted since is
      // closed by the room's next check.
      if (
        member.timeline &&
        runner != null &&
        !canSeeGame(
          await visibleScopes(db, runner.userId, runner.isAdmin),
          record
        )
      ) {
        shut(socket, SCOREBOARD_CLOSE.notAllowed, 'This game is for members')
        return undefined
      }
      // A socket that closed while it was being admitted joins nothing and is
      // sent nothing, but what it sent before closing is still written, in
      // order, against a room of its own that no socket is in.
      if (socket.readyState !== WebSocket.OPEN) {
        return { gameId, record, members: new Set(), chain: Promise.resolve() }
      }
      room = join(gameId, record, member)
      if (kind !== 'publisher' && !member.timeline) {
        enqueue(room, async () => {
          try {
            await catchUp(room, member)
          } catch (error) {
            if (error instanceof ScoreboardUnavailable) {
              shut(socket, UNAVAILABLE, 'The scoreboard is unavailable')
            }
            throw error
          }
        })
      }
    } catch (error) {
      if (!(error instanceof ScoreboardUnavailable)) {
        log(`scoreboard ${gameId}: admitting a socket: ${describe(error)}`)
      }
      shut(socket, UNAVAILABLE, 'The scoreboard is unavailable')
      return undefined
    }
    // Outside the admission's try: the socket is admitted whatever a test's
    // hook does, and its throw is kept for `close()` rather than rejecting
    // the socket's message chain.
    try {
      options.onAdmitted?.(gameId, kind, member.timeline)
    } catch (error) {
      admittedError ??= { error }
    }
    return room
  }

  /**
   * A `timeline=1` socket outlives the board, so the credential it opened
   * with and the membership it was admitted on are asked again at each check:
   * a session signed out, or a team left, ends it. Asked of all a room's such
   * sockets together, in the same reads however many there are.
   *
   * The game is read here, after the sockets to ask were listed and right
   * before who they are is read, so nobody is judged on a game older than
   * the one he was admitted on: a socket admitted during a check and a game
   * changed during one are judged as the game now stands. The game and the
   * people are two reads, not one snapshot: a change committed between them
   * (a merge moving a game and its members together) is judged half before
   * and half after, and can close a viewer who may see the game.
   */
  async function stillSee(room: Room, members: Member[]): Promise<void> {
    if (members.length === 0) return
    try {
      const actors = await actorsForTokens(
        db,
        members.flatMap(member => (member.token == null ? [] : [member.token]))
      )
      const signedIn = members.filter(member => {
        const actor =
          member.token == null ? undefined : actors.get(member.token)
        if (actor != null && actor.userId === member.userId) return true
        shut(member.socket, SCOREBOARD_CLOSE.notSignedIn, 'Sign in to continue')
        return false
      })
      if (signedIn.length === 0) return
      const game = await gameRecord(db, room.gameId)
      // A game that has gone takes its timeline viewers with it, as closed:
      // nobody is refused anything, there is nothing left to see.
      if (game == null) {
        for (const member of signedIn)
          shut(
            member.socket,
            SCOREBOARD_CLOSE.closed,
            'The scoreboard is closed'
          )
        return
      }
      const scopes = await visibleScopesForUsers(
        db,
        signedIn.map(member => member.userId!)
      )
      for (const member of signedIn) {
        const seen = scopes.get(member.userId!)
        if (seen == null || !canSeeGame(seen, game))
          shut(
            member.socket,
            SCOREBOARD_CLOSE.notAllowed,
            'This game is for members'
          )
      }
    } catch (error) {
      if (isConnectionUnavailable(error)) throw error
      log(`scoreboard ${room.gameId}: authorization: ${describe(error)}`)
      for (const member of members)
        shut(member.socket, UNAVAILABLE, 'The scoreboard is unavailable')
    }
  }

  /**
   * Recheck the credential and current matchup before a private read or write.
   * Finding no connection decides nothing, so that is thrown for the caller.
   */
  async function authorizeCurrent(
    room: Room,
    member: Member
  ): Promise<boolean> {
    try {
      const actor =
        member.token == null
          ? undefined
          : await actorForToken(db, member.token, { recordUse: false })
      if (actor == null || actor.userId !== member.userId) {
        shut(member.socket, SCOREBOARD_CLOSE.notSignedIn, 'Sign in to continue')
        return false
      }
      const record = await gameRecord(db, room.gameId)
      if (
        record == null ||
        !scoreboardOpen(record, await store.exists(room.gameId), now())
      ) {
        shut(member.socket, SCOREBOARD_CLOSE.closed, 'The scoreboard is closed')
        return false
      }
      room.record = record
      if (
        !mayRunGame(await adminScopes(db, actor.userId, actor.isAdmin), record)
      ) {
        shut(
          member.socket,
          SCOREBOARD_CLOSE.notAllowed,
          'You do not run this game'
        )
        return false
      }
      return true
    } catch (error) {
      if (isConnectionUnavailable(error)) throw error
      log(`scoreboard ${room.gameId}: authorization: ${describe(error)}`)
      shut(member.socket, UNAVAILABLE, 'The scoreboard is unavailable')
      return false
    }
  }

  /** One message from a publisher or a dashboard, written in its turn. */
  async function receive(
    room: Room,
    member: Member,
    data: RawData
  ): Promise<void> {
    const { socket } = member
    const refuse = (message: string, retry?: true): void => {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ error: message, retry }))
      }
    }
    let allowed: boolean
    try {
      allowed = await authorizeCurrent(room, member)
    } catch (error) {
      if (!isConnectionUnavailable(error)) throw error
      starved(room, error)
      refuse('The server is busy; send that again', true)
      return
    }
    if (!allowed) return
    let raw: unknown
    try {
      raw = JSON.parse(textOf(data))
    } catch {
      refuse('That message is not JSON')
      return
    }
    let write: () => Promise<WriteResult>
    let cause: ScoreboardLogCause
    let pitchSpeed: number | undefined
    let radar: Pick<RadarReading, 'pitchSpeed' | 'exitVelocity'> | undefined
    try {
      if (member.kind === 'publisher') {
        const update = asScoreboardUpdate(raw)
        radar = radarPacket(update)
        if (typeof update.pitchSpeed === 'number')
          pitchSpeed = update.pitchSpeed
        cause = 'publisher'
        write = async () =>
          await store.mergeWatcher(room.gameId, update, room.record.startAt)
      } else {
        const command = asDashboardCommand(raw)
        cause = command.type === 'overrides' ? 'dashboard' : 'reset'
        write = async () =>
          command.type === 'overrides'
            ? await store.writeOverrides(
                room.gameId,
                command.data,
                room.record.startAt
              )
            : await store.resetScoreboard(room.gameId, room.record.startAt)
      }
    } catch (error) {
      refuse(describe(error))
      return
    }
    try {
      const result = await write()
      if (result.kind === 'closed') {
        shut(socket, SCOREBOARD_CLOSE.closed, 'The scoreboard is closed')
        return
      }
      // A balls update is not a speed update, so it leaves the hold alone.
      // Zero cancels it: the publisher already said there is no speed, and
      // arming on zero would broadcast another zero when the timer fired.
      if (pitchSpeed != null) {
        if (pitchSpeed > 0) armSpeedHold(room.gameId, room.record.startAt)
        else clearSpeedHold(room.gameId)
      }
      // Logged before this socket's next message is written, so one socket's
      // rows arrive in the order of its writes.
      await logWrite(room.gameId, result, cause, member.userId ?? null, radar)
    } catch (error) {
      if (!(error instanceof ScoreboardUnavailable)) {
        log(`scoreboard ${room.gameId}: write: ${describe(error)}`)
      }
      shut(socket, UNAVAILABLE, 'The scoreboard is unavailable')
    }
  }

  function connected(
    socket: WebSocket,
    req: IncomingMessage,
    gameId: string,
    kind: Kind,
    timeline: boolean
  ): void {
    const member: Member = {
      socket,
      kind,
      lastVersion: -1,
      alive: true,
      timeline
    }
    everyone.add(member)
    socket.on('pong', () => {
      member.alive = true
    })
    socket.on('error', (error: Error) => {
      log(`scoreboard ${gameId}: socket: ${error.message}`)
    })
    socket.on('close', () => {
      leave(gameId, member)
    })
    // Messages are listened for from the first moment and written one at a
    // time, in the order they came: `ws` does not wait for a handler, so
    // without this chain two partials could land out of order, and one sent
    // while the socket was still being admitted would be lost. A message that
    // arrived is written even when its socket has closed since, during its
    // admission or after it: it was sent. Only the replies are skipped.
    let inbound = admit(req, member, gameId)
    socket.on('message', (data: RawData) => {
      if (kind === 'viewer') return
      inbound = inbound.then(async room => {
        if (room == null) return room
        try {
          await receive(room, member, data)
        } catch (error) {
          log(`scoreboard ${gameId}: receiving: ${describe(error)}`)
        }
        return room
      })
    })
  }

  return {
    // This runs inside the server's `upgrade` listener, where anything thrown
    // would end the worker, so nothing may escape it: a failure is logged
    // and costs only this one socket.
    handleUpgrade: (req, socket, head) => {
      try {
        const url = new URL(req.url ?? '/', 'http://localhost')
        const match = SOCKET_PATH.exec(url.pathname)
        if (match == null || closing) {
          socket.destroy()
          return
        }
        let gameId: string
        try {
          gameId = decodeURIComponent(match[1])
        } catch {
          refuseUpgrade(socket, BAD_REQUEST)
          return
        }
        const kind = KIND_OF[match[2]]
        const timeline =
          kind === 'viewer' && url.searchParams.get('timeline') === '1'
        wss.handleUpgrade(req, socket, head, ws => {
          try {
            connected(ws, req, gameId, kind, timeline)
          } catch (error) {
            log(`scoreboard ${gameId}: connecting a socket: ${describe(error)}`)
            ws.terminate()
          }
        })
      } catch (error) {
        log(`scoreboard: refusing an upgrade: ${describe(error)}`)
        socket.destroy()
      }
    },
    close: async () => {
      closing = true
      clearInterval(checker)
      clearInterval(pinger)
      clearInterval(holdReader)
      for (const room of rooms.values()) clearTimeout(room.recheck)
      for (const timer of speedHolds.values()) holdTimer.clear(timer)
      speedHolds.clear()
      for (const member of everyone) {
        shut(member.socket, GOING_AWAY, 'The server is going away')
      }
      wss.close()
      await quit(subscriber)
      await store.close()
      const kept = admittedError
      admittedError = undefined
      if (kept != null) throw kept.error
    }
  }
}

/**
 * Answers an upgrade with a plain HTTP status and closes it. The error
 * listener keeps a client that resets the connection meanwhile from throwing.
 */
function refuseUpgrade(socket: Duplex, response: string): void {
  socket.on('error', () => {})
  socket.once('finish', () => socket.destroy())
  socket.end(response)
}

const asTimelineNotice = asObject({
  gameId: asString,
  fromMs: asOptional(asNumber)
})

function shut(socket: WebSocket, code: number, reason: string): void {
  if (
    socket.readyState === WebSocket.OPEN ||
    socket.readyState === WebSocket.CONNECTING
  ) {
    socket.close(code, reason)
  }
}

function headerOf(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}

function textOf(data: RawData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8')
  return Buffer.from(data).toString('utf8')
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
