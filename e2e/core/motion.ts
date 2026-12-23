import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * The motion check: samples what a web page draws on every animation frame
 * around a state change, and flags what the UI state animation rule calls a
 * defect (a snap, a jump, a one-frame swap). A spec wraps a state change in
 * `checkMotion`; `motionCli.ts` runs a job file's steps in a local Chrome.
 */

/** One element's box in the viewport, its opacity and how much of it its clipping ancestors show. */
export type Box = [
  x: number,
  y: number,
  w: number,
  h: number,
  opacity: number,
  shown: number
]

export interface MotionFrame {
  /** Milliseconds from the action. */
  t: number
  /** When the browser began the frame, on its own clock: `t` waits for the page's scripts. */
  began?: number
  /**
   * Each sampled element's box, by its track id: every element on the page,
   * or, in samples marked `delta`, only those whose box changed since the
   * frame before.
   */
  boxes?: Record<string, Box>
  /** In samples marked `delta`: the tracks that left the page since the frame before. */
  gone?: string[]
}

export interface MotionTrack {
  /** Its test id, accessible name or own text. */
  label: string
  /** A text leaf (its own text and no child elements, named or not): its own size never changes in a transition. */
  text: boolean
  /** A named element's own text, when it has any: a change of it replaces the track too. */
  content?: string
  /** The track this one replaced: the same element, until its text or name changed. */
  swapOf?: string
}

export interface MotionSamples {
  frames: MotionFrame[]
  tracks: Record<string, MotionTrack>
  viewport: { width: number; height: number }
  /** Each frame holds only what changed since the one before (the sampler's form). */
  delta?: boolean
}

export type FlagKind =
  | 'snap'
  | 'distort'
  | 'backwards'
  | 'pop-in'
  | 'pop-out'
  | 'exit-snap'
  | 'swap'
  | 'reduced-slide'

export interface MotionFlag {
  kind: FlagKind
  /** The elements, more than one when they jumped together (a scroll or a layout jump). */
  elements: string[]
  /** Their tracks, by id: two elements can share a name. */
  tracks: string[]
  /** The frames, by index, and their times from the action. */
  frames: number[]
  times: number[]
  /** The edge or size that moved, and from where to where. */
  edge?: string
  from?: number
  to?: number
  px?: number
  /** How much of a whole eased move that one step was (`AnalyzeOptions.easing`). */
  share?: number
  detail: string
}

export interface AnalyzeOptions {
  reducedMotion?: boolean
  /** A move between two frames larger than this is a jump unless the frames around it move the same way. */
  jumpPx?: number
  /**
   * How much of a move the page's easing covers at most in a frame of so many
   * milliseconds (`appEase`), told whether the element scales, both ways at
   * once, which takes less time than a move. A step over `jumpPx` that is more of its whole
   * move than that is a jump, though what is left of the move then eases.
   */
  easing?: (ms: number, scales: boolean) => number
  /** Labels whose enter had frames, from earlier checks of the same session. */
  entered?: Set<string>
  /** Elements whose flags are known and accepted elsewhere (a label, or a pattern): a flag naming only these is dropped. */
  ignore?: Array<string | RegExp>
}

/**
 * How much of its way the app's curve has made after `ms`: `EASE_OUT`
 * (src/app/components/presenceMotion.ts), quickest at its start, over the
 * 220 ms of a move, or the 120 ms of the shortest scale (`ChatScale`).
 */
export function appEase(ms: number, scales = false): number {
  const progress = Math.min(1, Math.max(0, ms / (scales ? 120 : 220)))
  const curve = (t: number, a: number, b: number): number =>
    3 * (1 - t) ** 2 * t * a + 3 * (1 - t) * t * t * b + t ** 3
  let [low, high] = [0, 1]
  for (let i = 0; i < 30; i++) {
    const middle = (low + high) / 2
    if (curve(middle, 0.2, 0.3) < progress) low = middle
    else high = middle
  }
  return curve(high, 0.9, 1)
}

const REFRESH_MS = 1000 / 60
/** What a frame sampled late or early adds to a step's share of its move. */
const SHARE_SLACK = 0.15
/** A first step of no more than this much of a move has barely begun it. */
const BEGUN = 0.2
const OPAQUE = 0.95
/** Unchanged frames a slide may hold between two moves (one drawn at a quarter of the sampler's rate). */
const HOLD = 3
const GONE = 0.02
/** Two frames further apart than this can hide most of a fade (the shortest is 80 ms). */
const SLOW_MS = 45
const EDGES = ['left', 'top', 'right', 'bottom'] as const
type Edge = (typeof EDGES)[number]

function edgeOf(b: Box, e: Edge): number {
  if (e === 'left') return b[0]
  if (e === 'top') return b[1]
  if (e === 'right') return b[0] + b[2]
  return b[1] + b[3]
}

function inViewport(b: Box, v: MotionSamples['viewport']): boolean {
  return b[0] < v.width && b[0] + b[2] > 0 && b[1] < v.height && b[1] + b[3] > 0
}

/** Drawn and in the viewport, whatever its opacity. */
function seen(b: Box | undefined, v: MotionSamples['viewport']): b is Box {
  return (
    b !== undefined &&
    b[4] > GONE &&
    b[5] > 0 &&
    b[2] * b[3] > 0 &&
    inViewport(b, v)
  )
}

/**
 * Whether a box is not drawn, by its own doing: clear, or cut off whole by what
 * holds it, where it would else be seen. Off the viewport is no proof: it can
 * have gone there in sight. Nor is a box of no size, which is about to grow.
 */
function undrawn(b: Box, v: MotionSamples['viewport']): boolean {
  return b[4] <= GONE || (b[5] === 0 && b[2] * b[3] > 0 && inViewport(b, v))
}

