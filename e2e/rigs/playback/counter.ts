import { readFileSync } from 'node:fs'

import { PNG } from 'pngjs'

import { cutBox, ocrBox, type RunTool } from '../../core/video'
import { matchCounter } from './counterDigits'
import type { Rect } from './motion'
import { PATTERN_FPS } from './testPattern'

/** One read of the burned-in frame counter. */
export interface CounterReading {
  /** The best guess at when the glass was read: the capture window's middle. */
  atMs: number
  /** The frame number, or null when the digits could not be read. */
  frame: number | null
  /**
   * The screenshot's capture window on this machine's clock: when it was
   * asked for and when it came back. The glass was read at some moment
   * inside it. Absent for pictures timed some other way (filmed frames).
   */
  askedMs?: number
  returnedMs?: number
  /** When the driver itself says the picture was captured: exact. */
  capturedMs?: number
}

/**
 * The widest capture window (`askedMs` to `returnedMs`) a reading may have
 * and still be an end point of the rate, or evidence of a picture standing
 * still: past it, when inside the window the glass was read is anyone's
 * guess.
 */
export const MAX_CAPTURE_WINDOW_MS = 1000

/** How wide a reading's capture window is: 0 when its time is exact or the window is not known. */
export function captureWindowMs(reading: CounterReading): number {
  if (reading.capturedMs != null) return 0
  if (reading.askedMs == null || reading.returnedMs == null) return 0
  return Math.max(0, reading.returnedMs - reading.askedMs)
}

/** How the counter's rate was timed: the driver's capture times, the capture windows, or the windows' middles alone. */
export type RateTiming = 'capture' | 'window' | 'midpoint'

export interface CounterRules {
  /** Playback slower than this fraction of real time is a stutter. */
  minRate: number
  /** Readable samples needed before a verdict means anything. */
  minReadable: number
}

export const COUNTER_RULES: CounterRules = { minRate: 0.9, minReadable: 4 }

export interface CounterVerdict {
  /** Frames advanced per real second, over the window, as a fraction of the pattern's rate. */
  rate: number | null
  /**
   * The fastest rate the end points' capture windows allow: the frames
   * advanced over the shortest time between the two captures (the last one
   * asked for less the first one back), or over the driver's exact capture
   * times. What `minRate` is held to; null when there is no rate, or the
   * windows overlap so that no time at all may have passed.
   */
  fastestRate: number | null
  /** Which timing `fastestRate` used (`RateTiming`). */
  rateTiming: RateTiming
  /** Consecutive readable samples that showed the same frame: a picture standing still. */
  repeats: Array<{ fromMs: number; toMs: number; frame: number }>
  /** Samples whose frame went backwards without the viewer moving it. */
  backwards: number
  readable: number
  unreadable: number
  pass: boolean
  reasons: string[]
}

/**
 * Reads the seven-digit counter inside `box` of a screenshot: the assertion
 * layer cuts the box out to `scratch`, scaled up and dark on light
 * (`cutBox`), and each digit is matched against the pattern's own
 * (`matchCounter`). Null when any digit that counts is blank or unclear.
 */
export async function readCounter(
  png: string,
  box: Rect,
  scratch: string,
  run?: RunTool
): Promise<number | null> {
  cutBox(png, box, scratch, 'digits', run)
  const digits = matchCounter(PNG.sync.read(readFileSync(scratch)))
  return digits == null ? null : parseCounter(digits)
}

/**
 * Reads the angle's name inside `box` of a screenshot. The name is pure white
 * and nothing else there is, so only the brightest pixels are kept, black on
 * white (`ocrBox`). The raw text; whether it names the angle is
 * `namesAngle`'s call.
 */
export async function readLabel(
  png: string,
  box: Rect,
  scratch: string,
  run?: RunTool
): Promise<string> {
  return ocrBox(png, box, scratch, run)
}

/**
 * Which of `angles` a read of the picture's name shows: the one whose name
 * appears in it, letters and digits only, any case. Null when none does, or
 * more than one.
 */
export function namesAngle(
  text: string,
  angles: readonly string[]
): string | null {
  const plain = (value: string): string =>
    value.toLowerCase().replace(/[^a-z0-9]/g, '')
  const read = plain(text)
  const found = angles.filter(angle => read.includes(plain(angle)))
  return found.length === 1 ? found[0] : null
}

/**
 * Seven digits, or nothing: a partial read is not a frame number. The
 * pattern never reaches a million frames (4.6 hours at 60 fps), so its first
 * digit is always 0 and is not read: the frame is the other six.
 */
