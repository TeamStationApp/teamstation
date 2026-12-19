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

function described(value: unknown): string {
  // `undefined` and a function stringify to nothing.
  const text: string | undefined = JSON.stringify(value)
  return text ?? String(value)
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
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
 * going on past one that fails. `ended` counts those that answered 200;
 * `problems` has one line for each that did not.
 */
export async function endCameras(
  ids: readonly string[],
  end: (id: string) => Promise<number>
): Promise<{ ended: number; problems: string[] }> {
  let ended = 0
  const problems: string[] = []
  for (const id of ids) {
    try {
      const status = await end(id)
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
 * `still live after <s> s:`. A read that throws is not clear, and its error
 * is the line.
 */
export async function waitNoneLive(
  read: () => Promise<{ cameras: unknown; live: unknown }>,
  ids: readonly string[],
  gameId: string,
  options: {
    withinMs?: number
    everyMs?: number
    now?: () => number
    sleep?: (ms: number) => Promise<void>
  } = {}
): Promise<string[]> {
  const {
    withinMs = NONE_LIVE_WITHIN_MS,
    everyMs = NONE_LIVE_EVERY_MS,
    now = Date.now,
    sleep = async ms => {
      await new Promise(resolve => setTimeout(resolve, ms))
    }
  } = options
  const began = now()
  for (;;) {
    let lines: string[]
    try {
      lines = stillLive(await read(), ids, gameId)
    } catch (error) {
      lines = [`read failed: ${messageOf(error)}`]
    }
    if (lines.length === 0) return []
    if (now() - began >= withinMs) {
      const prefix = `still live after ${Math.round(withinMs / 1000)} s:`
      return lines.map(line => `${prefix} ${line}`)
    }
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
 * naming both lengths.
 */
export function ownTake(
  totalSec: number,
  sendingForSec: number,
  slackSec = OWN_TAKE_SLACK_SEC
): string | null {
  if (
    totalSec >= sendingForSec - slackSec &&
    totalSec <= sendingForSec + OWN_TAKE_AHEAD_SEC
  )
    return null
  return `the bar's take is ${totalSec.toFixed(1)} s long, but this run's first camera has sent for ${sendingForSec.toFixed(1)} s: the player opened another take`
}
