import { playerDebug } from './debugFlag'

/**
 * What a tile's player did, in order, for the `?debug=1` readout.
 *
 * The readout's tile line says where a tile stands once a second; it cannot
 * say how it got there. A Safari tile that stood `seeking  paused` for ten
 * seconds after a scrub could have been loading slowly, never loading, or
 * moved again by the grid or by its own seek watch: only the order of what
 * the element and the player code did after the seek tells them apart. So
 * each element keeps its last `TRACE_SIZE` entries — the element's own
 * events and every step the player code takes on it — and the readout prints
 * them as one line per tile (`traceLine`).
 *
 * Nothing is kept unless the readout is on for the tab: `traceOf` answers
 * `undefined` then, and recording costs one boolean read. Platform-neutral,
 * with no DOM type: the phone app's grid runs the same hook, where the flag is
 * always off (`debugFlag.native.ts`).
 */

/** How many entries each element keeps. */
export const TRACE_SIZE = 16

/** One thing an element did, or one thing done to it. */
export interface TraceEntry {
  /** When, in milliseconds on the wall clock. */
  atMs: number
  /** What: an event's name, or a step's, with its cause after a colon. */
  what: string
  /** The element's `currentTime` then. */
  sec: number
  /** The element's `readyState` then. */
  ready: number
  /** How many came in a row: consecutive `progress` events are one entry. */
  count: number
  /** A seek the viewer or the grid made, which the line's times count from. */
  seek: boolean
}

/** What a trace reads off an element. */
export interface Traced {
  readonly currentTime: number
  readonly readyState: number
}

/** An element's ring of entries. */
export interface Trace {
  /** Adds an entry; a `progress` after a `progress` counts into it. */
  record: (
    what: string,
    sec: number,
    ready: number,
    options?: { seek?: boolean; atMs?: number }
  ) => void
  /** The entries kept, oldest first. */
  entries: () => readonly TraceEntry[]
}

/** The entries that collapse into one while they come in a row. */
const COLLAPSES = new Set(['progress'])

const rings = new WeakMap<object, Trace>()

let on: boolean | undefined

/** Whether traces are kept in this tab: the readout's flag, read once. */
export function tracing(): boolean {
  on ??= playerDebug()
  return on
}

/** Overrides the flag, or with `undefined` reads it afresh: for tests. */
export function setTracing(value: boolean | undefined): void {
  on = value
}

function ring(): Trace {
  const kept: TraceEntry[] = []
  return {
    record: (what, sec, ready, options) => {
      const atMs = options?.atMs ?? Date.now()
      const seek = options?.seek === true
      const last = kept.at(-1)
      if (last?.what === what && COLLAPSES.has(what)) {
        // Where it had got to by the last one, and when.
        last.count += 1
        last.atMs = atMs
        last.sec = sec
        last.ready = ready
        return
      }
      kept.push({ atMs, what, sec, ready, count: 1, seek })
      if (kept.length > TRACE_SIZE) kept.shift()
    },
    entries: () => kept
  }
}

/** The element's trace, made on first use; `undefined` with the readout off. */
export function traceOf(element: object): Trace | undefined {
  if (!tracing()) return undefined
  let found = rings.get(element)
  if (found == null) {
    found = ring()
    rings.set(element, found)
  }
  return found
}

/** Records what an element did or had done to it, where it stands now. */
export function trace(
  element: Traced,
  what: string,
  options?: { seek?: boolean; atMs?: number }
): void {
  traceOf(element)?.record(
    what,
    element.currentTime,
    element.readyState,
    options
  )
}

/**
 * One readout line for an element's trace: `trace <name>  +<ms> <what>
 * <sec> r<ready>  …`, oldest first, each time from the newest seek the viewer
 * or the grid made that is still kept (from the oldest entry without one).
 * Null for an element with no entries, so a tile that records nothing — a
 * phone app's — adds no line.
 */
export function traceLine(name: string, element: object): string | null {
  const entries = rings.get(element)?.entries() ?? []
  if (entries.length === 0) return null
  const from = entries.findLast(entry => entry.seek)?.atMs ?? entries[0].atMs
  const parts = entries.map(entry => {
    const ms = Math.round(entry.atMs - from)
    const count = entry.count > 1 ? `*${entry.count}` : ''
    return (
      `${ms >= 0 ? '+' : ''}${ms} ${entry.what}${count} ` +
      `${entry.sec.toFixed(1)} r${entry.ready}`
    )
  })
  return `trace ${name}  ${parts.join('  ')}`
}