export function parseCounter(text: string): number | null {
  const digits = text.replace(/\s+/g, '')
  return /^\d{7}$/.test(digits) ? Number(digits.slice(1)) : null
}

/**
 * Readings that are plainly misread: where the readings either side agree
 * with each other — the frame number between them moving at about real speed
 * — one that breaks that run is a digit read wrong, not the picture jumping
 * back (the OCR that once read the counter took 0003872 for 0003372, and
 * 0006683 for 0006633). It breaks the
 * run when it lies more than `toleranceFrames` off the line between them, or
 * out of order with them (where the intervals either side are alike,
 * `MAX_INTERVAL_RATIO`): behind the reading before it or past the one after.
 * A real jump back is sustained, so the readings after it carry on from
 * where it landed, and the two either side no longer agree on real speed:
 * it is kept, and counted as going backwards. The first and last readings,
 * with a neighbour on one side only, are held to the line through the two
 * next to them, no further out than those two are apart: a line drawn
 * through readings seconds apart says little about one seconds beyond.
 */
export function withoutMisreads<T extends { atMs: number; frame: number }>(
  readings: T[],
  fps: number = PATTERN_FPS,
  toleranceFrames = 90
): T[] {
  return readings.filter((reading, index) => {
    const before =
      readings[index - 1] ?? (index === 0 ? readings[2] : undefined)
    const after =
      readings[index + 1] ??
      (index === readings.length - 1 ? readings[index - 2] : undefined)
    if (before == null || after == null || after.atMs === before.atMs)
      return true
    const rate =
      (after.frame - before.frame) / (((after.atMs - before.atMs) / 1000) * fps)
    if (rate < 0.5 || rate > 1.5) return true
    const between = before.atMs < reading.atMs && reading.atMs < after.atMs
    if (!between) {
      const nearest = Math.min(
        Math.abs(reading.atMs - before.atMs),
        Math.abs(reading.atMs - after.atMs)
      )
      if (nearest > Math.abs(after.atMs - before.atMs)) return true
    }
    const expected =
      before.frame +
      ((after.frame - before.frame) * (reading.atMs - before.atMs)) /
        (after.atMs - before.atMs)
    if (Math.abs(reading.frame - expected) > toleranceFrames) return false
    if (!between) return true
    // Out of order is a misread only where the intervals either side are
    // alike: across a short one then a long one, the two neighbours still
    // agree on real speed after a real step back (1000, then 964 0.4 s on,
    // then 1144 3 s after that), and the step back is kept.
    const shorter = Math.min(
      reading.atMs - before.atMs,
      after.atMs - reading.atMs
    )
    const longer = Math.max(
      reading.atMs - before.atMs,
      after.atMs - reading.atMs
    )
    if (shorter * MAX_INTERVAL_RATIO < longer) return true
    return reading.frame >= before.frame && reading.frame <= after.frame
  })
}

/**
 * How unlike the intervals either side of a reading may be for its order
 * against its neighbours to say it is misread (`withoutMisreads`).
 */
export const MAX_INTERVAL_RATIO = 2

/**
 * The readings with every misread (`withoutMisreads`) turned unread, the
 * rest as they were, one for each picture: what the start, the freeze check
 * and the counter's judge all go by, so that none of them takes a misread
 * digit for a jump the others threw out.
 */
export function cleanReadings(
  readings: readonly CounterReading[],
  fps: number = PATTERN_FPS
): CounterReading[] {
  const kept = new Set(
    withoutMisreads(
      readings.filter(
        (reading): reading is { atMs: number; frame: number } =>
          reading.frame != null
      ),
      fps
    )
  )
  return readings.map(reading =>
    reading.frame == null ||
    kept.has(reading as { atMs: number; frame: number })
      ? reading
      : { ...reading, frame: null }
  )
}

/**
 * Which angle's name the pictures showed first that is `want`: the time of
 * the first read that names it, or null when none did. On a filmed angle
 * switch, the old angle plays on until the new one arrives; a picture still
 * showing the old name is not the new angle starting.
 */
export function firstShowing(
  seen: ReadonlyArray<{ atMs: number; angle: string | null }>,
  want: string
): number | null {
  return seen.find(one => one.angle === want)?.atMs ?? null
}

/**
 * How long before the take's last frame the player is let stop: the app
 * stops a quarter second short of its end (`END_SLACK_SEC`, `isFinished` in
 * `src/app/player/multiCam/align.ts`), and a picture is read a little after
 * it is shown.
 */
export const TAKE_END_SLACK_MS = 250

/**
 * When a play that began at `startAtMs` reaches the take's end, whose last
 * frame is `lastFrame`: from the first reading at or after the start, at
 * real speed, less `TAKE_END_SLACK_MS`. Null when no reading after the start
 * was read.
 */
