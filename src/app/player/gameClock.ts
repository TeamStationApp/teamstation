/**
 * One game clock for every player: zero at the game's start, and each angle
 * as the wall spans it really has pictures for.
 *
 * The server answers it (`GET /games/:gameId/game-clock`, `gameClockOf`):
 * the game's start (`zeroMs`), the earliest first picture of its visible
 * videos (`firstPictureMs`), and per angle its spans. Every player's window,
 * label and track are read from it here: the card (`PlayerSurface`), the
 * grid's bar (`MultiCamBar`), the full screen and the TV.
 *
 * - **The window** (`gameWindow`) runs from the first picture to the last,
 *   so playback opens at the earliest picture even when that is before zero.
 * - **The label** (`gameLabel`) is the signed time from zero: `h:mm:ss` from
 *   zero on, `-m:ss` (or `-h:mm:ss`) before it. It does not change when the
 *   viewer switches angle, and starting, stopping, hiding or deleting a video
 *   moves nothing on it.
 * - **Where an angle is** at a moment (`spanAt`): inside one of its spans,
 *   before it started, in one of its holes, or after it ended.
 * - **The clock with no picture** (`wallCursor`): a parked player does not
 *   advance, so while no picture carries the game a wall cursor runs at 1×.
 */
import { useEffect, useState } from 'react'

import type { TeamStationClient } from '../../common/api'
import { errorStatus, HttpError } from '../../common/errors'
import {
  type GameClock,
  type GameClockAngle,
  joinCoverage,
  type WallSpan
} from '../../common/wallTimeline'
import { realSchedule, type Schedule } from '../scoreboard/scoreboardSocket'
import {
  rereadWallTimeline,
  WALL_POLL_MS
} from './scoreboardOverlay/useWallTimeline'
import type { Window } from './wallClock'

export type { GameClock, GameClockAngle, WallSpan }

/**
 * The signed time from the game's start, `msFromZero` milliseconds after it.
 *
 * From zero on it always writes hours, `h:mm:ss` (`0:01:00`); before zero
 * it writes `-m:ss` (`-1:00`), or `-h:mm:ss` an hour or more before. Whole
 * seconds, rounded toward zero's side, so the label steps once a second and
 * never reads `-0:00`.
 */
export function gameLabel(msFromZero: number): string {
  const negative = msFromZero < 0
  const total = negative
    ? Math.ceil(-msFromZero / 1000 - 0.5)
    : Math.floor(msFromZero / 1000 + 0.5)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  const pad = (value: number): string => String(value).padStart(2, '0')
  if (negative && total > 0) {
    return hours > 0
      ? `-${hours}:${pad(minutes)}:${pad(seconds)}`
      : `-${minutes}:${pad(seconds)}`
  }
  return `${hours}:${pad(minutes)}:${pad(seconds)}`
}

/** The signed seconds from zero a link carries (`gt=`), whole. */
export function gameSeconds(
  clock: Pick<GameClock, 'zeroMs'>,
  wallMs: number
): number {
  return Math.round((wallMs - clock.zeroMs) / 1000)
}

/** The wall time of `gt=` seconds from zero. */
export function wallOfGameSeconds(
  clock: Pick<GameClock, 'zeroMs'>,
  seconds: number
): number {
  return clock.zeroMs + seconds * 1000
}

/** The angles the clock places: every one with a span. */
function placed(clock: GameClock): GameClockAngle[] {
  return clock.angles.filter(
    angle => !angle.unplaceable && angle.spans.length > 0
  )
}

/**
 * The stretch the game's players scrub: from the first picture
 * (`firstPictureMs`) to the last picture any placed angle has, and on to
 * `liveEdgeMs` when a live picture is further on than the last poll read.
 * An unplaceable angle widens nothing. Null with no placed angle.
 */