/** The part of a box inside the viewport. */
function inViewShare(b: Box, v: MotionSamples['viewport']): number {
  const w = Math.max(0, Math.min(v.width, b[0] + b[2]) - Math.max(0, b[0]))
  const h = Math.max(0, Math.min(v.height, b[1] + b[3]) - Math.max(0, b[1]))
  return (w * h) / (b[2] * b[3])
}

/** Drawn whole, at full strength, in the viewport. */
function full(b: Box | undefined, v: MotionSamples['viewport']): b is Box {
  return (
    seen(b, v) && b[4] >= OPAQUE && Math.min(b[5], inViewShare(b, v)) >= 0.9
  )
}

/**
 * Drawn at full strength with 90% of its part in the viewport showing: whole,
 * for a box mounted or unmounted in one frame, which did not ease in from off
 * the viewport whatever it hangs past the fold. The sampler's clip share
 * counts the viewport too, so its in-viewport part's share is the quotient.
 */
function wholeInView(
  b: Box | undefined,
  v: MotionSamples['viewport']
): b is Box {
  if (!seen(b, v) || b[4] < OPAQUE) return false
  return Math.min(1, b[5] / inViewShare(b, v)) >= 0.9
}

/** Not on the page, or drawn at no size (a scale from zero). */
const absent = (b: Box | undefined): boolean =>
  b === undefined || b[2] * b[3] === 0

const area = (b: Box | undefined): number => (b === undefined ? 0 : b[2] * b[3])

const round = (n: number): number => Math.round(n * 10) / 10

/** A track as a person reads it: its label, and a named element's own text. */
const shown = (t: MotionTrack): string =>
  t.content === undefined ? t.label : `${t.label}: ${t.content}`

/** The words a text leaf draws. */
const words = (t: MotionTrack): string | undefined =>
  t.content ?? (t.text ? t.label : undefined)

/**
 * Each track's box in every frame (undefined where it is not on the page),
 * from full frames or from the sampler's frames of changes.
 */
export function seriesOf(
  s: MotionSamples
): Map<string, Array<Box | undefined>> {
  const out = new Map<string, Array<Box | undefined>>()
  for (const id of Object.keys(s.tracks))
    out.set(id, new Array<Box | undefined>(s.frames.length).fill(undefined))
  const now = new Map<string, Box>()
  s.frames.forEach((f, i) => {
    if (s.delta !== true) now.clear()
    for (const id of f.gone ?? []) now.delete(id)
    for (const [id, b] of Object.entries(f.boxes ?? {})) now.set(id, b)
    for (const [id, b] of now) {
      const series = out.get(id)
      if (series !== undefined) series[i] = b
    }
  })
  return out
}

