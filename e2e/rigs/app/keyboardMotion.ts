import { join } from 'node:path'

import type { GrayFrame } from '../../core/video'

/**
 * Whether something on a phone moved through the frames between two places
 * or jumped, read off maestro-d's recording of the device's own screen: a
 * horizontal edge (the top of Search's field) is followed down the
 * picture's centre column, frame by frame, or a row of a list is found in
 * every frame by its whole picture. The recording and the reading of its
 * frames are maestro-d's and the video layer's (`e2e/core/video.ts`); this
 * rig only follows what moves.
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

/**
 * The field's top edge in each frame: the strongest change in brightness
 * down the centre column within a twelfth of the picture's height (60 rows
 * at least) of where it was in the frame before, starting from its place at rest. A camera frame is 30 a second,
 * and a keyboard's animation a quarter of a second, so an edge that moves
 * moves no more than a few dozen rows from one frame to the next.
 */
export function fieldTopPerFrame(all: Frame[], start: number): number[] {
  const positions: number[] = []
  let last = start
  for (const frame of all) {
    // A keyboard crosses a third of a phone's height in a quarter second:
    // eight frames at 30 a second, so a frame's step is a twelfth of it.
    const near = Math.max(60, Math.round(frame.height / 12))
    let best = last
    let strongest = -1
    const from = Math.max(1, last - near)
    const to = Math.min(frame.height - 1, last + near)
    for (let y = from; y <= to; y++) {
      const step = Math.abs(rowLevel(frame, y) - rowLevel(frame, y - 1))
      if (step > strongest) {
        strongest = step
        best = y
      }
    }
    positions.push(best)
    last = best
  }
  return positions
}

/**
 * The mean brightness of each line of a frame, across all but its sides'
 * twentieths: a line crossing most of the screen reads the same while its
 * page slides a little sideways.
 */
export function lineLevels(frame: Frame): Float64Array {
  const levels = new Float64Array(frame.height)
  const left = Math.round(frame.width * 0.05)
  const right = Math.round(frame.width * 0.95)
  for (let y = 0; y < frame.height; y++) {
    let sum = 0
    let count = 0
    for (let x = left; x < right; x += 3) {
      sum += frame.data[y * frame.width + x]
      count++
    }
    levels[y] = sum / count
  }
  return levels
}

/** How far a match may differ from the row, as a share of the row's contrast. */
const MATCH = 0.25

/**
 * A row's top in each frame, from the frames' `lineLevels`: where the
 * `height` lines that match the row's own best lie, the row's picture being
 * the last frame's at `rest`. Every frame is searched afresh from just above
 * `from` to just below `rest`, so no other edge of the row, nor of the page,
 * can be taken for its top. Undefined where nothing there looks like the row.
 */
export function rowTopPerFrame(
  levels: Float64Array[],
  height: number,
  from: number,
  rest: number
): Array<number | undefined> {
  const last = levels.at(-1)
  if (last == null) throw new Error('no frames to read')
  if (!(height > 0) || rest + height > last.length)
    throw new Error('the row is not wholly in the picture')
  const mean = (lines: Float64Array, top: number): number => {
    let sum = 0
    for (let y = top; y < top + height; y++) sum += lines[y]
    return sum / height
  }
  const level = mean(last, rest)
  const row = last.slice(rest, rest + height).map(value => value - level)
  const contrast = row.reduce((sum, value) => sum + Math.abs(value), 0) / height
  if (contrast < 1) throw new Error('the row has nothing to follow')
  return levels.map(lines => {
    let best = Infinity
    let top: number | undefined
    const end = Math.min(rest + 12, lines.length - height)
    for (let y = Math.max(0, from - 12); y <= end; y++) {
      const around = mean(lines, y)
      let off = 0
      for (let k = 0; k < height; k++)
        off += Math.abs(lines[y + k] - around - row[k])
      if (off < best) {
        best = off
        top = y
      }
    }
    return best / height <= contrast * MATCH ? top : undefined
  })
}

/**
 * The places a row passed through strictly between `from` and `to` (lines
 * of the picture, `from` above `to`), read back from the last frame, where
 * it rests at `to`, until it reaches `from`: the row's own move down, so
 * read back each place is no lower than the one after it. A row that never
 * reaches `from`, that is lost or goes back down on the way (the page
 * sliding in), or that crosses more than `stride` lines from one frame to
 * the next has not made that move: none. `tolerance` absorbs the picture's
 * own shimmer.
 */
export function placesBetween(
  positions: Array<number | undefined>,
  from: number,
  to: number,
  stride: number,
  tolerance = 2
): number[] {
  const places = new Set<number>()
  let below = to
  for (const y of [...positions].reverse()) {
    if (y == null || y > below + tolerance || below - y > stride) return []
    if (y <= from + tolerance) return [...places]
    below = Math.min(below, y)
    if (y < to - tolerance) places.add(y)
  }
  return []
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
