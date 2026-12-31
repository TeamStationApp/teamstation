/**
 * The offline specs' clock arithmetic, pure: a recording's frames against
 * the instant a tap was sent, the stalled link's offline-line windows, and
 * the swap's budget. Every time is ms since 1970 on the runner's clock.
 *
 * A frame has two times. From the recording's start (`frameTimesMs`): a
 * device can begin drawing its recording after its start is answered, so
 * this time can read early, and a frame read as before the tap may have
 * been drawn after it. From the recording's stop (`provenBefore`): the last
 * frame is drawn before the stop is answered, so this time is the latest
 * the frame can have been drawn, and a frame it puts before the tap was.
 * The tap is timed before it is sent. So a swap is timed at the least: on a
 * phone whose recording begins late its time reads short by as much.
 */

/** When after the tap the scorer is taken as settled, to compare frames with. */
export const SETTLED_MS = 2500
/**
 * How long after the tap the sheet must be gone and the sides exchanged: a
 * sanity bound, not a speed. A swap drawn from the phone's own copy takes
 * about a second, more on a slower phone (develop's own median on a bench
 * iOS 27 phone is 1,017 ms); one that waits on the dropped or stalled link
 * waits until its request gives up, past STALL_ABSENT_MS. The bound is the
 * settled frame, the furthest the swap's recording looks. A swap timed on a
 * recording that began late reads short, and one tapped late in the held
 * request's wait would be inside the bound though it waited: swap-stalled
 * also asks that the swap was drawn, at the latest (`latestTimeMs`), before
 * that request gives up. How fast the swap
 * is, is a comparison with develop on the same phone, not a fixed limit.
 */
export const SWAP_MS = SETTLED_MS
/** Before this long after the stall, scoring's offline line is absent. */
export const STALL_ABSENT_MS = 9000
/** By this long after the stalled pitch, scoring's offline line shows. */
export const STALL_SHOWN_MS = 13000
/** Leaving scoring on a stalled link shows the event screen within this. */
export const EXIT_MS = 3000
/**
 * How long after the Save tag tap returns its editor must be gone, on a
 * link stalled 30 s each way: a sanity bound, not a speed. A save that
 * queues closes the editor at once (on a bench iOS 27 phone, develop and
 * #539's build were both gone by the first read after the tap), and the
 * tap's own round trip to the phone is not counted. One read of the screen
 * takes up to about 5 s there, so the bound leaves room for two more; one
 * that waits on the stalled link stays open until its request gives up.
 */
export const TAG_CLOSE_MS = 15000
/** A stalled connection is replaced: the queue drains within this of the clear. */
export const DRAIN_MS = 45000

/** Each frame's time: the recording's start plus its presentation time. */
export function frameTimesMs(
  startedAtMs: number,
  ptsSeconds: number[]
): number[] {
  return ptsSeconds.map(pts => startedAtMs + Math.round(pts * 1000))
}

/**
 * The latest frame `i` can have been drawn: placed back from when the
 * recording's stop was answered. `endSeconds` is the recording's length,
 * which counts where it runs past the last frame.
 */
export function latestTimeMs(
  ptsSeconds: number[],
  stoppedAtMs: number,
  i: number,
  endSeconds?: number
): number {
  const lastPts = Math.max(...ptsSeconds, endSeconds ?? -Infinity)
  return stoppedAtMs - Math.round((lastPts - ptsSeconds[i]) * 1000)
}

/**
 * The last frame proven drawn before the tap, or -1 when none is: the last
 * frame before the tap by `times` (from the recording's start) whose latest
 * time, placed back from the stop by its presentation time
 * (`stoppedAtMs - (end - pts)`), is also before the tap. `end` is the
 * recording's length (`endSeconds`, its container's duration) when it runs
 * past the last frame, else that frame's time: the recording ends by the
 * time its stop is answered, and an iPhone's adds no frame while the screen
 * holds still, so its last frame can be well before its end (1.5 s in one
 * run, which proved no frame before the tap).
 */
export function provenBefore(
  times: number[],
  ptsSeconds: number[],
  stoppedAtMs: number,
  tapAt: number,
  endSeconds?: number
): number {
  if (ptsSeconds.length !== times.length)
    throw new Error(
      `${times.length} frame times for ${ptsSeconds.length} presentation times`
    )
  for (let i = lastBefore(times, tapAt); i >= 0; i--) {
    if (latestTimeMs(ptsSeconds, stoppedAtMs, i, endSeconds) < tapAt) return i
  }
  return -1
}

/** Why a swap is not timed when no frame is proven before the tap. */
export const LATE_START =
  'no frame is proven before the tap: the recording started late, or its stop was answered late'

/** The last frame before the tap, or -1 when the recording begins after it. */
export function lastBefore(times: number[], tapAt: number): number {
  return times.filter(time => time < tapAt).length - 1
}

/** The last frame by `settledMs` after the tap: the settled screen. */
export function settledIndex(
  times: number[],
  tapAt: number,
  settledMs = SETTLED_MS
): number {
  return times.reduce(
    (at, time, i) => (time <= tapAt + settledMs ? i : at),
    times.length - 1
  )
}