/** Every flag in one action's samples. */
export function analyzeMotion(
  s: MotionSamples,
  opts: AnalyzeOptions = {}
): MotionFlag[] {
  const jump = opts.jumpPx ?? 8
  const v = s.viewport
  const flags: MotionFlag[] = []
  const ts = s.frames.map(f => Math.round(f.t))
  const all = seriesOf(s)
  // A track whose element changed its text or name at full strength in one
  // frame, by the track it replaced: the frame it was replaced in.
  const swaps = new Map<string, number>()
  for (const [id, track] of Object.entries(s.tracks)) {
    const was = track.swapOf === undefined ? undefined : all.get(track.swapOf)
    const now = all.get(id) ?? []
    const i = now.findIndex(b => b !== undefined)
    if (
      was !== undefined &&
      i > 0 &&
      full(was[i - 1], v) &&
      was[i] === undefined &&
      full(now[i], v)
    )
      swaps.set(track.swapOf!, i)
  }
  for (const [id, track] of Object.entries(s.tracks)) {
    const series = all.get(id)!
    const present = series.flatMap((b, i) => (b !== undefined ? [i] : []))
    if (present.length === 0) continue
    // A frame index from `present` or a run of drawn frames: its box is there.
    const box = (k: number): Box => series[k]!
    const first = box(present[0])
    const last = box(present[present.length - 1])
    const name = track.label

    // Appearing or leaving whole, at full strength, between two frames.
    let fadedIn = 0
    const peak = Math.max(...present.map(k => area(box(k))))
    // Frame i's box goes on with frames, after it (step 1) or before it
    // (step -1), within the frames a slow animation may hold: drawn at under
    // half its largest size and larger in one of them (a scale from or to
    // zero), or partly past the viewport and moved in one of them (a slide on
    // or off at the edge). The size and jump checks judge those frames.
    const continues = (i: number, step: 1 | -1): boolean => {
      const x = series[i]
      if (x === undefined) return false
      const small = area(x) > 0 && area(x) < peak / 2
      const edge = inViewShare(x, v) < 0.9
      for (let k = i + step, n = 0; n <= HOLD; k += step, n++) {
        const y = series[k]
        if (y === undefined) return false
        if (small && area(y) > area(x)) return true
        if (edge && Math.abs(x[0] - y[0]) + Math.abs(x[1] - y[1]) > jump)
          return true
      }
      return false
    }
    // Whether it fades behind an edge that hides it whole: part transparent in
    // more than one of the unbroken run of hidden frames from frame k on, or
    // back from it (step -1).
    const fadesHidden = (k: number, step: 1 | -1): boolean => {
      let faint = 0
      for (; series[k]?.[5] === 0; k += step)
        if (box(k)[4] > GONE && box(k)[4] < 1) faint++
      return faint > 1
    }
    for (let i = 1; i < series.length; i++) {
      const a = series[i - 1]
      const b = series[i]
      // Drawn but off the viewport or clipped, and moving into view: a move, which the jump checks judge.
      const hidden = (x: Box | undefined, y: Box | undefined): boolean =>
        x !== undefined &&
        y !== undefined &&
        x[4] > GONE &&
        (x[5] === 0 || !inViewport(x, v)) &&
        Math.abs(x[0] - y[0]) + Math.abs(x[1] - y[1]) > jump
      const wasOff = hidden(a, b)
      // Frames further apart than SLOW_MS, one of them mid-fade: the rest of
      // the fade fell between them, drawn by a page too busy to be sampled.
      const between = (x: Box | undefined): boolean =>
        s.frames[i].t - s.frames[i - 1].t > SLOW_MS &&
        x !== undefined &&
        x[4] > 0 &&
        x[4] < 1
      // Already fading in with frames behind the edge of a box growing over
      // it, which now uncovers it: it enters with the box.
      // With Reduce Motion no edge grows or shrinks, so none excuses this.
      const uncovered = opts.reducedMotion !== true && fadesHidden(i - 1, -1)
      // Mounted (or drawn from zero size) since the frame before: whole by
      // what of it the viewport holds. It enters with frames when it then
      // grows from small, or slides on from the edge.
      const mounted = absent(a)
      const entering = mounted && continues(i, 1)
      const swapped =
        track.swapOf !== undefined && swaps.get(track.swapOf) === i
      if (swapped) {
        const was = s.tracks[track.swapOf!]
        // The same words under another name (a text on its way out gives up
        // its test id): nothing drawn has changed.
        if (words(was) === undefined || words(was) !== words(track))
          flags.push({
            kind: 'swap',
            elements: [was.label, name],
            tracks: [track.swapOf!, id],
            frames: [i - 1, i],
            times: [ts[i - 1], ts[i]],
            detail: `"${shown(was)}" became "${shown(track)}" at full opacity in one frame`
          })
      } else if (
        !seen(a, v) &&
        (mounted ? wholeInView(b, v) : full(b, v)) &&
        !wasOff &&
        !uncovered &&
        !between(a) &&
        !entering
      ) {
        flags.push({
          kind: 'pop-in',
          elements: [name],
          tracks: [id],
          frames: [i - 1, i],
          times: [ts[i - 1], ts[i]],
          detail: `${name} appeared at full opacity in one frame`
        })
      } else if (!seen(a, v) && seen(b, v)) fadedIn = i
      // Whole, then wholly cut by what holds it in the next frame, far from
      // where it stood and with no move before: put elsewhere, not slid off
      // with what moves beside it (a tab's page, past the edge it stood at),
      // nor covered as the edge of what holds it passes over it.
      const cut =
        full(a, v) &&
        b?.[5] === 0 &&
        inViewport(b, v) &&
        Math.abs(b[0] - a[0]) + Math.abs(b[1] - a[1]) > 40 + a[3] &&
        (series[i - 2] === undefined ||
          Math.abs(a[0] - series[i - 2]![0]) +
            Math.abs(a[1] - series[i - 2]![1]) <=
            0.5) &&
        ![...all.values()].some(other => {
          const c = other[i - 1]
          const d = other[i]
          return (
            seen(c, v) &&
            seen(d, v) &&
            Math.abs(d[0] - c[0] - (b[0] - a[0])) <= 1 &&
            Math.abs(d[1] - c[1] - (b[1] - a[1])) <= 1
          )
        })
      const goesOff = hidden(b, a) && !cut
      // The mirror of `uncovered`: a box shrinking over it covers it, and it
      // goes on fading out with frames behind that box's edge. Not one put
      // elsewhere.
      const covered = opts.reducedMotion !== true && !cut && fadesHidden(i, 1)
      // Unmounted (or drawn at zero size) now: the mirror of `mounted`.
      const unmounted = absent(b)
      const leaving = unmounted && continues(i - 1, -1)
      // A swap is flagged once, on the track that replaced this one.
      if (
        (unmounted ? wholeInView(a, v) : full(a, v)) &&
        !seen(b, v) &&
        !goesOff &&
        !covered &&
        !between(b) &&
        !leaving &&
        swaps.get(id) !== i
      ) {
        const kind = opts.entered?.has(name) === true ? 'exit-snap' : 'pop-out'
        flags.push({
          kind,
          elements: [name],
          tracks: [id],
          frames: [i - 1, i],
          times: [ts[i - 1], ts[i]],
          detail:
            kind === 'exit-snap'
              ? `${name} left in one frame, though its enter had frames`
              : `${name} left at full opacity in one frame`
        })
      }
    }
    if (fadedIn > 0 && opts.entered !== undefined) opts.entered.add(name)

    let backwards = false
    for (const edge of EDGES) {
      const start = edgeOf(first, edge)
      const end = edgeOf(last, edge)
      // Moving away from where it ends, past where it started (a curve run backwards).
      if (Math.abs(end - start) > jump) {
        const dir = Math.sign(end - start)
        const i = present.find(
          k =>
            (start - edgeOf(box(k), edge)) * dir > jump &&
            // A place it takes while nobody can see it there is no move.
            !undrawn(box(k), v) &&
            (seen(series[k], v) || seen(first, v))
        )
        if (i !== undefined) {
          const at = edgeOf(box(i), edge)
          if (!backwards)
            flags.push({
              kind: 'backwards',
              elements: [name],
              tracks: [id],
              frames: [i],
              times: [ts[i]],
              edge,
              from: round(start),
              to: round(at),
              px: round(Math.abs(at - start)),
              detail: `${name}'s ${edge} went ${round(Math.abs(at - start))} px the wrong way (${round(start)} → ${round(at)}, ending at ${round(end)})`
            })
          backwards = true
          continue
        }
      }
      for (let i = 1; i < series.length; i++) {
        const a = series[i - 1]
        const b = series[i]
        if (a === undefined || b === undefined || !(seen(a, v) || seen(b, v)))
          continue
        // Drawn at no opacity in either frame, no jump shows: a body that
        // moves once it has faded out (its pop-in or pop-out is checked apart).
        // By the stricter rule its caller says how faint is unseen: one that
        // is half there in the frame it is laid out anew was seen to jump.
        const unseen = a[4] <= GONE || b[4] <= GONE
        if (unseen && opts.easing === undefined) continue
        const d = edgeOf(b, edge) - edgeOf(a, edge)
        if (Math.abs(d) <= jump) continue
        const step = (k: number): number | undefined => {
          const p = series[k - 1]
          const q = series[k]
          return p !== undefined && q !== undefined
            ? edgeOf(q, edge) - edgeOf(p, edge)
            : undefined
        }
        const same = (x: number | undefined): boolean =>
          x !== undefined && Math.abs(x) > 0.5 && Math.sign(x) === Math.sign(d)
        // The nearest step that moved, before or after this one, past up to
        // HOLD repeated positions: a move drawn slower than the sampler.
        const near = (dir: 1 | -1): boolean => {
          for (let k = i + dir, n = 0; n <= HOLD; k += dir, n++) {
            const x = step(k)
            if (x === undefined) return false
            if (Math.abs(x) > 0.5) return same(x)
          }
          return false
        }
        // A scale moves every edge while what holds it may move as well: its
        // size alone says how far on it is.
        const grew = (k: number, size: 2 | 3): number =>
          (series[k]?.[size] ?? 0) - (series[k - 1]?.[size] ?? 0)
        // One laid out again takes its new size in one step.
        const scales =
          Math.abs(grew(i, 2)) > 0.5 &&
          Math.abs(grew(i, 3)) > 0.5 &&
          [i - 1, i + 1].some(
            k =>
              series[k] !== undefined &&
              series[k - 1] !== undefined &&
              Math.sign(grew(k, 2)) === Math.sign(grew(i, 2))
          )
        // How much of the whole move this step was, and the time since it was
        // last drawn anew (moved, either way, or mounted): the steps the same
        // way on either side of it, past as many repeated positions.
        const shareOf = (): { share: number; ms: number } => {
          const by = (k: number): number | undefined => {
            if (!scales) return step(k)
            const [p, q] = [series[k - 1], series[k]]
            return p === undefined || q === undefined ? undefined : q[2] - p[2]
          }
          const own = by(i)!
          let whole = Math.abs(own)
          let since: number | undefined
          let turned = false
          const before: number[] = []
          for (const dir of [-1, 1] as const)
            for (let k = i + dir, still = 0; still <= HOLD; k += dir) {
              const x = by(k)
              if (x === undefined) {
                // Mounted then, unless the samples begin there.
                if (dir === -1 && k > 0 && series[k] !== undefined) since ??= k
                break
              }
              if (Math.abs(x) <= 0.5) {
                still++
                continue
              }
              if (dir === -1) since ??= k
              if (Math.sign(x) !== Math.sign(own)) {
                turned = dir === 1
                break
              }
              whole += Math.abs(x)
              if (dir === -1) before.push(Math.abs(x))
              still = 0
            }
          const [from, to] = [s.frames[since ?? i - 1], s.frames[i]]
          const ms =
            from.began !== undefined && to.began !== undefined
              ? to.began - from.began
              : to.t - from.t
          // Two frames are a refresh apart, however close they were sampled.
          return {
            // Turned back before it was there, how far it was to go is not
            // known.
            share: turned ? 0 : Math.abs(own) / whole,
            // A page can lose one frame as a motion begins, before it first
            // draws it or right after: a first step that is up to 71% of its
            // way passes for that, and so does a second one, after a first
            // that had barely begun.
            ms:
              Math.max(ms, REFRESH_MS) +
              (since === undefined ||
              (before.length === 1 && before[0] <= whole * BEGUN)
                ? REFRESH_MS
                : 0)
          }
        }
        let share: number | undefined
        if (near(-1) || near(1)) {
          if (opts.easing === undefined) continue
          const part = shareOf()
          if (part.share <= opts.easing(part.ms, scales) + SHARE_SLACK) continue
          share = part.share
        }
        // With Reduce Motion a move is expected inside a cross-fade, while faded.
        if (opts.reducedMotion === true && (a[4] < OPAQUE || b[4] < OPAQUE))
          continue
        flags.push({
          kind: 'snap',
          elements: [name],
          tracks: [id],
          frames: [i - 1, i],
          times: [ts[i - 1], ts[i]],
          edge,
          from: round(edgeOf(a, edge)),
          to: round(edgeOf(b, edge)),
          px: round(Math.abs(d)),
          ...(share === undefined ? {} : { share }),
          detail: `${name}'s ${edge} jumped ${round(Math.abs(d))} px in one frame${partOf(share)}`
        })
      }
    }

    // A text leaf drawn at a size outside the run from its size before to its
    // size after: squashed or stretched. A leaf stretched by its container
    // passes through the sizes between.
    if (track.text) {
      for (const k of [2, 3] as const) {
        const lo = Math.min(first[k], last[k])
        const hi = Math.max(first[k], last[k])
        const i = present.find(j => {
          const b = box(j)
          return seen(b, v) && (b[k] < lo - jump || b[k] > hi + jump)
        })
        if (i === undefined) continue
        const dim = k === 2 ? 'width' : 'height'
        flags.push({
          kind: 'distort',
          elements: [name],
          tracks: [id],
          frames: [i],
          times: [ts[i]],
          edge: dim,
          from: round(first[k]),
          to: round(box(i)[k]),
          px: round(Math.abs(box(i)[k] - first[k])),
          detail: `${name} drawn ${round(box(i)[k])} px in ${dim}, settled at ${round(first[k])} before and ${round(last[k])} after`
        })
      }
    }

    // With Reduce Motion, a move at full strength is a slide where a cross-fade
    // belongs. A slide drawn slower than the sampler repeats positions, so up
    // to HOLD unchanged frames between two moves keep it one run.
    if (opts.reducedMotion === true) {
      for (const edge of ['top', 'left'] as const) {
        // The run's first frame, then each frame in which the edge moved.
        let run: number[] = []
        let still = 0
        // Flags the run when it is a slide; true once it has flagged one.
        const slid = (): boolean => {
          const moved =
            run.length >= 3
              ? Math.abs(
                  edgeOf(box(run[run.length - 1]), edge) -
                    edgeOf(box(run[0]), edge)
                )
              : 0
          if (moved <= 40) return false
          const frames = run[run.length - 1] - run[0] + 1
          flags.push({
            kind: 'reduced-slide',
            elements: [name],
            tracks: [id],
            frames: [run[0], run[run.length - 1]],
            times: [ts[run[0]], ts[run[run.length - 1]]],
            edge,
            px: round(moved),
            detail: `${name} slid ${round(moved)} px at full opacity over ${frames} frames with Reduce Motion on`
          })
          return true
        }
        let flagged = false
        for (let i = 0; i < series.length; i++) {
          const b = series[i]
          const on = full(b, v)
          if (on && run.length > 0) {
            if (edgeOf(b, edge) !== edgeOf(box(i - 1), edge)) {
              run.push(i)
              still = 0
              continue
            }
            if (++still <= HOLD) continue
          }
          if ((flagged = slid())) break
          run = on ? [i] : []
          still = 0
        }
        // The run still open at the last frame.
        if (!flagged) slid()
      }
    }
  }
  const ignored = (label: string): boolean =>
    (opts.ignore ?? []).some(p =>
      typeof p === 'string' ? p === label : p.test(label)
    )
  return groupFlags(flags).filter(f => !f.elements.every(ignored))
}

