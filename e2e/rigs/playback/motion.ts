import { lumaDiffs, type RunTool } from '../../core/video'
import { PATTERN_FPS } from './testPattern'

/** A rectangle in source pixels: size first, then top-left corner. */
export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

/** How much one picture differs from the one before it, and when it was taken. */
export interface MotionSample {
  atMs: number
  /** Mean luma difference from the previous sample, 0–255; null for the first. */
  diff: number | null
}

export interface MotionRules {
  /** At or below this, two pictures are the same picture. */
  stillAtOrBelow: number
  /** A run of the same picture longer than this is a freeze. */
  freezeMs: number
  /** Changes in a row that count as playing, rather than a picture arriving. */
  sustain: number
}

export const MOTION_RULES: MotionRules = {
  stillAtOrBelow: 0.6,
  freezeMs: 500,
  sustain: 3
}

/**
 * The bench camera's frames: its stream can deliver the same frame twice
 * when the network hiccups, so only a still run over a second is the glass
 * standing still.
 */
export const CAMERA_MOTION_RULES: MotionRules = {
  ...MOTION_RULES,
  freezeMs: 1000
}

export interface Freeze {
  fromMs: number
  toMs: number
}

export interface MotionVerdict {
  /** From the release to the first new picture that kept changing; null if none came. */
  startMs: number | null
  freezes: Freeze[]
  longestFreezeMs: number
  /**
   * How thinly the pictures covered the step (`coverageOf`), so that a start
   * the pictures could not see is reported as not measured, not as a late
   * or missing start.
   */
  coverage?: Coverage
}

/** How many pictures a step had after its release, and its gaps too wide to judge. */
export interface Coverage {
  /** Pictures taken at or after the release. */
  shots: number
  /** When each of them was taken, in ms after the release. */
  shotsMs: number[]
  /** Fewer than `sustain + 1`: too few for any start to be seen. */
  tooFew: boolean
  /**
   * Gaps between consecutive pictures, the release counting as the first,
   * longer than `freezeMs × 4`: in ms after the release, and how long each was.
   */
  gaps: Array<{ afterMs: number; tookMs: number }>
  /**
   * When each picture at or after the release changed from the one before
   * it, by its luma or its counter, in ms after the release
   * (`analyzeMotion`): with none after the start budget, a missing start
   * is the player standing still, not a start the pictures missed.
   */
  movedMs?: number[]
  /**
   * When each picture at or after the release was compared with the one
   * before it and had not changed, in ms after the release
   * (`analyzeMotion`). A picture in neither list had nothing to be
   * compared with: it says nothing of whether the player moved.
   */
  stillMs?: number[]
}

/** Options for `analyzeMotion` beyond its pictures and rules. */
export interface MotionOptions {
  /**
   * No picture before this is a start: on a filmed angle switch, the first
   * picture that shows the new angle's name (`firstShowing`); the old angle
   * playing on until it arrives is not the new one starting.
   */
  notBeforeMs?: number
  /**
   * The player is expected to stop here, at the take's end (`takeEndAt`):
   * pictures after it are not judged for freezes, as one standing still on
   * the take's last frame is the player doing what it should.
   */
  stopsAtMs?: number
}

/**
 * Mean luma difference between each picture and the one before it, inside
 * `rect`, for a numbered PNG sequence (`%06d.png`) or a video, measured by
 * the assertion layer (`lumaDiffs`: crop, `tblend` difference against the
 * previous frame, `signalstats`' mean). The first picture has nothing to
 * compare with, so the series starts at the second: entry `i` compares
 * picture `i + 1` with picture `i`.
 */
export async function diffSeries(
  input: { pattern: string } | { video: string },
  rect: Rect,
  run?: RunTool
): Promise<number[]> {
  return lumaDiffs(input, rect, run)
}

/** One value per frame `tblend` emits, which starts at the second picture. */
export function parseYavg(text: string): number[] {
  const values: number[] = []
  for (const match of text.matchAll(/lavfi\.signalstats\.YAVG=([0-9.]+)/g)) {
    values.push(Number(match[1]))
  }
  return values
}

/** Pairs the pictures' capture times with the difference series. */
export function samplesOf(timesMs: number[], diffs: number[]): MotionSample[] {
  if (diffs.length !== Math.max(0, timesMs.length - 1)) {
    throw new Error(
      `${timesMs.length} pictures need ${timesMs.length - 1} differences, got ${diffs.length}`
    )
  }
  return timesMs.map((atMs, index) => ({
    atMs,
    diff: index === 0 ? null : diffs[index - 1]
  }))
}

/** The burned-in frame number read from the picture taken at `atMs`. */
export interface FrameReading {
  atMs: number
  frame: number | null
}

