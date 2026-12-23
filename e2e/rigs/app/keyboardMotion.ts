import { join } from 'node:path'

import type { GrayFrame } from '../../core/video'

/**
 * Whether something on a phone moved through the frames between two places
 * or jumped, read off maestro-d's recording of the device's own screen: a
 * horizontal edge (the top of Search's field) is followed down the
 * picture's centre column, frame by frame. The recording and the reading of
 * its frames are maestro-d's and the video layer's (`e2e/core/video.ts`);
 * this rig only follows the edge.
 */

/** One grayscale frame, row by row. */
export type Frame = GrayFrame

/**
 * Where an element at rest sits in the recording's picture: its top, in
 * the hierarchy's points, scaled from the screen's height in points to the
 * picture's in pixels.
 */
export function restRow(
  topPoints: number,
  screenPoints: number,
  picturePixels: number
): number {
  if (!(screenPoints > 0)) throw new Error('the screen has no height')
  const row = Math.round((topPoints * picturePixels) / screenPoints)
  return Math.min(Math.max(row, 1), picturePixels - 1)
}

/** The mean brightness of a row across the few columns at the centre. */
function rowLevel(frame: Frame, y: number, half = 3): number {
  const centre = Math.floor(frame.width / 2)
  let sum = 0
  for (let x = centre - half; x <= centre + half; x++)
    sum += frame.data[y * frame.width + x]
  return sum / (half * 2 + 1)
}

/** The frame rate the one-frame reach is reckoned at. */
const BASE_FPS = 30

/**
 * The rows the edge is searched between: from a little above its raised
 * place to a little below its rest, whichever way round they are. A list row
 * or a key's top outside them is never taken for the field's edge.
 */
export function bandOf(
  rest: number,
  raised: number,
  height: number
): [number, number] {
  const margin = Math.max(12, Math.round(height / 40))
  return [
    Math.max(1, Math.min(rest, raised) - margin),
    Math.min(height - 1, Math.max(rest, raised) + margin)
  ]
}

/**
 * Each decoded frame's time in seconds: ffprobe's own times when there is
 * one for every frame, else the frames spread evenly over the recording's
 * length (a decoder that holds the stream to its nominal rate repeats or
 * drops frames, so its count no longer matches the packets').
 */
export function timesOf(
  count: number,
  probed: number[],
  seconds: number
): { times: number[]; source: 'probe' | 'spread' } {
  if (probed.length === count) return { times: probed, source: 'probe' }
  const step = count > 0 ? seconds / count : 0
  return {
    times: Array.from({ length: count }, (_, i) => i * step),
    source: 'spread'
  }
}

/** How the edge search is bounded. */
export interface EdgeSearch {
  /** Rows the edge is searched between (`bandOf`); none searches the frame. */
  band?: [number, number]
  /** Each frame's time in seconds: its reach grows with its interval. */
  times?: number[]
  /** A fixed reach in rows a frame, for every frame. */
  reach?: number
  /**
   * The element's height in the picture's rows. Given, each frame is
   * searched for the element's own look at rest (its top edge and the rows
   * just inside its bottom, from the first frame) rather than for the
   * strongest edge, which is the keyboard's top whenever one shows.
   */
  height?: number
}

/**
 * How far an element's look may differ from the first frame's and still be
 * it: a mean of three grey levels a row. The element itself matches within
 * about one and a half; a plain page around it is five or more away.
 */
export const MATCH_LEVELS = 3

/** The rows either side of an edge its look is matched over. */
function lookRows(picture: number): number {
  return Math.max(4, Math.round(picture / 234))
}

/** The element's look with its top at `y`: its top edge, and its bottom. */
function lookAt(frame: Frame, y: number, height: number, k: number): number[] {
  const rows: number[] = []
  for (let r = y - k; r <= y + k; r++) rows.push(rowLevel(frame, r))
  for (let r = y + height - 2 * k; r < y + height; r++)
    rows.push(rowLevel(frame, r))
  return rows
}

/** How far `frame` with the element's top at `y` is from `look`. */
function lookDistance(
  frame: Frame,
  y: number,
  height: number,
  k: number,
  look: number[]
): number {
  const rows = lookAt(frame, y, height, k)
  let sum = 0
  for (let i = 0; i < rows.length; i++) sum += Math.abs(rows[i] - look[i])
  return sum / rows.length
}

/**
 * The element's top in each frame, matched by its look at rest: the closest
 * match within the frame's reach of where it was before, else the closest
 * anywhere in the band (an element that jumped), else where it was (an
 * element nowhere to be seen, such as one under the keyboard mid-way).
 */