/** A jump that eases what was left of its move, in words. */
const partOf = (share: number | undefined): string =>
  share === undefined ? '' : `, ${Math.round(share * 100)}% of its whole move`

/** One flag for elements that jumped the same way in the same frame (a scroll or a section's jump). */
function groupFlags(flags: MotionFlag[]): MotionFlag[] {
  const out: MotionFlag[] = []
  const byKey = new Map<string, MotionFlag>()
  for (const f of flags) {
    if (f.kind !== 'snap' || f.from === undefined || f.to === undefined) {
      out.push(f)
      continue
    }
    const key = `${f.frames.join(',')}:${f.edge === 'left' || f.edge === 'right' ? 'x' : 'y'}:${Math.round(f.to - f.from)}`
    const g = byKey.get(key)
    if (g === undefined) {
      const copy = {
        ...f,
        elements: [...f.elements],
        tracks: [...f.tracks]
      }
      byKey.set(key, copy)
      out.push(copy)
      continue
    }
    if (!g.elements.includes(f.elements[0])) g.elements.push(f.elements[0])
    if (!g.tracks.includes(f.tracks[0])) g.tracks.push(f.tracks[0])
  }
  for (const g of byKey.values()) {
    if (g.elements.length > 1) {
      const names =
        g.elements.slice(0, 5).join(', ') +
        (g.elements.length > 5 ? ` and ${g.elements.length - 5} more` : '')
      g.detail = `${g.elements.length} elements (${names}) jumped ${g.px} px together in one frame${partOf(g.share)} (${g.from} → ${g.to})`
    }
  }
  return out
}