export function gameWindow(
  clock: GameClock | null | undefined,
  liveEdgeMs?: number | null
): Window | null {
  if (clock == null) return null
  let fromMs = Number.POSITIVE_INFINITY
  let toMs = Number.NEGATIVE_INFINITY
  for (const angle of placed(clock)) {
    fromMs = Math.min(fromMs, angle.spans[0][0])
    toMs = Math.max(toMs, angle.spans[angle.spans.length - 1][1])
  }
  if (!Number.isFinite(fromMs)) return null
  if (clock.firstPictureMs != null)
    fromMs = Math.min(fromMs, clock.firstPictureMs)
  if (liveEdgeMs != null && Number.isFinite(liveEdgeMs))
    toMs = Math.max(toMs, liveEdgeMs)
  // A window with no width is not a scrubber, it is a divide by zero.
  if (toMs <= fromMs) return { fromMs, toMs: fromMs + 1000 }
  return { fromMs, toMs }
}

/** One angle of the clock, by its video. */
export function angleOf(
  clock: GameClock | null | undefined,
  videoId: string | null | undefined
): GameClockAngle | null {
  if (clock == null || videoId == null) return null
  return clock.angles.find(angle => angle.videoId === videoId) ?? null
}

/**
 * Where an angle is at wall time `wallMs`:
 *
 * - `inside` one of its spans;
 * - `beforeStart`: before its first span, `next` (null for a live angle
 *   with no picture yet);
 * - `hole`: between two spans, `next` the one after;
 * - `afterEnd`: past its last span (for a live angle, past the last picture
 *   the clock has read);
 * - `unplaceable`: nothing places it on the clock (no start, no anchors).
 */
export type SpanAt =
  | { kind: 'inside'; span: WallSpan }
  | { kind: 'beforeStart'; next: WallSpan | null }
  | { kind: 'hole'; next: WallSpan }
  | { kind: 'afterEnd'; last: WallSpan }
  | { kind: 'unplaceable' }

export function spanAt(
  angle: Pick<GameClockAngle, 'spans' | 'unplaceable'> | null | undefined,
  wallMs: number
): SpanAt {
  if (angle == null || angle.unplaceable) return { kind: 'unplaceable' }
  const { spans } = angle
  if (spans.length === 0) return { kind: 'beforeStart', next: null }
  if (wallMs < spans[0][0]) return { kind: 'beforeStart', next: spans[0] }
  // The last span starting at or before it, by halving: a long live game
  // with a flaky link has many.
  let low = 0
  let high = spans.length - 1
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (spans[middle][0] <= wallMs) low = middle
    else high = middle - 1
  }
  const span = spans[low]
  if (wallMs <= span[1]) return { kind: 'inside', span }
  const next = spans[low + 1]
  if (next == null) return { kind: 'afterEnd', last: span }
  return { kind: 'hole', next }
}

/**
 * The game's time while no picture carries it: a wall time that runs on at
 * 1× from where it was started, on `performance.now()`.
 *
 * - `start(wallMs, untilMs?)` sets it running from `wallMs`; with `untilMs`
 *   it stops there, as a player stops at its end.
 * - `extend(untilMs)` moves that end, as a live game's window grows: from
 *   where it stands, without a jump.
 * - `pause()` and `resume()` hold it and let it run on.
 * - `at()` is where it is now; null before it is started.
 * - `ended()` is whether it has reached `untilMs`.
 * - `running()` is whether it is started, not paused and not at its end.
 */
export interface WallCursor {
  start: (wallMs: number, untilMs?: number | null) => void
  extend: (untilMs: number | null) => void
  pause: () => void
  resume: () => void
  stop: () => void
  at: () => number | null
  ended: () => boolean
  running: () => boolean
}

