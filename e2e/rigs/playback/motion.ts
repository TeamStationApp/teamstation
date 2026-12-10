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
 * `readings`, the burned-in counter read from the same pictures, clear a
 * pair of pictures the luma calls the same: where the counter in them moved
 * on at about real speed (`counterPlayed`), the picture played and its
 * change was too small to measure, so that interval is no freeze. Where the
 * counter was not read, or stood still, the luma decides as before.
 */
export function analyzeMotion(
  samples: MotionSample[],
  releaseAtMs: number,
  rules: MotionRules = MOTION_RULES,
  readings: readonly FrameReading[] = [],
  fps: number = PATTERN_FPS
): MotionVerdict {
  const moved = (sample: MotionSample | undefined): boolean =>
    sample?.diff != null && sample.diff > rules.stillAtOrBelow
  let startIndex = -1
  for (let i = 0; i < samples.length; i++) {
    if (samples[i].atMs < releaseAtMs) continue
    let run = 0
    while (run < rules.sustain && moved(samples[i + run])) run++
    if (run === rules.sustain) {
      startIndex = i
      break
    }
  }
  if (startIndex < 0) return { startMs: null, freezes: [], longestFreezeMs: 0 }

  const frames = new Map(readings.map(reading => [reading.atMs, reading.frame]))
  /** Picture `i` changed from the one before it, by its luma or its counter. */
  const changed = (i: number): boolean =>
    moved(samples[i]) ||
    (i > 0 && counterPlayed(frames, samples[i - 1].atMs, samples[i].atMs, fps))
  const freezes: Freeze[] = []
  let lastChangeMs = samples[startIndex].atMs
  for (let i = startIndex + 1; i < samples.length; i++) {
    if (changed(i)) {
      if (!changed(i - 1)) {
        pushFreeze(freezes, lastChangeMs, samples[i - 1].atMs, rules)
      }
      lastChangeMs = samples[i].atMs
    }
  }
  const lastIndex = samples.length - 1
  if (!changed(lastIndex)) {
    pushFreeze(freezes, lastChangeMs, samples[lastIndex].atMs, rules)
  }
  return {
    startMs: samples[startIndex].atMs - releaseAtMs,
    freezes,
    longestFreezeMs: freezes.reduce(
      (most, freeze) => Math.max(most, freeze.toMs - freeze.fromMs),
      0
    )
  }
}

function pushFreeze(
  freezes: Freeze[],
  fromMs: number,
  toMs: number,
  rules: MotionRules
): void {
  if (toMs - fromMs > rules.freezeMs) freezes.push({ fromMs, toMs })
}