/**
 * The page's sampler: installed with `evaluate`, it records every named
 * element (a text leaf, a test id, an accessible name, a role) on each
 * animation frame until `__motion.stop()`. Each frame holds only the boxes
 * that changed since the frame before, and the tracks that left. An element
 * whose text or name changes starts a new track that replaces its old one.
 */
export const SAMPLER = `(() => {
  // A sampler left running by an earlier check (one whose action threw) stops first.
  if (window.__motion && window.__motion.halt) window.__motion.halt()
  const ROLES = new Set(['button', 'switch', 'checkbox', 'heading', 'dialog', 'link', 'progressbar', 'img', 'alert', 'tab'])
  const ids = new WeakMap()
  const tracks = {}
  const frames = []
  let next = 0, running = true, lastChange = performance.now()
  // Every track's box in the last frame; the next frame is whole when fresh is set.
  let prev = {}, fresh = true
  // [label, a text leaf, a named element's own text]: the label keeps a
  // track's identity, and a change of either text replaces the track.
  const labelOf = el => {
    const own = Array.from(el.childNodes).filter(n => n.nodeType === 3).map(n => n.textContent).join('').replace(/\\s+/g, ' ').trim().slice(0, 80)
    const leaf = own !== '' && el.children.length === 0
    const named = el.getAttribute('data-testid') || el.getAttribute('aria-label')
    const role = el.getAttribute('role')
    if (named) return [named.slice(0, 80), leaf, own]
    if (own) return [own, leaf, '']
    if (role && ROLES.has(role)) return ['[' + role + ']', false, '']
    return null
  }
  const keyOf = (label, content) => label + '\\n' + (content || '')
  // Each element's label, read again once its text, children or naming attributes change.
  const labels = new WeakMap()
  const forget = records => {
    for (const r of records) {
      const el = r.target.nodeType === 1 ? r.target : r.target.parentElement
      if (el) labels.delete(el)
    }
  }
  const observer = new MutationObserver(forget)
  observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['data-testid', 'aria-label', 'role'] })
  const sample = started => {
    forget(observer.takeRecords())
    const began = performance.now()
    const vw = innerWidth, vh = innerHeight
    const opacity = new Map(), clip = new Map(), styles = new Map()
    const styleOf = el => {
      let s = styles.get(el)
      if (!s) { s = getComputedStyle(el); styles.set(el, s) }
      return s
    }
    const opacityOf = el => {
      if (!el || el === document.documentElement) return 1
      if (opacity.has(el)) return opacity.get(el)
      const s = styleOf(el)
      const o = (s.visibility === 'hidden' ? 0 : Number(s.opacity)) * opacityOf(el.parentElement)
      opacity.set(el, o)
      return o
    }
    // Whether an element is the containing block of its fixed descendants.
    const holdsFixed = s => s.transform !== 'none' || s.perspective !== 'none' || s.filter !== 'none' || /paint|layout|strict|content/.test(s.contain || '')
    // The rectangle the viewport and the overflow-clipping ancestors on its
    // containing block chain leave an element's descendants: a fixed element
    // starts from the viewport, or from the transformed ancestor that holds it.
    const clipOf = el => {
      if (!el || el === document.documentElement || el === document.body) return [0, 0, vw, vh]
      if (clip.has(el)) return clip.get(el)
      const s = styleOf(el)
      let c
      if (s.position === 'fixed') {
        let holder = el.parentElement
        while (holder && holder !== document.body && holder !== document.documentElement && !holdsFixed(styleOf(holder))) holder = holder.parentElement
        c = clipOf(holder)
      } else c = clipOf(el.parentElement)
      if (s.overflow !== 'visible' || s.overflowX !== 'visible' || s.overflowY !== 'visible') {
        const r = el.getBoundingClientRect()
        c = [Math.max(c[0], r.left), Math.max(c[1], r.top), Math.min(c[2], r.right), Math.min(c[3], r.bottom)]
      }
      clip.set(el, c)
      return c
    }
    const boxes = {}
    const seen = new Set()
    const unmatched = []
    for (const el of document.body.querySelectorAll('*')) {
      let named = labels.get(el)
      if (named === undefined) { named = labelOf(el); labels.set(el, named) }
      const id = ids.get(el)
      if (!named) { if (id !== undefined) ids.delete(el); continue }
      const r = el.getBoundingClientRect()
      // Not drawn (display: none): it comes back as a new track, judged as an entry.
      if (r.width === 0 && r.height === 0) { if (id !== undefined) ids.delete(el); continue }
      const c = clipOf(el)
      const w = Math.max(0, Math.min(c[2], r.right) - Math.max(c[0], r.left))
      const h = Math.max(0, Math.min(c[3], r.bottom) - Math.max(c[1], r.top))
      const box = [r.left, r.top, r.width, r.height, opacityOf(el), r.width * r.height ? (w * h) / (r.width * r.height) : 0].map(n => Math.round(n * 100) / 100)
      if (id === undefined) { unmatched.push([el, named, box]); continue }
      // Its text or name changed: a new track replaces the old one.
      if (tracks[id].label !== named[0] || (tracks[id].content || '') !== named[2]) { ids.delete(el); unmatched.push([el, named, box, id]); continue }
      seen.add(id)
      boxes[id] = box
    }
    if (unmatched.length) {
      // The last frame's tracks that are not on the page now, by label and
      // text: a new node takes the nearest such track (a leaving copy, a re-render).
      const leaving = new Map()
      for (const k in prev) {
        // Nothing of it showed as it left (faded out, past the viewport, or
        // clipped away): it is not what appears in view now, which is judged
        // as an arrival of its own.
        if (seen.has(k) || prev[k][4] === 0 || prev[k][5] === 0) continue
        const key = keyOf(tracks[k].label, tracks[k].content)
        const list = leaving.get(key)
        if (list) list.push(k)
        else leaving.set(key, [k])
      }
      for (const [el, named, box, was] of unmatched) {
        const list = leaving.get(keyOf(named[0], named[2])) || []
        let id, best = Infinity, at = -1
        for (let i = 0; i < list.length; i++) {
          const p = prev[list[i]]
          const d = Math.abs(p[0] - box[0]) + Math.abs(p[1] - box[1])
          if (d < best) { best = d; at = i }
        }
        if (at >= 0) { id = list[at]; list[at] = list[list.length - 1]; list.pop() }
        else {
          id = String(next++)
          tracks[id] = { label: named[0], text: named[1] }
          if (named[2]) tracks[id].content = named[2]
          if (was !== undefined) tracks[id].swapOf = was
        }
        ids.set(el, id)
        seen.add(id)
        boxes[id] = box
      }
    }
    // Only what changed since the last frame.
    const changed = {}, gone = []
    let moved = false
    for (const id in boxes) {
      const a = fresh ? undefined : prev[id], b = boxes[id]
      if (a === undefined || a.some((n, i) => n !== b[i])) { changed[id] = b; moved = true }
    }
    if (!fresh) for (const id in prev) if (!(id in boxes)) { gone.push(id); moved = true }
    prev = boxes
    fresh = false
    const now = performance.now()
    if (moved) lastChange = now
    const frame = { t: now, cost: Math.round(now - began) }
    if (Object.keys(changed).length) frame.boxes = changed
    if (gone.length) frame.gone = gone
    if (started !== undefined) frame.began = started
    frames.push(frame)
    // The viewport is read last so a resize during the frame still counts.
    window.__motion.viewport = { width: vw, height: vh }
  }
  const loop = started => { if (!running) return; sample(started); requestAnimationFrame(loop) }
  const halt = () => { running = false; observer.disconnect() }
  window.__motion = {
    tracks, viewport: { width: innerWidth, height: innerHeight },
    sample,
    quietFor: () => performance.now() - lastChange,
    // Drops the frames so far and samples the page whole: the frame before the action.
    reset: () => { frames.length = 0; fresh = true; sample() },
    halt,
    stop: () => { sample(); halt(); return { frames, tracks, viewport: window.__motion.viewport, delta: true } }
  }
  requestAnimationFrame(loop)
})()`

