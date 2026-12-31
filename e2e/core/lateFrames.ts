import { readFileSync } from 'node:fs'

import {
  type Box,
  edgeOf,
  full,
  GONE,
  HOLD,
  type MotionFlag,
  type MotionReport,
  type MotionSamples,
  OPAQUE,
  seen,
  seriesOf
} from './motion'

/**
 * Which of a report's flags are snaps, and which are motions a busy browser
 * drew too few frames of. A fade can start and end between two frames, so
 * that what is flagged is judged by the frames there are around the late one.
 */

/** The display's time for a frame (ms), and the lost time that makes one late. */
const FRAME_MS = 1000 / 60
const LATE_MS = FRAME_MS / 2
/** The longest a fade across takes from gone to partly there (ms), a late frame included. */
const FADE_MS = 300
/** Two steps within this (px) are one move of two things. */
const SAME_PX = 0.5

type Series = Array<Box | undefined>

const partly = (b: Box | undefined): boolean =>
  b !== undefined && b[4] > 0 && b[4] < 1
const fading = (b: Box | undefined): boolean =>
  b !== undefined && b[4] > GONE && b[4] < OPAQUE

function overlap(a: Box | undefined, b: Box | undefined): boolean {
  return (
    a !== undefined &&
    b !== undefined &&
    a[0] < b[0] + b[2] &&
    b[0] < a[0] + a[2] &&
    a[1] < b[1] + b[3] &&
    b[1] < a[1] + a[3]
  )
}

/**
 * The flags that no frame explains:
 *
 * - What came or went in one frame was fading when that frame holds it
 *   partly there. In a late frame it was also when it stands in the page on
 *   both sides of the frame, and is seen partly there on its way back after
 *   it went, or on its way out before it came, or lies over what is itself
 *   fading in that frame: an old value and its new one. What was put in the page or taken out of it whole, or shows no
 *   fade at all, stays flagged, however late the frame.
 * - What jumped was easing when it is itself fading out, and what lies over
 *   it made the same step and then went on the same way: an old label, gone
 *   after one step with its new one. Solid content that moves stays flagged.
 *
 * A frame is read before the page draws its next, so that what one shows was
 * drawn at the one before: the two before a flagged frame tell if it is late.
 */
export function unexplained(
  flags: MotionFlag[],
  samples: MotionSamples
): MotionFlag[] {
  const { frames, tracks, viewport } = samples
  const all = seriesOf(samples)
  const named = (label: string): Series[] =>
    Object.keys(tracks)
      .filter(id => tracks[id].label === label)
      .map(id => all.get(id)!)
  const isLate = (at: number): boolean => {
    const from = Math.max(0, at - 2)
    return frames[at].t - frames[from].t >= (at - from) * FRAME_MS + LATE_MS
  }

  /** Whether the track came or went at `at`, as the flag says. */
  const popped = (one: Series, at: number, out: boolean): boolean => {
    const [on, off] = out ? [at - 1, at] : [at, at - 1]
    const there = one[on]
    return (
      !seen(one[off], viewport) &&
      (full(there, viewport) ||
        // Put in the page, or taken out of it, partly past the viewport.
        (one[off] === undefined && seen(there, viewport) && there[4] >= OPAQUE))
    )
  }
  /** Seen partly there on its way back, or on its way out before. */
  const fadesAcross = (one: Series, at: number, out: boolean): boolean =>
    one.some((box, k) => {
      const ms = out ? frames[k].t - frames[at].t : frames[at].t - frames[k].t
      return fading(box) && ms > 0 && ms <= FADE_MS
    })
  const stands = (one: Series, at: number): boolean =>
    one[at - 1] !== undefined && one[at] !== undefined
  const eased = (
    one: Series,
    at: number,
    out: boolean,
    late: boolean
  ): boolean =>
    partly(one[at - 1]) ||
    partly(one[at]) ||
    (late && stands(one, at) && fadesAcross(one, at, out))

  const explained = (flag: MotionFlag): boolean => {
    const at = flag.frames[flag.frames.length - 1]
    const late = isLate(at)
    if (flag.kind === 'pop-in' || flag.kind === 'pop-out') {
      const out = flag.kind === 'pop-out'
      return flag.elements.every(label => {
        const those = named(label).filter(one => popped(one, at, out))
        return (
          those.length > 0 &&
          those.every(
            one =>
              eased(one, at, out, late) ||
              (late &&
                stands(one, at) &&
                [...all.values()].some(
                  other =>
                    other !== one &&
                    popped(other, at, !out) &&
                    overlap(other[at], one[at]) &&
                    eased(other, at, !out, late)
                ))
          )
        )
      })
    }
    if (flag.kind !== 'snap' || flag.edge === undefined) return false
    const edge = flag.edge as Parameters<typeof edgeOf>[1]
    const step = (one: Series, k: number): number | undefined => {
      const [a, b] = [one[k - 1], one[k]]
      return a === undefined || b === undefined
        ? undefined
        : edgeOf(b, edge) - edgeOf(a, edge)
    }
    const px = flag.to! - flag.from!
    const same = (one: Series): boolean =>
      Math.abs((step(one, at) ?? NaN) - px) <= SAME_PX
    const goesOn = (one: Series): boolean =>
      Array.from({ length: HOLD + 1 }, (_, n) => step(one, at + 1 + n)).some(
        next =>
          next !== undefined &&
          Math.abs(next) > SAME_PX &&
          Math.sign(next) === Math.sign(px)
      )
    return flag.elements.every(label => {
      const those = named(label).filter(one => same(one) && !goesOn(one))
      return (
        those.length > 0 &&
        those.every(
          one =>
            fading(one[at - 1]) &&
            [...all.values()].some(
              other =>
                other !== one &&
                same(other) &&
                goesOn(other) &&
                overlap(other[at], one[at])
            )
        )
      )
    })
  }
  return flags.filter(flag => !explained(flag))
}

/** The flags of a report that no frame it holds explains (`unexplained`). */
export function snapsOf({ flags, report }: MotionReport): MotionFlag[] {
  if (flags.length === 0) return []
  const { samples } = JSON.parse(readFileSync(report, 'utf8')) as {
    samples: MotionSamples
  }
  return unexplained(flags, samples)
}