export function wallCursor(
  now: () => number = () => performance.now()
): WallCursor {
  let from: number | null = null
  let until: number | null = null
  /** When it last started running, on `now`; null while held. */
  let since: number | null = null
  const raw = (): number | null => {
    if (from == null) return null
    return since == null ? from : from + (now() - since)
  }
  const at = (): number | null => {
    const value = raw()
    if (value == null) return null
    return until == null ? value : Math.min(value, until)
  }
  return {
    start: (wallMs, untilMs) => {
      from = wallMs
      until = untilMs ?? null
      since = now()
    },
    extend: untilMs => {
      if (from == null) return
      // Held at the old end, it runs on from there, not from where it would
      // have got to with no end.
      const value = at()
      if (since != null) since = now()
      from = value
      until = untilMs
    },
    pause: () => {
      from = at()
      since = null
    },
    resume: () => {
      if (from == null || since != null) return
      since = now()
    },
    stop: () => {
      from = null
      until = null
      since = null
    },
    at,
    ended: () => {
      const value = raw()
      return value != null && until != null && value >= until
    },
    running: () => {
      const value = raw()
      return (
        value != null && since != null && !(until != null && value >= until)
      )
    }
  }
}

/**
 * How long a game's clock is kept once its last subscriber leaves, its poll
 * stood down: the card and the grid hand it to each other in one commit
 * (the leaver's cleanup runs before the joiner's subscribe), and a page
 * shown again picks it up from its cursors rather than reading every anchor
 * again.
 */
export const GAME_CLOCK_KEEP_MS = 5 * 60_000

/**
 * The longest wait before a failed read is asked again. Consecutive failures
 * double the wait from `WALL_POLL_MS` up to this (`retryDelayMs`), and a
 * device with no signal waits about this long (spread ±25%) unless it comes
 * back sooner.
 */
export const GAME_CLOCK_RETRY_CAP_MS = 60_000

/** One game's clock, shared by every subscriber on screen. */
interface Entry {
  client: TeamStationClient
  schedule: Schedule
  clock: GameClock | null
  /** Each angle's `throughMs`, sent back as its cursor. */
  cursors: Map<string, number>
  listeners: Set<(clock: GameClock | null) => void>
  /** The next poll, while one is due. */
  cancel: (() => void) | null
  /** Whether a request is out. */
  asking: boolean
  /** The route refused the viewer (a guest, a non-member) or the game. */
  refused: boolean
  /** Reads failed in a row since the last answer. */
  failures: number
  /**
   * The last listener has just left, in this task: a subscriber joining now
   * is the other half of a hand-off (the card and the grid) and reads
   * nothing.
   */
  handingOff: boolean
  /**
   * One read from the cursors is owed, which also lists an angle started
   * since: a listener came back to a kept clock after the hand-off, or the
   * game's videos changed (`rereadGameClock`).
   */
  recheck: boolean
  /** The entry's end, while nobody listens. */
  expire: (() => void) | null
  /** Angles to read whole on the next poll (a live one that finished). */
  reread: Set<string>
  done: boolean
}

const entries = new Map<string, Entry>()

/** Ends an entry: its poll, its keep, and its place in the store. */
function drop(gameId: string, entry: Entry): void {
  entry.done = true
  entry.cancel?.()
  entry.cancel = null
  entry.expire?.()
  entry.expire = null
  if (entries.get(gameId) === entry) entries.delete(gameId)
}

/** How many games' clocks are held, for tests. */
export function gameClockEntries(): number {
  return entries.size
}

/**
 * Drops every held clock and its timers, for tests: one test's kept clock is
 * not the next one's.
 */
export function forgetGameClocks(): void {
  for (const [gameId, entry] of [...entries]) drop(gameId, entry)
}

function publish(entry: Entry, clock: GameClock): void {
  entry.clock = clock
  for (const listener of entry.listeners) listener(clock)
}

/**
 * The held clock with an answer joined in. An angle read from its cursor
 * has its fresh spans joined to the held ones (`joinCoverage`); one read
 * whole (no cursor sent) replaces them. Angles the answer leaves out (hidden,
 * replaced or deleted since) are gone.
 */