function lookTopPerFrame(
  all: Frame[],
  start: number,
  height: number,
  reachOf: (frame: Frame, i: number) => number,
  band?: [number, number]
): number[] {
  const k = lookRows(all[0].height)
  const look = lookAt(all[0], start, height, k)
  const positions: number[] = []
  let last = start
  all.forEach((frame, i) => {
    const low = Math.max(k, band?.[0] ?? k)
    const high = Math.min(frame.height - height, band?.[1] ?? frame.height)
    const closest = (from: number, to: number): number | undefined => {
      let best: number | undefined
      let nearest = MATCH_LEVELS
      for (let y = from; y <= to; y++) {
        const distance = lookDistance(frame, y, height, k, look)
        if (distance <= nearest) {
          nearest = distance
          best = y
        }
      }
      return best
    }
    const near = reachOf(frame, i)
    const found =
      closest(Math.max(low, last - near), Math.min(high, last + near)) ??
      closest(low, high)
    if (found != null) last = found
    positions.push(last)
  })
  return positions
}

/**
 * The field's top edge in each frame. With the element's `height`, its own
 * look is matched (`lookTopPerFrame`). Without, the strongest change in
 * brightness down the centre column within a frame's reach of where it was
 * in the frame before, starting from its place at rest, and inside `band`
 * when one is given. A keyboard crosses a third of a phone's height in a
 * quarter second: eight frames at 30 a second, so a 30th of a second's reach
 * is a twelfth of the picture, and a frame that comes longer after the one
 * before (a recording at 12 a second, or one that skips still frames)
 * reaches that much further.
 */
export function fieldTopPerFrame(
  all: Frame[],
  start: number,
  search: EdgeSearch = {}
): number[] {
  const { band, times, reach, height } = search
  const reachOf = (frame: Frame, i: number): number => {
    const interval =
      times != null && i > 0 && i < times.length
        ? times[i] - times[i - 1]
        : 1 / BASE_FPS
    const scale = Math.max(1, interval * BASE_FPS)
    return (
      reach ??
      Math.min(
        frame.height,
        Math.round(Math.max(60, frame.height / 12) * scale)
      )
    )
  }
  if (
    height != null &&
    all.length > 0 &&
    start - lookRows(all[0].height) >= 0 &&
    start + height <= all[0].height &&
    height > 2 * lookRows(all[0].height)
  )
    return lookTopPerFrame(all, start, height, reachOf, band)
  const positions: number[] = []
  let last = start
  all.forEach((frame, i) => {
    const near = reachOf(frame, i)
    const low = Math.max(1, band?.[0] ?? 1)
    const high = Math.min(frame.height - 1, band?.[1] ?? frame.height - 1)
    let best = Math.min(Math.max(last, low), high)
    let strongest = -1
    const from = Math.max(low, last - near)
    const to = Math.min(high, last + near)
    for (let y = from; y <= to; y++) {
      const step = Math.abs(rowLevel(frame, y) - rowLevel(frame, y - 1))
      if (step > strongest) {
        strongest = step
        best = y
      }
    }
    positions.push(best)
    last = best
  })
  return positions
}

/**
 * The frame intervals' spread, for the proof log: the shortest and longest
 * gap between frames, in milliseconds.
 */
export function intervalsOf(times: number[]): { min: number; max: number } {
  if (times.length < 2) return { min: 0, max: 0 }
  let min = Infinity
  let max = 0
  for (let i = 1; i < times.length; i++) {
    const gap = (times[i] - times[i - 1]) * 1000
    min = Math.min(min, gap)
    max = Math.max(max, gap)
  }
  return { min: Math.round(min), max: Math.round(max) }
}

/** What one run of positions did between its two places. */
export interface Motion {
  rest: number
  raised: number
  /** The distinct places strictly between, with `tolerance` either side. */
  between: number[]
  animated: boolean
}

/**
 * Whether an edge moved from where it starts to the farthest place it
 * reaches and back, through at least `minimum` places between each way
 * (rather than one jump). `tolerance` absorbs the camera's own shimmer.
 */
export function motionOf(
  positions: number[],
  minimum = 3,
  tolerance = 2
): { up: Motion; down: Motion } {
  if (positions.length === 0) throw new Error('no frames to read')
  const rest = positions[0]
  const raised = positions.reduce((a, b) => (b < a ? b : a), rest)
  const peak = positions.indexOf(raised)
  const between = (run: number[]): number[] => [
    ...new Set(run.filter(y => y > raised + tolerance && y < rest - tolerance))
  ]
  const leg = (run: number[]): Motion => {
    const places = between(run)
    return { rest, raised, between: places, animated: places.length >= minimum }
  }
  return {
    up: leg(positions.slice(0, peak + 1)),
    down: leg(positions.slice(peak))
  }
}

/** The frames' file beside a run's other evidence. */
export function motionFile(runDir: string, name: string): string {
  return join(runDir, `${name}.mp4`)
}