/**
 * The counter's advance between two pictures, as a fraction of real time,
 * that is playback and not a picture standing still: about real speed, with
 * room for when each screenshot was really taken. The counter's own judge
 * still holds the window's rate to its `minRate`.
 */
export const PLAYING_ADVANCE = { min: 0.5, max: 1.5 } as const

/**
 * Whether the counter read from the pictures at `fromMs` and `toMs` moved on
 * at about real speed between them: both read, and the frame number advanced
 * by `PLAYING_ADVANCE` of the time between them at `fps`.
 */
export function counterPlayed(
  frames: ReadonlyMap<number, number | null>,
  fromMs: number,
  toMs: number,
  fps: number
): boolean {
  const from = frames.get(fromMs)
  const to = frames.get(toMs)
  if (from == null || to == null || toMs <= fromMs) return false
  const rate = (to - from) / (((toMs - fromMs) / 1000) * fps)
  return rate >= PLAYING_ADVANCE.min && rate <= PLAYING_ADVANCE.max
}

/**
 * Judges a series of pictures taken after an action released at
 * `releaseAtMs`.
 *
 * The start is the first picture after the release that begins a run of
 * `sustain` changes in a row. A picture arriving is not playback: a player
 * that loads a source and then sits paused changes twice — black to its
 * loading state, that to its first frame — and stops. A freeze is a run of unchanged
 * pictures, measured from the last picture that changed to the last one that
 * had not — what was actually seen standing still, never the gap to the next
 * sample — longer than `freezeMs`. Only the stretch after the start is judged.
 *
 * `readings`, the burned-in counter read from the same pictures, say more
 * than the luma can, both ways (`counterStart`):
 *
 * - where the counter is read in a picture and the next, the start is where
 *   it says: picture `i` begins the play when the frame number moved on from
 *   it at no more than `PLAYING_ADVANCE.max` of real time and `sustain`
 *   changes follow, and the play began the counter's advance before the next
 *   picture, at real speed — so the take's first frame or the landing held
 *   while the rest arrives is no start however much the picture changed,
 *   and a tile already playing in the first picture after the release
 *   started there, not a whole screenshot later;
 * - a pair of pictures the luma calls the same, over which the counter moved
 *   on at about real speed (`counterPlayed`), played, and its change was too
 *   small to measure, so that interval is no freeze.
 *
 * Where the counter was not read, the luma decides as before. `readings`
 * are the counter's cleaned readings (`cleanReadings`), the same its judge
 * keeps: a misread digit is no start and no jump.
 *
 * `options.notBeforeMs` holds the start back to the first picture showing
 * the new angle; `options.stopsAtMs` ends the freeze check where the take
 * ends. `coverage` says how thinly the pictures covered the step.
 */
export function analyzeMotion(
  samples: MotionSample[],
  releaseAtMs: number,
  rules: MotionRules = MOTION_RULES,
  readings: readonly FrameReading[] = [],
  fps: number = PATTERN_FPS,
  options: MotionOptions = {}
): MotionVerdict {
  const coverage = coverageOf(
    samples.map(sample => sample.atMs),
    releaseAtMs,
    rules
  )
  const from = Math.max(releaseAtMs, options.notBeforeMs ?? releaseAtMs)
  const moved = (sample: MotionSample | undefined): boolean =>
    sample?.diff != null && sample.diff > rules.stillAtOrBelow
  const frames = new Map(readings.map(reading => [reading.atMs, reading.frame]))
  /** Picture `i` changed from the one before it, by its luma or its counter. */
  const changed = (i: number): boolean =>
    moved(samples[i]) ||
    (i > 0 &&
      i < samples.length &&
      counterPlayed(frames, samples[i - 1].atMs, samples[i].atMs, fps))
  let startIndex = -1
  let startAtMs = 0
  for (let i = 0; i < samples.length && startIndex < 0; i++) {
    if (samples[i].atMs < from) continue
    const counted = counterStart(frames, samples, i, fps)
    if (counted === undefined) {
      let run = 0
      while (run < rules.sustain && moved(samples[i + run])) run++
      if (run === rules.sustain) {
        startIndex = i
        startAtMs = samples[i].atMs
      }
    } else if (counted != null) {
      let run = 0
      while (run < rules.sustain && changed(i + 1 + run)) run++
      if (run === rules.sustain) {
        startIndex = i
        startAtMs = counted
      }
    }
  }
  coverage.movedMs = samples.flatMap((sample, i) =>
    sample.atMs >= releaseAtMs && changed(i) ? [sample.atMs - releaseAtMs] : []
  )
  coverage.stillMs = samples.flatMap((sample, i) =>
    sample.atMs >= releaseAtMs && sample.diff != null && !changed(i)
      ? [sample.atMs - releaseAtMs]
      : []
  )
  if (startIndex < 0) {
    return { startMs: null, freezes: [], longestFreezeMs: 0, coverage }
  }

  const freezes: Freeze[] = []
  let lastChangeMs = samples[startIndex].atMs
  // Up to where the player should stop, when it should (the take's end).
  let lastIndex = samples.length - 1
  while (
    options.stopsAtMs != null &&
    lastIndex > startIndex &&
    samples[lastIndex].atMs > options.stopsAtMs
  ) {
    lastIndex--
  }
  for (let i = startIndex + 1; i <= lastIndex; i++) {
    if (changed(i)) {
      if (!changed(i - 1)) {
        pushFreeze(freezes, lastChangeMs, samples[i - 1].atMs, rules)
      }
      lastChangeMs = samples[i].atMs
    }
  }
  if (lastIndex > startIndex && !changed(lastIndex)) {
    pushFreeze(freezes, lastChangeMs, samples[lastIndex].atMs, rules)
  }
  return {
    startMs: Math.round(startAtMs - releaseAtMs),
    freezes,
    longestFreezeMs: freezes.reduce(
      (most, freeze) => Math.max(most, freeze.toMs - freeze.fromMs),
      0
    ),
    coverage
  }
}