export function joinClock(
  held: GameClock | null,
  answer: GameClock,
  sent: ReadonlyMap<string, number>
): GameClock {
  const angles = answer.angles.map(angle => {
    const before = held?.angles.find(one => one.videoId === angle.videoId)
    const fromCursor = sent.has(angle.videoId) && before != null
    return {
      ...angle,
      spans: fromCursor ? joinCoverage(before.spans, angle.spans) : angle.spans,
      throughMs: angle.throughMs ?? (fromCursor ? before.throughMs : null)
    }
  })
  return {
    zeroMs: answer.zeroMs,
    firstPictureMs: answer.firstPictureMs ?? held?.firstPictureMs ?? null,
    angles,
    live: answer.live
  }
}

/**
 * Whether a failed request may answer if asked again: no answer at all (the
 * network, a deadline), the server's own failure, or a rate limit. A refusal
 * (a guest, a non-member, a game that is gone) answers the same next time,
 * and so does an answer the client could not read (not an `HttpError`).
 */
export function retryable(error: unknown): boolean {
  if (!(error instanceof HttpError)) return false
  const status = errorStatus[error.code]
  return status === 0 || status === 429 || status >= 500
}

/** `ms` spread ±25%, so clients that waited together do not ask together. */
function spreadMs(ms: number, random: () => number = Math.random): number {
  return Math.round(ms * (0.75 + 0.5 * random()))
}

/**
 * The wait before a read that failed `failures` times in a row is asked
 * again: `WALL_POLL_MS`, doubling with each failure up to
 * `GAME_CLOCK_RETRY_CAP_MS`, spread ±25% so clients that failed together do
 * not ask together. A rate limit's own wait (`retryAfterSec`) is the least.
 */
export function retryDelayMs(
  failures: number,
  error?: unknown,
  random: () => number = Math.random
): number {
  const spread = spreadMs(
    Math.min(
      WALL_POLL_MS * 2 ** Math.max(0, failures - 1),
      GAME_CLOCK_RETRY_CAP_MS
    ),
    random
  )
  const details: unknown = error instanceof HttpError ? error.details : null
  const retryAfterSec =
    error instanceof HttpError &&
    error.code === 'rateLimited' &&
    typeof details === 'object' &&
    details != null &&
    'retryAfterSec' in details &&
    typeof details.retryAfterSec === 'number'
      ? details.retryAfterSec
      : 0
  return Math.max(spread, retryAfterSec * 1000)
}

/**
 * Whether the entry has more to ask: no answer yet, a game still live, a
 * finished angle whose points are still to be replaced (`settling`), an angle
 * to read whole, or one read owed (`recheck`).
 */
function owes(entry: Entry): boolean {
  if (entry.refused) return false
  return (
    entry.clock == null ||
    entry.clock.live ||
    entry.clock.angles.some(angle => angle.settling === true) ||
    entry.reread.size > 0 ||
    entry.recheck
  )
}

function ask(gameId: string, entry: Entry): void {
  const sent = new Map<string, number>()
  if (entry.clock != null)
    for (const [videoId, ms] of entry.cursors)
      if (!entry.reread.has(videoId)) sent.set(videoId, ms)
  const reread = new Set(entry.reread)
  entry.reread.clear()
  const recheck = entry.recheck
  entry.recheck = false
  entry.asking = true
  entry.client
    .gameClock(gameId, sent.size === 0 ? undefined : sent)
    .then(answer => {
      entry.asking = false
      if (entry.done) return
      entry.failures = 0
      const before = entry.clock
      const clock = joinClock(before, answer, sent)
      entry.cursors = new Map(
        clock.angles
          .filter(angle => angle.throughMs != null)
          .map(angle => [angle.videoId, angle.throughMs ?? 0])
      )
      // A live angle that has finished is read whole again: its arrival
      // points are replaced by the recording's own once it ends, and where
      // the server says they are still to be (`settling`), once they are.
      for (const angle of clock.angles) {
        const was = before?.angles.find(one => one.videoId === angle.videoId)
        const pending = was?.live === true || was?.settling === true
        if (pending && !angle.live && angle.settling !== true)
          entry.reread.add(angle.videoId)
      }
      publish(entry, clock)
      // Those just read whole have their recording's own points now: what
      // places their pictures is read again with them.
      for (const videoId of reread) rereadWallTimeline(videoId)
      if (owes(entry)) later(gameId, entry)
    })
    .catch((error: unknown) => {
      entry.asking = false
      if (entry.done) return
      // A refusal (a guest, a non-member, a missing game) or an answer the
      // client cannot read answers the same next time: nothing more is
      // asked, live or not, and a clock already held stays as it is.
      if (!retryable(error)) {
        entry.refused = true
        missed(gameId, entry)
        return
      }
      // What it was to read is still owed, and asked again from the same
      // cursors once the wait is out (`retryDelayMs`).
      for (const videoId of reread) entry.reread.add(videoId)
      if (recheck) entry.recheck = true
      entry.failures += 1
      later(gameId, entry, retryDelayMs(entry.failures, error))
      missed(gameId, entry)
    })
}