/**
 * What `checkMotion` needs of a puppeteer page, so a unit test can stand in
 * for one. Puppeteer's `Page` is one as it is: its CDP session types each
 * event's handler and each command's parameters by name, so the session
 * here names the one event and the three commands it uses.
 */
export interface MotionPage {
  evaluate: (script: string) => Promise<unknown>
  createCDPSession?: () => Promise<CdpLike>
  browser?: () => { newPage: () => Promise<StripPage> }
}

export interface ScreencastFrame {
  data: string
  sessionId: number
  metadata: { timestamp?: number }
}

interface CdpLike {
  on: (
    event: 'Page.screencastFrame',
    cb: (e: ScreencastFrame) => void
  ) => unknown
  send: (
    method:
      | 'Page.startScreencast'
      | 'Page.stopScreencast'
      | 'Page.screencastFrameAck',
    params?:
      | {
          format: 'jpeg'
          quality: number
          maxWidth: number
          everyNthFrame: number
        }
      | { sessionId: number }
  ) => Promise<unknown>
  detach: () => Promise<unknown>
}

interface StripPage {
  setContent: (html: string) => Promise<unknown>
  screenshot: (opts: { path: string; fullPage: boolean }) => Promise<unknown>
  close: () => Promise<unknown>
}

export interface CheckOptions extends AnalyzeOptions {
  /** Where the report and its frame strips go. */
  dir: string
  /**
   * Settled once nothing sampled changed for this long (ms): before the
   * action, so the first frame is where everything rests, and after it,
   * counted from when the action returned at the earliest.
   */
  quietMs?: number
  /** Gives up waiting to settle, before the action and after it, after this long (ms). */
  maxMs?: number
  /** Keep screencast frames and draw a strip for each flag (default true). */
  strip?: boolean
  /** Throw a MotionError when anything is flagged (default false). */
  strict?: boolean
  /**
   * Draw the strip for a clean check too, from frames spread over the change
   * (`spreadFrames`), as proof of the motion; a flagged check keeps the frames
   * around its flags.
   */
  stripAlways?: boolean
}

