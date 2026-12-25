import { readFileSync } from 'node:fs'

import type { MaestroDevice } from '../core/maestro'
import {
  type Box,
  checkMotion,
  type MotionPage,
  type MotionSamples,
  seriesOf
} from '../core/motion'

/**
 * Whether the parts of a screen a change names move through frames, on a
 * browser that Mason leases: `checkMotion`'s samples, judged part by part.
 */

/** How one part changes, and what finds it: its test id, name or words. */
export interface Part {
  name: string | RegExp
  /**
   * It comes, it leaves, it is there throughout and changes place, size or
   * strength, or it is there throughout and never leaves its place.
   */
  how: 'in' | 'out' | 'moves' | 'stays'
}

/** What a part drew between where it began and where it came to rest. */
export interface Easing {
  /** How many different boxes or strengths it had on the way. */
  between: number
  /** The furthest it went past either end, in pixels. */
  past: number
  /** The furthest it was from where it began, in pixels. */
  moved: number
}

/** The frames a change must be drawn in, between its first and its last. */
const FRAMES = 2
/** The most a part may pass its place by, in pixels: boxes are read to a hundredth. */
const PAST = 1

const drawn = (
  box: Box | undefined,
  view: { width: number; height: number }
): box is Box =>
  box !== undefined &&
  box[4] > 0.02 &&
  box[5] > 0 &&
  box[2] * box[3] > 0 &&
  box[0] < view.width &&
  box[0] + box[2] > 0 &&
  box[1] < view.height &&
  box[1] + box[3] > 0

const matches = (name: string | RegExp, words: string | undefined): boolean =>
  words !== undefined &&
  (typeof name === 'string' ? words === name : name.test(words))

/** How far `values` go outside their first and last. */
function beyond(values: number[]): number {
  const ends = [values[0], values[values.length - 1]]
  return Math.max(
    0,
    Math.max(...values) - Math.max(...ends),
    Math.min(...ends) - Math.min(...values)
  )
}

/**
 * The boxes of each element `name` finds, frame by frame. An element whose
 * words change starts a new track; while they still match, it is one part.
 */
function seriesNamed(
  samples: MotionSamples,
  name: string | RegExp
): Array<Array<Box | undefined>> {
  const { tracks } = samples
  const series = seriesOf(samples)
  const found = (id: string): boolean =>
    id in tracks &&
    (matches(name, tracks[id].label) || matches(name, tracks[id].content))
  const ids = Object.keys(tracks).filter(found)
  const replaced = new Set(ids.map(id => tracks[id].swapOf))
  return ids
    .filter(id => !replaced.has(id))
    .map(last => {
      const boxes = [...series.get(last)!]
      let before = tracks[last].swapOf
      while (before !== undefined && found(before)) {
        series.get(before)!.forEach((box, frame) => {
          boxes[frame] ??= box
        })
        before = tracks[before].swapOf
      }
      return boxes
    })
}

/**
 * How `part` changed in `samples`, by the element of that name that changed
 * the most; undefined when no part of that name came, left or moved.
 */
export function easingOf(
  samples: MotionSamples,
  part: Part
): Easing | undefined {
  const view = samples.viewport
  let best: Easing | undefined
  for (const boxes of seriesNamed(samples, part.name)) {
    const there = boxes.filter(
      (box): box is Box => box !== undefined && box[2] * box[3] > 0
    )
    if (part.how === 'moves' || part.how === 'stays') {
      // On the page throughout, in the window or past its edge.
      if (there.length < boxes.length) continue
    } else {
      const first = drawn(boxes[0], view)
      const last = drawn(boxes[boxes.length - 1], view)
      if (part.how === 'in' ? first || !last : !first || last) continue
    }
    const states = new Set(
      there
        .filter(
          box =>
            part.how === 'moves' || part.how === 'stays' || drawn(box, view)
        )
        .map(([x, y, w, h, opacity]) =>
          [x, y, w, h]
            .map(Math.round)
            .concat(Math.round(opacity * 50))
            .join()
        )
    )
    // Its two ends are not on the way; a part that comes or leaves has one.
    const between = Math.max(0, states.size - (part.how === 'moves' ? 2 : 1))
    const past = Math.max(
      beyond(there.map(box => box[0])),
      beyond(there.map(box => box[1]))
    )
    const moved = Math.max(
      ...there.map(([x, y]) =>
        Math.max(Math.abs(x - there[0][0]), Math.abs(y - there[0][1]))
      )
    )
    if (best === undefined || between > best.between)
      best = { between, past, moved }
  }
  return best
}

/** What is wrong with how `parts` changed, a line each; nothing when all of them eased. */
export function easingProblems(
  samples: MotionSamples,
  parts: Part[]
): string[] {
  const said = {
    in: 'came in',
    out: 'left',
    moves: 'moved',
    stays: 'stayed'
  }
  return parts.flatMap(part => {
    const easing = easingOf(samples, part)
    const name = String(part.name)
    if (easing === undefined) return [`${name} never ${said[part.how]}`]
    if (part.how === 'stays')
      return easing.moved > PAST
        ? [`${name} moved ${Math.round(easing.moved)} px and was to stay`]
        : []
    return [
      ...(easing.between < FRAMES
        ? [`${name} ${said[part.how]} in ${easing.between} frames between`]
        : []),
      ...(easing.past > PAST
        ? [`${name} went ${Math.round(easing.past)} px past its place`]
        : [])
    ]
  })
}

/** What `checkMotion` needs of a page, of a Mason browser: each script is sent as source. */
export function motionPage(m: MaestroDevice): MotionPage {
  return {
    evaluate: async script => {
      const answer = (await m.evalBrowserScript({
        script: `const value = ${script}; return JSON.stringify({ value: value === undefined ? null : value })`
      })) as { data?: unknown }
      if (typeof answer.data !== 'string')
        throw new Error(`The page answered ${JSON.stringify(answer.data)}`)
      return (JSON.parse(answer.data) as { value: unknown }).value
    }
  }
}

/** Runs `act` and fails unless every one of `parts` eased; the frames go in `dir`. */
export async function eases(
  m: MaestroDevice,
  label: string,
  act: () => Promise<unknown>,
  parts: Part[],
  dir: string
): Promise<void> {
  const report = await checkMotion(motionPage(m), label, act, {
    dir,
    strip: false
  })
  const { samples } = JSON.parse(readFileSync(report.report, 'utf8')) as {
    samples: MotionSamples
  }
  const problems = easingProblems(samples, parts)
  console.log(
    `      ${label}: ${report.frames} frames, ${report.frameMs.median} ms each; ${problems.length === 0 ? 'eased' : problems.join('; ')}`
  )
  if (problems.length > 0) throw new Error(`${label}: ${problems.join('; ')}`)
}
