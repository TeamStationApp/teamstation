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
 * Where a thing that moves down the picture stands in each frame: the row,
 * from `from` to `to`, at which the frame looks most like `patch`, the thing
 * itself cut from a frame. Followed by its look and not by one edge, it is
 * found however far it goes from one frame to the next, as in a film of ten
 * frames a second. A frame it is not in, by `alike` levels of brightness a
 * pixel, has none.
 */
export function patchTopPerFrame(
  all: Frame[],
  patch: Frame,
  from: number,
  to: number,
  alike = 6
): Array<number | undefined> {
  return all.map(frame => {
    let best: number | undefined
    let least = alike * patch.data.length
    const last = Math.min(to, frame.height - patch.height)
    for (let y = Math.max(0, from); y <= last; y++) {
      let apart = 0
      const start = y * frame.width
      for (let i = 0; i < patch.data.length && apart < least; i++)
        apart += Math.abs(frame.data[start + i] - patch.data[i])
      if (apart < least) {
        least = apart
        best = y
      }
    }
    return best
  })
}

/** The rows of `frame` from `top`, `height` of them, as a frame of their own. */
export function patchOf(frame: Frame, top: number, height: number): Frame {
  return {
    width: frame.width,
    height,
    data: frame.data.subarray(top * frame.width, (top + height) * frame.width)
  }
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

/** Lines of the screen that something floating over the page hides. */
export interface Band {
  top: number
  bottom: number
}

/** A row as it looks at rest: its lines, and `lead` lines of page over it. */
export interface RowPicture {
  lines: Float64Array
  lead: number
}

/**
 * A row's picture from the `lineLevels` of a screen it stands clear on, with
 * the page's gap over it: the gap moves with the row, and its end is the
 * row's top.
 */
export function rowPicture(
  levels: Float64Array,
  top: number,
  height: number,
  lead: number
): RowPicture {
  if (!(height > 0) || top < lead || top + height > levels.length)
    throw new Error('the row is not wholly in the picture')
  const picture = { lines: levels.slice(top - lead, top + height), lead }
  if (part(picture, top, []) == null)
    throw new Error('the row has nothing to follow')
  return picture
}

/** The least contrast, in levels, that tells one place from another. */
const CONTRAST = 2
/** How far a match may differ from the row, as a share of its contrast. */
const MATCH = 0.25

/** What shows of a row with its top at `top`: its lines there, and contrast. */
function part(
  { lines, lead }: RowPicture,
  top: number,
  hidden: Band[]
): { at: number[]; level: number; contrast: number } | undefined {
  const at: number[] = []
  let sum = 0
  for (let k = 0; k < lines.length; k++) {
    const y = top - lead + k
    if (hidden.some(band => y >= band.top && y < band.bottom)) continue
    at.push(k)
    sum += lines[k]
  }
  const level = sum / at.length
  let contrast = 0
  for (const k of at) contrast += Math.abs(lines[k] - level) / at.length
  return contrast >= CONTRAST ? { at, level, contrast } : undefined
}

/**
 * Whether enough shows of a row with its top at `top` to know it there: a
 * third of it at least, as what floats over a row also shades the strip it
 * leaves.
 */
export function rowShows(
  picture: RowPicture,
  top: number,
  hidden: Band[] = []
): boolean {
  const shown = part(picture, top, hidden)
  return shown != null && shown.at.length >= picture.lines.length / 3
}

/**
 * A row's top in each frame, from the frames' `lineLevels`: where the lines
 * match its picture best, of those the `hidden` bands leave to see, so that
 * nothing floating over the page is taken for the row. Every frame is
 * searched afresh from just above `from` to just below `to`. Undefined where
 * nothing that shows looks like the row.
 */
export function rowTopPerFrame(
  levels: Float64Array[],
  picture: RowPicture,
  from: number,
  to: number,
  hidden: Band[] = []
): Array<number | undefined> {
  const { lines, lead } = picture
  const places: Array<{ top: number } & NonNullable<ReturnType<typeof part>>> =
    []
  for (let top = Math.max(lead, from - 12); top <= to + 12; top++) {
    const shows = part(picture, top, hidden)
    if (shows != null) places.push({ top, ...shows })
  }
  return levels.map(frame => {
    let best = MATCH
    let found: number | undefined
    for (const { top, at, level, contrast } of places) {
      const first = top - lead
      if (first + lines.length > frame.length) break
      let around = 0
      for (const k of at) around += frame[first + k] / at.length
      let off = 0
      for (const k of at)
        off += Math.abs(frame[first + k] - around - (lines[k] - level))
      const mismatch = off / at.length / contrast
      if (mismatch < best) {
        best = mismatch
        found = top
      }
    }
    return found
  })
}

/**
 * How long a phone's row takes to its new place, in ms: `PHONE_SIZE` in the
 * app's `Reveal.tsx`, which eases by half a sine wave and plays no faster
 * than the clock.
 */
const EASE_MS = 220
/** How much older than its time a recorded picture can be: a frame at 60 Hz. */
const FRAME_MS = 17
/** The picture's own shimmer, in lines. */
const SHIMMER = 2

/**
 * The farthest the app's ease can take a row in `seconds` on a way of
 * `distance` lines, in the ease's middle, where it is fastest; with a
 * frame's time and the picture's shimmer allowed for.
 */
export function easeReach(distance: number, seconds: number): number {
  const share = Math.min(1, (seconds * 1000 + FRAME_MS) / EASE_MS)
  return distance * Math.sin((share * Math.PI) / 2) + SHIMMER
}

/**
 * How many places between, three at most, a row's ease must show in frames
 * `seconds` apart: those the ease has time for, but for one that can fall too
 * near an end to tell from it. One at least, or nothing shows that it moved.
 */
function leastPlaces(seconds: number): number {
  const frames = Math.floor(EASE_MS / (seconds * 1000))
  return Math.min(3, Math.max(1, frames - 1))
}

/** What a recording shows of a row's move. */
export interface RowMove {
  /**
   * `moved`: through places between. `jumped`: farther between two frames
   * than its ease goes, or never on its way at all. `unproven`: the frames
   * are too few, or show too little of the row, to tell.
   */
  verdict: 'moved' | 'jumped' | 'unproven'
  why: string
  /** The places read strictly between, from the last back. */
  between: number[]
}

/**
 * How a row went down from `from` to `to` (lines of the picture), from its
 * top in each frame (`rowTopPerFrame`) and the frames' `times` in seconds,
 * read back from the last frame, where it rests. It `moved` through places
 * between, as many as frames that far apart must show (`leastPlaces`), none
 * farther from the next than its ease can go in the time between their
 * frames, back to where it stood, or to the first frame that shows it, still
 * within one such step of there: a page sliding away can cover the row as it
 * sets off. Frames that lose the row between two that have it at rest say
 * nothing of its move: a message can fade away over it later. `restHidden`
 * says that too little of the row shows at `to` for the frames to have it
 * there.
 */
export function rowMove(
  positions: Array<number | undefined>,
  times: number[],
  from: number,
  to: number,
  { restHidden = false } = {}
): RowMove {
  const places = new Set<number>()
  const answer = (verdict: RowMove['verdict'], why: string): RowMove => ({
    verdict,
    why,
    between: [...places]
  })
  if (positions.length === 0 || positions.length !== times.length)
    throw new Error(`${positions.length} frames read at ${times.length} times`)
  let last = positions.length - 1
  if (restHidden) while (last >= 0 && positions[last] == null) last--
  if (last < 0 || positions[last] == null)
    return answer('unproven', 'the last frame does not show the row')
  // The first frame of its rest.
  let rests = last
  for (let i = last; i >= 0; i--) {
    const y = positions[i]
    if (y == null) continue
    if (Math.abs(y - to) > SHIMMER) break
    rests = i
  }
  let below = to
  for (let i = rests; i >= 0; i--) {
    const y = positions[i]
    const gap = i + 1 < times.length ? times[i + 1] - times[i] : 0
    const reach = easeReach(to - from, gap)
    const started = (): RowMove =>
      places.size >= leastPlaces((times[rests] - times[i]) / (rests - i))
        ? answer('moved', `${places.size} places between`)
        : answer('unproven', `too few frames: ${places.size} places between`)
    if (y == null) {
      if (below - from <= reach) return started()
      return places.size === 0
        ? answer('jumped', 'at rest in the first frame that shows it')
        : answer('unproven', `not seen on its way before ${below}`)
    }
    if (y > below + SHIMMER)
      return answer('jumped', `went back down, from ${y} to ${below}`)
    if (below - y > reach)
      return answer(
        'jumped',
        `from ${y} to ${below} in ${Math.round(gap * 1000)} ms`
      )
    if (y <= from + SHIMMER) return started()
    below = Math.min(below, y)
    if (y < to - SHIMMER) places.add(y)
  }
  return answer('unproven', 'the recording has no frame of where it stood')
}

/** How dark a row's emblem is near its top and near its foot. */
export interface Emblem {
  top: number
  foot: number
}

/** How a row's emblem came into a recording. */
export interface Arrival {
  /** The frames that have it part way, as shares of its rest, last first. */
  partWay: Emblem[]
  /** The last frame before it shows; -1 where every frame has it. */
  before: number
}

/**
 * How a row's emblem came in, in the frames just before it rests (the last
 * ones). Read back until neither its top nor its foot is there, so the page
 * sliding in before is not counted.
 */
export function emblemArrives(film: Emblem[]): Arrival {
  const rest = film.at(-1)
  if (rest == null) throw new Error('no frames to read')
  const partWay: Emblem[] = []
  for (let i = film.length - 1; i >= 0; i--) {
    const top = film[i].top / rest.top
    const foot = film[i].foot / rest.foot
    if (top < 0.2 && foot < 0.2) return { partWay, before: i }
    const last = partWay.at(-1)
    if (top > 0.97 && foot > 0.97) continue
    // A film sampled above the phone's own frames repeats each of them.
    if (last?.top !== top || last.foot !== foot) partWay.push({ top, foot })
  }
  return { partWay, before: -1 }
}

/**
 * Whether a row that joins a list came in over frames: its emblem is caught
 * part way in at least `minimum` of them. The emblem comes in the middle
 * third of the row's growth, about 60 ms, which frames farther apart can
 * miss (`sparse`): then the row under it, which the growth pushes from
 * `from` down to `to` (`positions`, as `rowMove` reads them), was still in
 * the first half of its way in the last frame without the emblem. A row that
 * stands whole in a place already open came in one frame.
 */
export function comesIn(
  { partWay, before }: Arrival,
  positions: Array<number | undefined>,
  from: number,
  to: number,
  { minimum, sparse }: { minimum: number; sparse: boolean }
): boolean {
  if (partWay.length >= minimum) return true
  const y = positions[before]
  return sparse && y != null && y < (from + to) / 2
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
