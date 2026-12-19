/**
 * Keeping one live scenario's cameras its own. A camera nobody ends stays
 * live for the ingest's reconnect grace, so a later scenario on the same
 * stack could open an earlier one's take: each scenario ends what is
 * already on its live game before it sends, ends every camera it made when
 * it is done, and checks that the take the player shows is as long as its
 * own camera has been sending. Pure functions and injected callers, so the
 * unit tests need no stack.
 */

import { listsGame } from './phoneSteps'

/** A camera this run made, recorded as soon as the server answered 201. */
export interface MadeCamera {
  streamId: string
  videoId: string
  label: string
}

/** A camera the server still has open. */
export interface OpenCamera {
  id: string
  label: string
  state: string
}

/** The states a camera ends in (`live_streams.state`). */
const CLOSED_STATES = ['ended', 'revoked']

/**
 * How far the bar's take may fall short of this run's sending time: the
 * ingest's start, about three 4 s segments of HLS latency, and the time an
 * iPhone's tree takes to read.
 */
export const OWN_TAKE_SLACK_SEC = 30
/**
 * How far the bar's take may run past this run's sending time: the take
 * starts with its first bytes, which can come before the sending time is
 * stamped when `test-pattern-live` answers.
 */
export const OWN_TAKE_AHEAD_SEC = 10
/** How long teardown and the pre-start sweep wait for the cameras to end. */
export const NONE_LIVE_WITHIN_MS = 30_000
/** How often they ask while waiting. */
export const NONE_LIVE_EVERY_MS = 1000
/**
 * The most one teardown or sweep call (a camera's /end, the sweep's first
 * reads) may take: a stack that takes the request and never answers holds
 * the run this long, not the network's own minutes.
 */
export const CALL_WITHIN_MS = 10_000

/** An abort signal that fires after `ms`, injectable for the unit tests. */
export type Timeout = (ms: number) => AbortSignal