export function takeEndAt(
  readings: readonly CounterReading[],
  startAtMs: number,
  lastFrame: number,
  fps: number = PATTERN_FPS
): number | null {
  const landed = readings.find(
    reading => reading.atMs >= startAtMs && reading.frame != null
  )
  if (landed?.frame == null) return null
  return (
    landed.atMs + ((lastFrame - landed.frame) / fps) * 1000 - TAKE_END_SLACK_MS
  )
}

/**
 * Whether a play reaches the take's end (`takeEndAt`) at `endAtMs` while
 * its pictures are still being judged: a reading comes after it. Those
 * pictures show the player stopped on the last frame, as it should be,
 * which only `stoppedAtEnd` judges; the play is judged to the end alone.
 * The end can fall past the play window and still inside the step, whose
 * pictures run to the start budget's end plus the window.
 */
export function endsWithinReadings(
  readings: readonly CounterReading[],
  endAtMs: number | null
): endAtMs is number {
  return endAtMs != null && readings.some(reading => reading.atMs > endAtMs)
}

/**
 * The counter's rules for a play that reached the take's end at `endAtMs`,
 * judged from `fromMs` to there alone: it asks no more readable samples
 * than pictures were taken in that stretch (`readings`, one a picture). An
 * end a few seconds after the start leaves room for two or three pictures
 * at a phone's cadence, which is no fault of the app.
 */
export function takeEndRules(
  readings: readonly CounterReading[],
  fromMs: number,
  endAtMs: number,
  rules: CounterRules = COUNTER_RULES
): CounterRules {
  const taken = readings.filter(
    reading => reading.atMs >= fromMs && reading.atMs <= endAtMs
  ).length
  return { ...rules, minReadable: Math.min(rules.minReadable, taken) }
}

/**
 * The counter's rules for a filmed scrub's screenshots after its film,
 * `taken` of them: it asks no more readable samples than were taken, as a
 * slow screenshot call leaves fewer, but never fewer than two. One reading
 * has no repeat to find and no rate to time, so it cannot show the counter
 * playing on, and the check fails on its count rather than passing.
 */
export function countedRules(
  taken: number,
  rules: CounterRules = COUNTER_RULES
): CounterRules {
  return {
    ...rules,
    minReadable: Math.max(2, Math.min(rules.minReadable, taken))
  }
}

/**
 * Whether a player that reached the take's end at `endAtMs` stopped there:
 * every reading a second or more after it shows the last frame, give or
 * take a second's frames. One that shows elsewhere — looped to the start,
 * or stopped short — says why not; null when it stopped, or nothing was
 * read after the end.
 */
export function stoppedAtEnd(
  readings: readonly CounterReading[],
  endAtMs: number,
  lastFrame: number,
  fps: number = PATTERN_FPS
): string | null {
  const wrong = readings.find(
    reading =>
      reading.atMs >= endAtMs + 1000 &&
      reading.frame != null &&
      Math.abs(reading.frame - lastFrame) > fps
  )
  return wrong == null
    ? null
    : `did not stop at the take's end (frame ${lastFrame}): showed frame ${String(wrong.frame)} ${Math.round(wrong.atMs - endAtMs)} ms after it`
}

/**
 * When a scrub that landed on the take's end itself first showed it: the
 * first reading from `fromMs` within a second's frames of `lastFrame`, with
 * every later readable reading there too, and the last reading read there.
 * Such a landing has nothing left to play; the app shows the last frame and
 * says every angle has ended (`isFinished`), so its pictures never move, and
 * that is its start. A reading that could not be read between two at the end
 * is a misread; unreadable readings to the last are a picture that went
 * black, which is no landing. Null when no reading showed the end, one after
 * it showed elsewhere, or the last could not be read.
 */
export function landedAtEnd(
  readings: readonly CounterReading[],
  fromMs: number,
  lastFrame: number,
  fps: number = PATTERN_FPS
): number | null {
  const from = readings.filter(reading => reading.atMs >= fromMs)
  const atEnd = (frame: number | null): boolean =>
    frame != null && Math.abs(frame - lastFrame) <= fps
  const first = from.findIndex(reading => atEnd(reading.frame))
  if (first < 0) return null
  const later = from.slice(first + 1)
  if (
    later.length === 0 ||
    !atEnd(later[later.length - 1].frame) ||
    later.some(one => one.frame != null && !atEnd(one.frame))
  ) {
    return null
  }
  return from[first].atMs
}