/**
 * How well pictures taken at `timesMs` cover a step released at
 * `releaseAtMs`: how many came at or after it, whether that is fewer than
 * the `sustain + 1` any start needs, and every gap between consecutive ones
 * (the release counting as the first) longer than `freezeMs × 4`, inside
 * which a start, or the play's first seconds, went unseen.
 */
export function coverageOf(
  timesMs: readonly number[],
  releaseAtMs: number,
  rules: MotionRules = MOTION_RULES
): Coverage {
  const after = timesMs.filter(atMs => atMs >= releaseAtMs)
  const gaps: Coverage['gaps'] = []
  let before = releaseAtMs
  for (const atMs of after) {
    if (atMs - before > rules.freezeMs * 4) {
      gaps.push({ afterMs: before - releaseAtMs, tookMs: atMs - before })
    }
    before = atMs
  }
  return {
    shots: after.length,
    shotsMs: after.map(atMs => atMs - releaseAtMs),
    tooFew: after.length < rules.sustain + 1,
    gaps
  }
}

/**
 * What the counter says of picture `i` as a start: undefined when it was
 * not read there and in a later picture, so it cannot say; null when it
 * was and the picture did not begin the play — the frame number stood
 * still, went back, or leapt on faster than `PLAYING_ADVANCE.max` of real
 * time, as a landing or the take's first frame does; else when the play
 * began: the next read picture's time less the counter's advance at real
 * speed, and never before picture `i`, where the frame shown was not yet
 * moving on at real speed. The next read picture, as `frames` holds the
 * readings the counter's judge keeps: one it threw out as a misread (or
 * could not read) is passed over, not taken for a jump.
 */
export function counterStart(
  frames: ReadonlyMap<number, number | null>,
  samples: readonly MotionSample[],
  i: number,
  fps: number
): number | null | undefined {
  const here = samples[i]
  if (here == null) return undefined
  const from = frames.get(here.atMs)
  if (from == null) return undefined
  let next: MotionSample | undefined
  let to: number | null | undefined
  for (let j = i + 1; j < samples.length && to == null; j++) {
    next = samples[j]
    to = frames.get(next.atMs)
  }
  if (next == null || to == null || next.atMs <= here.atMs) return undefined
  const advance = to - from
  const rate = advance / (((next.atMs - here.atMs) / 1000) * fps)
  if (advance <= 0 || rate > PLAYING_ADVANCE.max) return null
  return Math.max(here.atMs, next.atMs - (advance / fps) * 1000)
}

/**
 * The pictures the start and freeze checks judge: every one taken at or
 * after the release, to the end of the step. The counter is read in each of
 * them, so that no stretch the freeze check judges is left to the luma
 * alone; its rate is judged over the play window only (`judgeCounter`'s
 * `rateUntilMs`).
 */
export function judgedShots<T extends { atMs: number }>(
  shots: readonly T[],
  releaseAtMs: number
): T[] {
  return shots.filter(shot => shot.atMs >= releaseAtMs)
}

/**
 * What was taken from the start to `playMs` after it: a play that reaches
 * the take's end is judged to there (`takeEndAt`), and no further, where
 * the player stands still on the last frame as it should.
 */
export function playWindow<T extends { atMs: number }>(
  items: readonly T[],
  startAtMs: number,
  playMs: number
): T[] {
  return items.filter(
    item => item.atMs >= startAtMs && item.atMs <= startAtMs + playMs
  )
}

function pushFreeze(
  freezes: Freeze[],
  fromMs: number,
  toMs: number,
  rules: MotionRules
): void {
  if (toMs - fromMs > rules.freezeMs) freezes.push({ fromMs, toMs })
}