export interface MotionReport {
  label: string
  reducedMotion: boolean
  frames: number
  /** Milliseconds between frames: the median and the longest. */
  frameMs: { median: number; max: number }
  flags: MotionFlag[]
  report: string
  /** The action's time on the page's clock (`performance.now()`), which frames are timed from. */
  startedAt: number
  strip?: string
  /** Why the strip could not be drawn. */
  stripError?: string
  /**
   * Whether the page went still within `maxMs`, before the action (so the
   * first frame is where things rest) and after it (so the last one is).
   * When either is false, the flags that measure from those frames
   * (`backwards`, `distort`) may be wrong.
   */
  settled: { before: boolean; after: boolean }
  /**
   * Whether anything sampled changed after the frame before the action. When
   * false, the state change the label names was never sampled (it started
   * after the page settled, or never), and no flags mean nothing.
   */
  changed: boolean
}

export class MotionError extends Error {
  constructor(readonly report: MotionReport) {
    super(
      `motion check "${report.label}": ${report.flags.length} flag(s): ${report.flags.map(f => f.detail).join('; ')} (report ${report.report})`
    )
  }
}

const sleep = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

export function fileSafe(label: string): string {
  const name = label
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80)
  return name === '' ? 'motion' : name
}

/** A report name in `dir` no earlier check has written: the label's, numbered when taken. */
function freeName(dir: string, label: string): string {
  const base = fileSafe(label)
  let name = base
  for (let n = 2; existsSync(join(dir, `${name}.json`)); n++)
    name = `${base}-${n}`
  return name
}

/**
 * Waits until nothing sampled has changed for `quietMs`, counting from
 * `from` at the earliest (true), or until `maxMs` from `from` has passed
 * (false: the page never went still).
 */
async function settle(
  page: MotionPage,
  quietMs: number,
  maxMs: number,
  from: number
): Promise<boolean> {
  while (Date.now() - from < maxMs) {
    await sleep(50)
    const quiet = (await page.evaluate('window.__motion.quietFor()')) as number
    if (quiet >= quietMs && Date.now() - from >= quietMs) return true
  }
  return false
}

/**
 * Records the page around `act`: the screencast (when `cdp` is given) and
 * the sampler, settled before the action and after it. However it ends, the
 * screencast stops, and a sampler left by a throw is halted, so a failed
 * step leaves nothing running on the page for the next one.
 */
async function record(
  page: MotionPage,
  act: () => Promise<unknown>,
  quietMs: number,
  maxMs: number,
  cdp: CdpLike | undefined
): Promise<{
  raw: MotionSamples
  at: number
  wallAt: number
  settled: MotionReport['settled']
}> {
  try {
    await cdp?.send('Page.startScreencast', {
      format: 'jpeg',
      quality: 70,
      maxWidth: 480,
      everyNthFrame: 1
    })
    await page.evaluate(SAMPLER)
    // What the page load, setup or prepare set moving settles first, so the
    // first sampled frame is where everything rests before the action.
    const before = await settle(page, quietMs, maxMs, Date.now())
    await page.evaluate('window.__motion.reset()')
    // The action's time on the page's clock and on the wall clock (the screencast's).
    const at = (await page.evaluate('performance.now()')) as number
    const wallAt = Date.now()
    await act()
    const after = await settle(page, quietMs, maxMs, Date.now())
    const raw = (await page.evaluate('window.__motion.stop()')) as MotionSamples
    return { raw, at, wallAt, settled: { before, after } }
  } catch (error) {
    await page
      .evaluate('window.__motion && window.__motion.halt()')
      .catch(() => undefined)
    throw error
  } finally {
    if (cdp !== undefined) {
      await cdp.send('Page.stopScreencast').catch(() => undefined)
      await cdp.detach().catch(() => undefined)
    }
  }
}