/**
 * Where steady playback begins: the first reading from which the frame
 * number rises, at half real speed or better, at every one of the next `run`
 * readings. Before it, a picture that has just landed can still show the last
 * place a drag passed through, hold its first frame while the rest arrives,
 * or creep a few frames as the grid lets it go; that is the start, which the
 * start budget judges, not the play.
 */
export function steadyFrom(
  readings: Array<{ atMs: number; frame: number }>,
  run = 3,
  fps: number = PATTERN_FPS
): number {
  for (let i = 0; i + run < readings.length; i++) {
    let rising = true
    for (let step = 1; step <= run && rising; step++) {
      const before = readings[i + step - 1]
      const now = readings[i + step]
      rising =
        now.frame - before.frame >=
        (0.5 * fps * Math.max(0, now.atMs - before.atMs)) / 1000
    }
    if (rising) return i
  }
  return 0
}

/**
 * Whether narrow-window end points `from` and `to` time nearly all of the
 * window `readings` cover: neither leaves more than `MAX_CAPTURE_WINDOW_MS`
 * between it and the window's end on its side, counted to the latest the
 * first reading can have been read and the earliest the last one can.
 */
function spansWindow(
  readings: readonly CounterReading[],
  from: CounterReading,
  to: CounterReading
): boolean {
  const start = readings[0]
  const end = readings[readings.length - 1]
  const startMs = start.capturedMs ?? start.returnedMs ?? start.atMs
  const endMs = end.capturedMs ?? end.askedMs ?? end.atMs
  return (
    from.atMs - startMs <= MAX_CAPTURE_WINDOW_MS &&
    endMs - to.atMs <= MAX_CAPTURE_WINDOW_MS
  )
}

/**
 * Judges a play window from its counter readings: the frame number must keep
 * moving, and move at real speed.
 *
 * A repeat — two readable samples in a row showing the same frame — is a
 * picture that stood still for at least the time between them. The rate is
 * measured from the first readable sample to the last, so the screenshot's
 * own jitter of a frame or two averages out over the window.
 *
 * `options.cleaned`: the readings went through `cleanReadings` already, as
 * the start and freeze checks took them; they are judged as they are, not
 * cleaned again. `options.rateUntilMs`: the rate is measured only up to
 * then, the play window's end, while the repeats, the steps
 * back and the readable count take every reading given: a screenshot that
 * took seconds to come back after the window says nothing of the play's
 * speed, but a frame standing still there is still a freeze. The rate's
 * steady start (`steadyFrom`) is looked for among the window's readings
 * alone; with no run there, the window is timed from its first reading.
 *
 * Each screenshot was read off the glass at an unknown moment inside its
 * capture window (`askedMs` to `returnedMs`), so the play is slow only when
 * even the fastest rate the windows allow — the frames advanced over the
 * last capture's ask less the first one's return — is below `minRate`
 * (`fastestRate`); a driver's own capture time (`capturedMs`) is exact. A
 * reading whose window is wider than `MAX_CAPTURE_WINDOW_MS` is no end
 * point of the rate where two narrower ones span the window (`spansWindow`),
 * and a run of one frame that holds one stands still only over the gap
 * from the first reading's window to the last's, when that gap is
 * `MAX_CAPTURE_WINDOW_MS` or longer. Readings with no
 * window are timed at `atMs`, as before.
 */