/**
 * The next poll, `ms` on (`WALL_POLL_MS` by default, a failure's backoff
 * after one); due with nobody listening, it waits. While the client has no
 * signal (a deadline missed sets it too) the wait still runs: the poll is
 * asked once it is out and the client is back, or with no signal at all
 * after `GAME_CLOCK_RETRY_CAP_MS` spread ±25% (never sooner than `ms`).
 */
function later(gameId: string, entry: Entry, ms = WALL_POLL_MS): void {
  entry.cancel?.()
  const due = (): void => {
    entry.cancel?.()
    entry.cancel = null
    if (entry.listeners.size > 0) ask(gameId, entry)
  }
  if (!entry.client.offline) {
    entry.cancel = entry.schedule(due, ms)
    return
  }
  let waited = false
  const wait = entry.schedule(() => {
    waited = true
    if (!entry.client.offline) due()
  }, ms)
  const cap = entry.schedule(
    due,
    Math.max(ms, spreadMs(GAME_CLOCK_RETRY_CAP_MS))
  )
  const unlisten = entry.client.subscribeOffline(offline => {
    if (!offline && waited) due()
  })
  entry.cancel = () => {
    wait()
    cap()
    unlisten()
  }
}

/** Picks the poll up for a returning listener, if one is owed and none due. */
function wake(gameId: string, entry: Entry): void {
  if (entry.cancel != null || entry.asking || !owes(entry)) return
  ask(gameId, entry)
}

/**
 * Listens to one game's clock, starting its poll with the first listener;
 * the returned function stops listening. Once the last has stopped the poll
 * stands down, and the clock and its cursors are kept `GAME_CLOCK_KEEP_MS`
 * for the next listener, which carries on from them.
 */
export function subscribeGameClock(
  client: TeamStationClient,
  gameId: string,
  listener: (clock: GameClock | null) => void,
  schedule: Schedule = realSchedule
): () => void {
  let entry = entries.get(gameId)
  // A clock kept for another client (another viewer, signed in since) is
  // not this one's to share.
  if (entry != null && entry.client !== client && entry.listeners.size === 0) {
    drop(gameId, entry)
    entry = undefined
  }
  if (entry == null) {
    entry = {
      client,
      schedule,
      clock: null,
      cursors: new Map(),
      listeners: new Set(),
      cancel: null,
      asking: false,
      refused: false,
      failures: 0,
      handingOff: false,
      recheck: false,
      expire: null,
      reread: new Set(),
      done: false
    }
    entries.set(gameId, entry)
    entry.listeners.add(listener)
    ask(gameId, entry)
  } else {
    // Back to a kept clock after the hand-off: the game's videos may have
    // changed since (a camera started), so it is read once from its cursors.
    if (
      entry.listeners.size === 0 &&
      !entry.handingOff &&
      !entry.asking &&
      entry.clock != null
    )
      entry.recheck = true
    entry.expire?.()
    entry.expire = null
    entry.listeners.add(listener)
    wake(gameId, entry)
  }
  const held = entry
  return () => {
    held.listeners.delete(listener)
    if (held.listeners.size > 0 || held.done) return
    // The card and the grid hand the clock over in one commit, which runs
    // to the end before any microtask.
    held.handingOff = true
    queueMicrotask(() => {
      held.handingOff = false
    })
    held.expire?.()
    held.expire = held.schedule(() => {
      drop(gameId, held)
    }, GAME_CLOCK_KEEP_MS)
  }
}