/**
 * Samples the page from just before `act` until it settles, analyzes the
 * frames and writes `<dir>/<label>.json` (and a frame strip when flagged).
 * Whether `act` succeeds or throws, the sampler and the screencast stop.
 */
export async function checkMotion(
  page: MotionPage,
  label: string,
  act: () => Promise<unknown>,
  opts: CheckOptions
): Promise<MotionReport> {
  const quietMs = opts.quietMs ?? 600
  const maxMs = opts.maxMs ?? 6000
  mkdirSync(opts.dir, { recursive: true })
  const shots: Array<{ t: number; data: string }> = []
  let cdp: CdpLike | undefined
  if (opts.strip !== false && page.createCDPSession !== undefined) {
    cdp = await page.createCDPSession()
    cdp.on('Page.screencastFrame', e => {
      shots.push({ t: (e.metadata.timestamp ?? 0) * 1000, data: e.data })
      cdp
        ?.send('Page.screencastFrameAck', { sessionId: e.sessionId })
        .catch(() => undefined)
    })
  }
  const { raw, at, wallAt, settled } = await record(
    page,
    act,
    quietMs,
    maxMs,
    cdp
  )
  const samples: MotionSamples = {
    ...raw,
    frames: raw.frames.map(f => ({ ...f, t: f.t - at }))
  }
  const flags = analyzeMotion(samples, opts)
  const changed = changedAfterFirst(samples)
  const gaps = samples.frames
    .slice(1)
    .map((f, i) => f.t - samples.frames[i].t)
    .sort((a, b) => a - b)
  const name = freeName(opts.dir, label)
  const report: MotionReport = {
    label,
    reducedMotion: Boolean(opts.reducedMotion),
    frames: samples.frames.length,
    frameMs: {
      median: round(gaps[Math.floor(gaps.length / 2)] ?? 0),
      max: round(gaps[gaps.length - 1] ?? 0)
    },
    flags,
    report: join(opts.dir, `${name}.json`),
    startedAt: at,
    settled,
    changed
  }
  const drawn = flags.length > 0 || opts.stripAlways === true
  if (drawn && shots.length > 0 && page.browser !== undefined) {
    report.strip = join(opts.dir, `${name}-strip.png`)
    await drawStrip(
      page.browser(),
      report.strip,
      flags.length > 0
        ? stripFrames(shots, wallAt, flags)
        : spreadFrames(shots, wallAt),
      label
    ).catch((error: unknown) => {
      report.strip = undefined
      report.stripError = error instanceof Error ? error.message : String(error)
    })
  }
  // One line: the frames hold only what changed, and stay compact on disk.
  writeFileSync(report.report, JSON.stringify({ ...report, samples }) + '\n')
  if (opts.strict === true && flags.length > 0) throw new MotionError(report)
  return report
}

/** Whether any track's box differs from the first frame in a later one, or it came or went. */
export function changedAfterFirst(s: MotionSamples): boolean {
  for (const series of seriesOf(s).values()) {
    const a = series[0]
    for (const b of series.slice(1))
      if (
        a === undefined || b === undefined
          ? a !== b
          : a.some((n, i) => n !== b[i])
      )
        return true
  }
  return false
}

/** The screencast frames around each flag: the one before it, and the two after. */
export function stripFrames(
  shots: Array<{ t: number; data: string }>,
  wallAt: number,
  flags: MotionFlag[],
  limit = 8
): Array<{ ms: number; data: string }> {
  const rel = shots.map(s => ({ ms: Math.round(s.t - wallAt), data: s.data }))
  const keep = new Set<number>()
  for (const f of flags) {
    const t = f.times[0]
    const after = rel.findIndex(s => s.ms > t)
    const i = after === -1 ? rel.length - 1 : after
    for (const k of [i - 1, i, i + 1]) if (k >= 0 && k < rel.length) keep.add(k)
    if (keep.size >= limit) break
  }
  return [...keep]
    .sort((a, b) => a - b)
    .slice(0, limit)
    .map(k => rel[k])
}

/**
 * Up to `limit` screencast frames spread evenly from the last one before the
 * action to the last one taken: a clean change's strip, its start, its
 * frames in motion and where it rests.
 */
export function spreadFrames(
  shots: Array<{ t: number; data: string }>,
  wallAt: number,
  limit = 8
): Array<{ ms: number; data: string }> {
  const rel = shots.map(s => ({ ms: Math.round(s.t - wallAt), data: s.data }))
  const before = rel.findIndex(s => s.ms > 0)
  const first = before <= 0 ? 0 : before - 1
  const span = rel.slice(first)
  if (span.length <= limit) return span
  const picked = new Set<number>()
  for (let i = 0; i < limit; i++)
    picked.add(Math.round((i * (span.length - 1)) / (limit - 1)))
  return [...picked].sort((a, b) => a - b).map(i => span[i])
}

async function drawStrip(
  browser: { newPage: () => Promise<StripPage> },
  file: string,
  frames: Array<{ ms: number; data: string }>,
  label: string
): Promise<void> {
  const page = await browser.newPage()
  try {
    const cells = frames
      .map(
        f =>
          `<figure><img src="data:image/jpeg;base64,${f.data}"><figcaption>${f.ms} ms</figcaption></figure>`
      )
      .join('')
    const esc = label.replace(/[<&]/g, c => (c === '<' ? '&lt;' : '&amp;'))
    await page.setContent(
      `<html><body style="margin:0;font:12px sans-serif;background:#fff"><div style="padding:4px">${esc}</div><div style="display:flex;gap:4px;align-items:flex-start">${cells}</div><style>figure{margin:0}img{display:block;max-width:240px;border:1px solid #888}</style></body></html>`
    )
    await page.screenshot({ path: file, fullPage: true })
  } finally {
    await page.close().catch(() => undefined)
  }
}