export function judgeCounter(
  readings: CounterReading[],
  rules: CounterRules = COUNTER_RULES,
  fps: number = PATTERN_FPS,
  options: { cleaned?: boolean; rateUntilMs?: number } = {}
): CounterVerdict {
  const cleaned = options.cleaned === true
  const numbered = readings.filter(
    (reading): reading is CounterReading & { frame: number } =>
      reading.frame != null
  )
  const read = cleaned ? numbered : withoutMisreads(numbered, fps)
  const readable = read.slice(steadyFrom(read))
  const narrow = (reading: CounterReading): boolean =>
    captureWindowMs(reading) <= MAX_CAPTURE_WINDOW_MS
  const repeats: CounterVerdict['repeats'] = []
  let backwards = 0
  for (let i = 1; i < readable.length; i++) {
    const before = readable[i - 1]
    const now = readable[i]
    if (now.frame < before.frame) backwards++
  }
  // A picture standing still: two narrow-window readings in a row of one
  // frame, timed by their middles. A capture that took seconds may have
  // read the glass at any moment in it, so a pair with a wide window is
  // evidence only when the glass cannot have been read inside one span
  // shorter than `MAX_CAPTURE_WINDOW_MS`: the last of the run was asked for
  // at least that long after the first came back, and the picture stood
  // still over that gap at least.
  const stood: CounterVerdict['repeats'] = []
  const still = readable.filter(narrow)
  for (let i = 1; i < still.length; i++) {
    if (still[i].frame === still[i - 1].frame)
      stood.push({
        fromMs: still[i - 1].atMs,
        toMs: still[i].atMs,
        frame: still[i].frame
      })
  }
  // A run of readings in a row of one frame, any of them wide, is timed
  // whole: from the latest the first can have been read to the earliest the
  // last can. Back-to-back slow captures leave no gap between neighbours,
  // but three of one frame still prove the middle one's span.
  for (let start = 0; start < readable.length;) {
    let end = start
    while (
      end + 1 < readable.length &&
      readable[end + 1].frame === readable[start].frame
    )
      end++
    const run = readable.slice(start, end + 1)
    start = end + 1
    if (run.length < 2 || run.every(narrow)) continue
    const first = run[0]
    const last = run[run.length - 1]
    const fromMs = first.capturedMs ?? first.returnedMs ?? first.atMs
    const toMs = last.capturedMs ?? last.askedMs ?? last.atMs
    if (toMs - fromMs >= MAX_CAPTURE_WINDOW_MS)
      stood.push({ fromMs, toMs, frame: first.frame })
  }
  stood.sort((a, b) => a.fromMs - b.fromMs)
  for (const one of stood) {
    const last = repeats[repeats.length - 1]
    if (last?.frame === one.frame && one.fromMs <= last.toMs) {
      last.toMs = Math.max(last.toMs, one.toMs)
    } else {
      repeats.push({ ...one })
    }
  }
  // The rate is timed from where steady play begins among the window's own
  // readings: a run that only finishes after the window says nothing of
  // the play in it, and a crawl through the window is timed whole.
  // Its end points are the narrow-window readings nearest the window's
  // ends, where there are two and neither leaves more than
  // `MAX_CAPTURE_WINDOW_MS` of the window untimed: a capture that took
  // seconds is no exact time to time it from, but play the narrow ones do
  // not span is still judged, through every reading and `fastestRate`.
  const inWindow = read.filter(
    reading => reading.atMs <= (options.rateUntilMs ?? Infinity)
  )
  const narrowInWindow = inWindow.filter(narrow)
  const windowed =
    narrowInWindow.length >= 2 &&
    spansWindow(
      inWindow,
      narrowInWindow[0],
      narrowInWindow[narrowInWindow.length - 1]
    )
      ? narrowInWindow
      : inWindow
  const timed = windowed.slice(steadyFrom(windowed))
  const first = timed[0]
  const last = timed[timed.length - 1]
  const rate =
    timed.length >= 2 && last.atMs > first.atMs
      ? (last.frame - first.frame) / (((last.atMs - first.atMs) / 1000) * fps)
      : null
  const timing: RateTiming =
    rate == null
      ? 'midpoint'
      : first.capturedMs != null && last.capturedMs != null
        ? 'capture'
        : [first, last].some(
              one => one.capturedMs != null || one.askedMs != null
            )
          ? 'window'
          : 'midpoint'
  let fastestRate: number | null = null
  if (rate != null) {
    // The shortest time between the two captures their windows allow.
    const from = first.capturedMs ?? first.returnedMs ?? first.atMs
    const to = last.capturedMs ?? last.askedMs ?? last.atMs
    fastestRate =
      to > from
        ? (last.frame - first.frame) / (((to - from) / 1000) * fps)
        : null
  }
  const reasons: string[] = []
  if (readable.length < rules.minReadable) {
    reasons.push(`only ${readable.length} readable counter samples`)
  }
  if (repeats.length > 0) {
    reasons.push(
      `counter stood still ${repeats
        .map(
          repeat =>
            `at frame ${repeat.frame} for ≥${repeat.toMs - repeat.fromMs} ms`
        )
        .join(', ')}`
    )
  }
  if (backwards > 0) reasons.push(`counter went backwards ${backwards} times`)
  if (fastestRate != null && fastestRate < rules.minRate && rate != null) {
    reasons.push(
      timing === 'window'
        ? `played at ${rate.toFixed(2)}× real time (at most ${fastestRate.toFixed(2)}× over the screenshots' capture windows)`
        : timing === 'capture'
          ? `played at ${fastestRate.toFixed(2)}× real time (by the driver's capture times)`
          : `played at ${rate.toFixed(2)}× real time`
    )
  }
  return {
    rate,
    fastestRate,
    rateTiming: timing,
    repeats,
    backwards,
    readable: readable.length,
    unreadable: readings.length - readable.length,
    pass: reasons.length === 0,
    reasons
  }
}