/** Mean absolute difference of two equal-sized gray crops. */
export function meanDifference(a: Uint8Array, b: Uint8Array): number {
  if (a.length !== b.length) throw new Error('the crops differ in size')
  let sum = 0
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i])
  return a.length === 0 ? 0 : sum / a.length
}

/** One area of the screen, cropped out of every frame of a recording. */
export interface FrameRegion {
  what: string
  /** Its crop in each frame, in frame order. */
  crops: Uint8Array[]
  /** Must it change across the tap for the recording to show the swap? */
  mustChange: boolean
}

export interface SwapFrame {
  /** ms from the tap to the first frame with the swap drawn. */
  ms?: number
  /** That frame's index. */
  index?: number
  /** No frame is proven before the tap: the harness's fault, not the app's. */
  lateStart?: true
  detail: string
}

/**
 * The first frame after the tap in which every region matches the settled
 * frame, within 8% of how far it was from it before the tap (and at least
 * a mean of 2); at worst the settled frame itself. The frame before the tap
 * compared with is `proven` (from `provenBefore`) when given, else the last
 * before it by `times`; frames after the tap are timed by `times`. Answers
 * no `ms` when the recording cannot show it: no frame before the tap (with
 * `proven` -1, `lateStart` and `LATE_START`), too few after, or a region
 * that should change and did not.
 */
export function swapFrame(
  times: number[],
  tapAt: number,
  regions: FrameRegion[],
  settledMs = SETTLED_MS,
  proven?: number
): SwapFrame {
  const n = times.length
  for (const region of regions) {
    if (region.crops.length !== n)
      return {
        detail: `${region.what} has ${region.crops.length} crops for ${n} frames`
      }
  }
  if (proven != null && proven < 0)
    return { lateStart: true, detail: LATE_START }
  const before = lastBefore(times, tapAt)
  if (before < 0 || n - before < 3)
    return {
      detail: `the recording has ${before + 1} frames before the tap and ${n - before - 1} after`
    }
  const reference = proven ?? before
  const last = Math.max(before + 2, settledIndex(times, tapAt, settledMs))
  const spans = regions.map(region => ({
    ...region,
    span: meanDifference(region.crops[reference], region.crops[last])
  }))
  const still = spans.filter(region => region.mustChange && region.span < 3)
  if (still.length > 0)
    return {
      detail: `the recording does not show the swap: ${spans.map(r => `${r.what} ${r.span.toFixed(1)}`).join(', ')}`
    }
  const done = (i: number): boolean =>
    spans.every(
      region =>
        meanDifference(region.crops[i], region.crops[last]) <=
        Math.max(2, region.span * 0.08)
    )
  // The settled frame matches itself, so a frame is always found by it.
  let i = before + 1
  while (i < last && !done(i)) i++
  const ms = times[i] - tapAt
  return {
    ms,
    index: i,
    detail: `the swap is drawn at frame ${i} of ${n}, ${ms} ms or more after the tap was sent (frame ${reference} was ${proven == null ? 'the last' : 'the last proven'} before it)`
  }
}

/** Whether a measured time is inside its budget. */
export function withinBudget(
  ms: number | undefined,
  budgetMs: number
): boolean {
  return ms != null && ms >= 0 && ms <= budgetMs
}

/** One screenshot of the band where scoring draws its offline line. */
export interface LineSample {
  /** ms after the stall the screenshot was asked for. */
  stall: number
  /** ms after the stalled pitch. */
  pitch: number
  /** The share of the band lit by the line, 0 to 1. */
  lit: number
}

export interface StallVerdict {
  /** No sample before `absentMs` after the stall shows the line. */
  absentEarly: boolean
  /** The first sample that shows it, if any. */
  firstShown?: LineSample
  /** It shows by `shownMs` after the pitch. */
  shownInTime: boolean
  detail: string
}

/**
 * The stall deadline's two windows: the offline line is absent until
 * `absentMs` after the stall (at least one sample is taken there) and
 * shows by `shownMs` after the pitch, its edge included.
 */
export function stallDeadline(
  samples: LineSample[],
  absentMs = STALL_ABSENT_MS,
  shownMs = STALL_SHOWN_MS,
  litAt = 0.5
): StallVerdict {
  const early = samples.filter(sample => sample.stall < absentMs)
  const firstShown = samples.find(sample => sample.lit > litAt)
  const absentEarly =
    early.length > 0 && early.every(sample => sample.lit <= litAt)
  const shownInTime = firstShown != null && firstShown.pitch <= shownMs
  return {
    absentEarly,
    ...(firstShown == null ? {} : { firstShown }),
    shownInTime,
    detail: `${early.length} samples before ${absentMs} ms from the stall, ${early.filter(sample => sample.lit > litAt).length} with the line; ${firstShown == null ? 'never shown' : `first shown ${firstShown.stall} ms after the stall, ${firstShown.pitch} ms after the pitch`}`
  }
}