/**
 * Reads the game's clock once more, from its cursors: the game's videos have
 * changed, and a clock with nothing live is not polled, so it would never
 * list a camera started since. With nobody listening it is read when
 * somebody next is.
 */
export function rereadGameClock(
  client: TeamStationClient,
  gameId: string
): void {
  const entry = entries.get(gameId)
  if (entry?.client !== client) return
  entry.recheck = true
  if (entry.listeners.size > 0) wake(gameId, entry)
}

/**
 * Whether the game's clock is asked for and has yet to answer: a caller that
 * needs it may wait. Not while nobody has asked, nor once a read has failed
 * or was refused: the next is seconds away at best.
 */
export function awaitingGameClock(
  client: TeamStationClient,
  gameId: string
): boolean {
  const entry = entries.get(gameId)
  return (
    entry?.client === client &&
    entry.clock == null &&
    !entry.refused &&
    entry.failures === 0
  )
}

/** Who waits for a clock's first answer, by game (`onGameClockMiss`). */
const misses = new Set<(gameId: string) => void>()

/**
 * Calls `listener` when a game's clock fails or is refused before it has
 * answered, for a caller that waits on `awaitingGameClock`: a subscriber
 * hears only a clock. The returned function stops it.
 */
export function onGameClockMiss(
  listener: (gameId: string) => void
): () => void {
  misses.add(listener)
  return () => {
    misses.delete(listener)
  }
}

function missed(gameId: string, entry: Entry): void {
  if (entry.clock != null) return
  for (const listener of [...misses]) listener(gameId)
}

/**
 * The clock a game's subscribers share, or kept since the last left; with
 * `client`, only one that client asked for.
 */
export function heldGameClock(
  gameId: string | null | undefined,
  client?: TeamStationClient | null
): GameClock | null {
  if (gameId == null) return null
  const entry = entries.get(gameId)
  if (entry == null || (client != null && entry.client !== client)) return null
  return entry.clock
}

/**
 * The game's clock (`GET /games/:gameId/game-clock`), fetched once and, while
 * any angle is live, polled every `WALL_POLL_MS` with each angle's
 * `throughMs`. One poll per game per client, shared by every subscriber on
 * screen; it stands down when the last leaves. Null until it is answered,
 * with no game, and for a viewer the route refuses.
 *
 * `standDown`, for a screen kept covered beneath another or a player that has
 * given the screen up: this subscriber stops listening, so the poll is not
 * kept up for it, and the clock it last had stays until it listens again.
 */
export function useGameClock(
  client: TeamStationClient | null | undefined,
  gameId: string | null | undefined,
  options: { standDown?: boolean; schedule?: Schedule } = {}
): GameClock | null {
  const { standDown = false, schedule } = options
  const [held, setHeld] = useState<{
    gameId: string | null | undefined
    clock: GameClock | null
  }>(() => ({ gameId, clock: heldGameClock(gameId, client) }))
  useEffect(() => {
    if (client == null || gameId == null) {
      setHeld({ gameId, clock: null })
      return
    }
    if (standDown) return
    // The store's, kept or shared; else the last this one had of the game.
    const kept = heldGameClock(gameId, client)
    setHeld(was =>
      was.gameId === gameId && (kept == null || was.clock === kept)
        ? was
        : { gameId, clock: kept }
    )
    return subscribeGameClock(
      client,
      gameId,
      clock => {
        setHeld({ gameId, clock })
      },
      schedule
    )
  }, [client, gameId, schedule, standDown])
  return gameId == null || held.gameId !== gameId ? null : held.clock
}