function described(value: unknown): string {
  // `undefined` and a function stringify to nothing.
  const text: string | undefined = JSON.stringify(value)
  return text ?? String(value)
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** What `withinTime` rejects with once its bound has passed. */
export class NoAnswer extends Error {}

/**
 * `call`, given a signal that aborts after `ms`, raced against it: a call
 * that never answers (or a step of it that cannot take the signal, such as
 * a sign-in) rejects with `NoAnswer`, naming the bound, instead of waiting
 * on the network. A call that fails because the signal aborted does too.
 */
export async function withinTime<T>(
  ms: number,
  call: (signal: AbortSignal) => Promise<T>,
  timeout: Timeout = ms => AbortSignal.timeout(ms)
): Promise<T> {
  const signal = timeout(Math.max(1, ms))
  const noAnswer = (): NoAnswer =>
    new NoAnswer(`no answer within ${(Math.max(1, ms) / 1000).toFixed(1)} s`)
  let cut: () => void = () => {}
  const bound = new Promise<never>((_resolve, reject) => {
    cut = () => {
      reject(noAnswer())
    }
  })
  // Never an unhandled rejection where the call settled first.
  bound.catch(() => {})
  if (signal.aborted) cut()
  else signal.addEventListener('abort', cut, { once: true })
  try {
    return await Promise.race([call(signal), bound])
  } catch (error) {
    throw signal.aborted && !(error instanceof NoAnswer) ? noAnswer() : error
  } finally {
    signal.removeEventListener('abort', cut)
  }
}

/**
 * Every camera of a `GET /games/:id/live-streams` answer (`mine` and
 * `others`) that has not ended: `endedAt` unset and a state other than
 * `ended` or `revoked`. A state the server adds later counts as open, so it
 * is ended rather than missed; so does a camera /end has just answered,
 * whose `closesAt` is set while the ingest has yet to finish it. An answer
 * of another shape throws, naming it.
 */
export function openCameras(list: unknown): OpenCamera[] {
  const body = list as { mine?: unknown; others?: unknown } | null
  if (
    body == null ||
    typeof body !== 'object' ||
    !Array.isArray(body.mine) ||
    (body.others !== undefined && !Array.isArray(body.others))
  ) {
    throw new Error(
      `the live game's cameras are not a list: ${described(list)}`
    )
  }
  const all = [...body.mine, ...((body.others as unknown[] | undefined) ?? [])]
  const open: OpenCamera[] = []
  for (const entry of all) {
    const camera = (entry ?? {}) as Record<string, unknown>
    const state = String(camera.state)
    if (camera.endedAt != null || CLOSED_STATES.includes(state)) continue
    open.push({ id: String(camera.id), label: String(camera.label), state })
  }
  return open
}

/**
 * Ends every camera in `ids` with `end` (which answers the HTTP status),
 * each call bounded by `withinMs` (`withinTime`), going on past one that
 * fails. `ended` counts those that answered 200; `problems` has one line
 * for each that did not.
 */
export async function endCameras(
  ids: readonly string[],
  end: (id: string, signal: AbortSignal) => Promise<number>,
  options: { withinMs?: number; timeout?: Timeout } = {}
): Promise<{ ended: number; problems: string[] }> {
  const { withinMs = CALL_WITHIN_MS, timeout } = options
  let ended = 0
  const problems: string[] = []
  for (const id of ids) {
    try {
      const status = await withinTime(
        withinMs,
        async signal => await end(id, signal),
        timeout
      )
      if (status === 200) ended++
      else problems.push(`camera ${id}: answered ${status}`)
    } catch (error) {
      problems.push(`camera ${id}: ${messageOf(error)}`)
    }
  }
  return { ended, problems }
}

/**
 * What is still live of `ids` and their game: each camera the game's list
 * still shows open (by `openCameras`' rule), and the game while `GET /live`
 * lists it. An answer that is not a list is named as unread.
 */
export function stillLive(
  state: { cameras: unknown; live: unknown },
  ids: readonly string[],
  gameId: string
): string[] {
  const lines: string[] = []
  try {
    for (const camera of openCameras(state.cameras)) {
      if (ids.includes(camera.id))
        lines.push(`camera ${camera.id} (${camera.label}, ${camera.state})`)
    }
  } catch (error) {
    lines.push(`cameras unread: ${messageOf(error)}`)
  }
  if (!Array.isArray(state.live)) {
    lines.push(`GET /live unread: ${described(state.live)}`)
  } else if (listsGame(state.live, gameId)) {
    lines.push(`game ${gameId} still on GET /live`)
  }
  return lines
}

/**
 * Asks `read` every `everyMs` until `stillLive` is empty: `[]` then, else
 * the last read's lines once `withinMs` has passed, each prefixed
 * `still live after <s> s:` with the time actually waited. Each read gets
 * only the time left (`withinTime`), so a stack that never answers ends the
 * wait with the bound; after the first, no read is begun with less than
 * `everyMs` left. A read that throws is not clear, and its error is the
 * line; a read the bound cut keeps an earlier read's lines where there are
 * some, since it says nothing of the server.
 */
export async function waitNoneLive(
  read: (signal: AbortSignal) => Promise<{ cameras: unknown; live: unknown }>,
  ids: readonly string[],
  gameId: string,
  options: {
    withinMs?: number
    everyMs?: number
    now?: () => number
    sleep?: (ms: number) => Promise<void>
    timeout?: Timeout
  } = {}
): Promise<string[]> {
  const {
    withinMs = NONE_LIVE_WITHIN_MS,
    everyMs = NONE_LIVE_EVERY_MS,
    now = Date.now,
    sleep = async ms => {
      await new Promise(resolve => setTimeout(resolve, ms))
    },
    timeout
  } = options
  const began = now()
  let lines: string[] = []
  const waited = (): string[] => {
    const prefix = `still live after ${Math.round((now() - began) / 1000)} s:`
    return lines.map(line => `${prefix} ${line}`)
  }
  for (let reads = 0; ; reads++) {
    const left = withinMs - (now() - began)
    if (reads > 0 && left < everyMs) return waited()
    try {
      const state = await withinTime(left, read, timeout)
      lines = stillLive(state, ids, gameId)
    } catch (error) {
      // A read the bound cut used up the time left, and says nothing of
      // the server: an earlier read's lines stand where there are some.
      const cut = error instanceof NoAnswer
      if (!cut || lines.length === 0)
        lines = [`read failed: ${messageOf(error)}`]
      if (cut) return waited()
    }
    if (lines.length === 0) return []
    await sleep(everyMs)
  }
}

/**
 * `GET /live` as this run's viewer, before any camera sends: null when it
 * lists nothing, else the reason, naming each game listed. Even this
 * world's own game is a fault here: the sweep ended every camera on it, so
 * something else is live that the phone could open.
 */
export function liveBeforeStart(live: unknown, gameId: string): string | null {
  if (!Array.isArray(live))
    return `GET /live answered ${described(live)}, not a list, before any camera sent`
  if (live.length === 0) return null
  const games = live.map(entry => {
    const id = String((entry as { gameId?: unknown } | null)?.gameId)
    return id === gameId ? `${id} (this world's live game)` : id
  })
  return `GET /live already lists ${games.join(', ')} for this run's viewer before any camera sent`
}

/**
 * Whether the bar's live total, read at full screen, is this run's take:
 * within `slackSec` short of, or `OWN_TAKE_AHEAD_SEC` past, the time this
 * run's first camera has been sending. Null when it is; else the reason,
 * naming both lengths and which side missed. Only a take longer than this
 * run has sent is surely another take; a shorter one may also be this
 * run's, behind by a slow ingest start or HLS lag.
 */
export function ownTake(
  totalSec: number,
  sendingForSec: number,
  slackSec = OWN_TAKE_SLACK_SEC
): string | null {
  const lengths = `the bar's take is ${totalSec.toFixed(1)} s long, but this run's first camera has sent for ${sendingForSec.toFixed(1)} s`
  if (totalSec < sendingForSec - slackSec)
    return `${lengths}: ${(sendingForSec - totalSec).toFixed(1)} s shorter than this run has sent (more than ${slackSec} s): another, shorter take, or the stream is that far behind`
  if (totalSec > sendingForSec + OWN_TAKE_AHEAD_SEC)
    return `${lengths}: ${(totalSec - sendingForSec).toFixed(1)} s longer than this run has sent (more than ${OWN_TAKE_AHEAD_SEC} s): the player opened another take`
  return null
}
