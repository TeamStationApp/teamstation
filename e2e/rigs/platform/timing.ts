/**
 * The offline specs' clock arithmetic, pure: a recording's frames against
 * the instant a tap was sent, the stalled link's offline-line windows, and
 * the swap's budget. Every time is ms since 1970 on the runner's clock.
 *
 * A frame has up to three times. From the recording's start (`frameTimesMs`): a
 * device can begin drawing its recording after its start is answered, so
 * this time can read early, and a frame read as before the tap may have
 * been drawn after it. From the recording's stop (`provenBefore`): the last
 * frame is drawn before the stop is answered, so this time is the latest
 * the frame can have been drawn, and a frame it puts before the tap was.
 * The tap is timed before it is sent. So a swap is timed at the least: on a
 * phone whose recording begins late its time reads short by as much. From the
 * first frame a tap changed (`stallDeadline`): that frame is drawn after the
 * tap was sent, so this time is the earliest a frame can have been drawn. The
 * stall deadline uses this one and the one from the stop, never the first.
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
 * recording's stop was answered. `endSeconds` is a moment the recording was
 * still running, which counts where it is past the last frame. Were it later
 * than the recording's real end, this time would read early by as much: the
 * stall deadline passes the start of the last packet, which never is, and
 * the swap its container's length, which can be.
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

/** A screenshot read for the line, taken between its asking and its answer. */
export interface FilmShot {
  askedAtMs: number
  /** How long it took to be answered. */
  tookMs: number
  /** How much of the line's band is lit, 0 to 1. */
  lit: number
}

/** A recording read for the stall deadline's offline line. */
export interface LineFilm {
  ptsSeconds: number[]
  /** How much of the line's band is lit in each frame, 0 to 1. */
  lit: number[]
  /** The undo card in each frame: a gray crop. */
  card: Uint8Array[]
  /** When the recording's start was asked for: no frame was drawn before. */
  startAskedAtMs: number
  /** When the recording's stop was answered. */
  stoppedAtMs: number
  /**
   * A moment the recording was still running, which its sound can take past
   * the last frame. Never later than its real end: the latest times would
   * read early, and a late line could pass.
   */
  endSeconds?: number
  /** The screenshot asked for at the end, while the recording still ran. */
  endShot: FilmShot
  /** The screenshot asked for once the line may show. */
  earlyShot: FilmShot
}

/** When the stall was answered, the pitch's tap sent and that tap answered. */
export interface PitchTimes {
  stalledAtMs: number
  tappedAtMs: number
  pitchedAtMs: number
}

/** The pitch's first frame, or why there is none. */
export interface PitchFrame {
  index?: number
  /** The card's largest difference up to the reference. */
  still?: number
  /** The card's difference at the change. */
  changed?: number
  unproven?: string
}

/** When a moment was at the soonest and at the latest, where that is known. */
export interface LineSpan {
  earliest?: number
  latest?: number
}

/**
 * One moment beside the line's arrival, in ms after the stall and the pitch.
 * A screenshot has no index and no latest time; a frame has no earliest time
 * when the pitch's first frame is not found.
 */
export interface LineFrame {
  index?: number
  stall: LineSpan
  pitch: LineSpan
}

export interface StallVerdict {
  /** The line is absent long enough. Undefined when neither way is proven. */
  absentEarly?: boolean
  /** The line shows in time. Undefined when neither way is proven. */
  shownInTime?: boolean
  pitchFrame: PitchFrame
  lastWithout?: LineFrame
  firstWith?: LineFrame
  /** Why the recording proves nothing, or not enough. */
  unproven?: string
  detail: string
}

/**
 * By how much of 255, on the mean, the undo card differs from how it read
 * before the tap once the pitch is drawn. A card nothing touched stayed
 * within 2.0 in the bench's recordings; the pitch's first frame differed by
 * 4.6 or more. A frame it misses only makes the earliest times read earlier.
 */
export const CARD_CHANGED = 4

/** Why the frames have no sure time, when they have none. */
function unreadable({ ptsSeconds, lit, card }: LineFilm): string | undefined {
  const n = ptsSeconds.length
  if (lit.length !== n || card.length !== n)
    return `${lit.length} shares and ${card.length} crops for ${n} presentation times`
  return n === 0 ? 'the recording has no frames' : undefined
}

/**
 * The first frame the pitch changed: the first whose undo card differs from
 * the reference by more than `CARD_CHANGED`. The reference is the last
 * frame proven drawn before the tap, placed back from the recording's stop.
 * The change must last: the card shows the last play, and nothing but the
 * pitch changes it.
 */
export function pitchFrame(film: LineFilm, tappedAtMs: number): PitchFrame {
  const unread = unreadable(film)
  if (unread != null) return { unproven: unread }
  const { ptsSeconds, card, stoppedAtMs, endSeconds } = film
  let reference = ptsSeconds.length - 1
  while (
    reference >= 0 &&
    latestTimeMs(ptsSeconds, stoppedAtMs, reference, endSeconds) >= tappedAtMs
  )
    reference--
  if (reference < 0) return { unproven: LATE_START }
  const change = card.map(crop => meanDifference(crop, card[reference]))
  const still = Math.max(...change.slice(0, reference + 1))
  if (still > CARD_CHANGED)
    return {
      still,
      unproven: `the undo card moved by ${still.toFixed(1)} before the pitch`
    }
  const after = change.slice(reference + 1)
  const first = after.findIndex(by => by > CARD_CHANGED)
  if (first < 0)
    return {
      still,
      unproven: `the pitch never changed the undo card: it differs by ${Math.max(0, ...after).toFixed(1)} at most`
    }
  const changed = after[first]
  const least = Math.min(...after.slice(first))
  if (least <= CARD_CHANGED)
    return {
      still,
      changed,
      unproven: `the undo card changed by ${changed.toFixed(1)} and went back to within ${least.toFixed(1)}`
    }
  return { index: reference + 1 + first, still, changed }
}

/** A span in words: a bound that is not known is left out. */
const spanText = ({ earliest, latest }: LineSpan): string =>
  earliest == null
    ? `${latest ?? 'unknown'} ms at the latest`
    : latest == null
      ? `${earliest} ms or more`
      : `${earliest} to ${latest} ms`

const frameText = (
  what: string,
  frame: LineFrame | undefined,
  shot = ''
): string =>
  frame == null
    ? `no ${what}`
    : `${what}: ${frame.index == null ? shot : `frame ${frame.index}`}, ${spanText(frame.stall)} after the stall, ${spanText(frame.pitch)} after the pitch`

/**
 * A moment on the runner's clock beside the stall and the pitch. An infinite
 * bound is not known, and left out.
 */
function lineFrame(
  at: PitchTimes,
  earliestMs: number,
  latestMs = Infinity,
  index?: number
): LineFrame {
  const after = (fromMs: number): LineSpan => ({
    ...(Number.isFinite(earliestMs) ? { earliest: earliestMs - fromMs } : {}),
    ...(Number.isFinite(latestMs) ? { latest: latestMs - fromMs } : {})
  })
  return {
    ...(index == null ? {} : { index }),
    stall: after(at.stalledAtMs),
    pitch: after(at.pitchedAtMs)
  }
}

/** What is wrong with a film, by `stallDeadline`'s reading of it. */
interface LineFaults {
  /** Why the pitch's first frame is not found. */
  pitch?: string
  /** The line, or another notice, was or may have been up before the stall. */
  upBefore?: 'was' | 'may have been'
  /** Only a screenshot shows the line. */
  lost: boolean
  /** A screenshot had the line before the last frame without it. */
  shownBefore: boolean
}

/** Why a film proves too little: its faults, else the limits left open. */
function whyUnproven(
  { pitch, upBefore, lost, shownBefore }: LineFaults,
  open: string[]
): string | undefined {
  const faults: string[] = []
  if (pitch != null) faults.push(pitch)
  if (upBefore != null)
    faults.push(
      `the line, or another notice, ${upBefore} up before the link stalled: which frame is the line's first is not known`
    )
  if (lost)
    faults.push(
      'no frame shows the line and a screenshot does: the recording lost it'
    )
  else if (shownBefore)
    faults.push(
      'a screenshot shows the line before a frame without it: the recording lost it'
    )
  if (faults.length > 0) return faults.join('; ')
  return open.length > 0
    ? `the recording does not prove ${open.join(', nor ')}`
    : undefined
}

const noPitchText = (pitch: PitchFrame): string =>
  `no first frame of the pitch: ${pitch.unproven}`

/** The pitch's first frame of `frames`, with its card's two differences. */
const pitchText = (pitch: PitchFrame, frames: number): string =>
  pitch.index == null
    ? noPitchText(pitch)
    : `the pitch's first frame is ${pitch.index} of ${frames}, its undo card ${pitch.changed?.toFixed(1)} from before the tap (${pitch.still?.toFixed(1)} at most until then)`

/** No, yes, or undefined when neither is proven: what is broken never holds. */
const proven = (holds: boolean, broken: boolean): boolean | undefined =>
  broken ? false : holds ? true : undefined

/**
 * The stall deadline's two limits, from a recording: the offline line is
 * absent until `absentMs` after the stall and shows by `shownMs` after the
 * pitch, both edges included. Each frame has a latest time, placed back from
 * the recording's stop, and an earliest: the tap's, plus how long the frame
 * comes after the pitch's first frame, which was drawn after the tap was
 * sent. Neither uses when the recording's start was answered. A limit holds
 * or is broken only where those times prove it. Without the pitch's first
 * frame no frame has an earliest time: nothing holds and the late limit is
 * open, but a line whose latest time is too soon still breaks the early one.
 *
 * The line arrives between the last frame without it and the first with it.
 * It arrived after the stall only when that last frame without it was drawn at
 * or after the stall, by its earliest time or by when the recording's start
 * was asked for. Otherwise something else may have been up by then, and which
 * later frame is the line is not guessed: nothing is proven.
 *
 * A line in no frame is absent until the screenshot at the end when both
 * screenshots are dark. When either is lit the recording lost the line, and
 * proves only that it came late, where its last frame was drawn past that
 * limit. A lit screenshot answered before a frame without the line was drawn
 * shows that the line had come before it: that frame then proves nothing.
 *
 * A recording may draw nothing for seconds before the line. The early
 * screenshot, asked for once the line may show, then stands in for the last
 * frame without it when it is dark, for the first limit only. It counts only
 * when the line, once in a frame, stays: in every later frame and in the
 * screenshot at the end, and in no frame proven drawn before the early one
 * was asked for. A line that came and went could have come before it. A lit
 * one says nothing more, as it may have been taken long after it was asked for.
 */
export function stallDeadline(
  film: LineFilm,
  at: PitchTimes,
  {
    absentMs = STALL_ABSENT_MS,
    shownMs = STALL_SHOWN_MS,
    litAt = 0.5
  }: { absentMs?: number; shownMs?: number; litAt?: number } = {}
): StallVerdict {
  const pitch = pitchFrame(film, at.tappedAtMs)
  const unread = unreadable(film)
  if (unread != null)
    return { pitchFrame: pitch, unproven: unread, detail: noPitchText(pitch) }
  const { ptsSeconds, lit, endShot, earlyShot } = film
  const isLit = (shot: FilmShot): boolean => shot.lit > litAt
  /** When frame `index` was drawn at the soonest, frame `from` at `fromMs`. */
  const soonest = (index: number, from: number, fromMs: number): number =>
    fromMs + Math.round((ptsSeconds[index] - ptsSeconds[from]) * 1000)
  const earliestMs = (index: number): number =>
    pitch.index == null ? -Infinity : soonest(index, pitch.index, at.tappedAtMs)
  const latestMs = (index: number): number =>
    latestTimeMs(ptsSeconds, film.stoppedAtMs, index, film.endSeconds)

  // Every time is on the runner's clock, and infinite where it is not known.
  const first = lit.findIndex(share => share > litAt)
  const lastDark = (first < 0 ? lit.length : first) - 1
  const never = first < 0 && !isLit(earlyShot) && !isLit(endShot)
  const lost = first < 0 && !never
  const darkFrom = lastDark < 0 ? -Infinity : earliestMs(lastDark)
  const withoutFrom = never ? endShot.askedAtMs : darkFrom
  const litBy = first < 0 ? Infinity : latestMs(first)
  const arrived =
    first > 0 &&
    (darkFrom >= at.stalledAtMs ||
      soonest(lastDark, 0, film.startAskedAtMs) >= at.stalledAtMs)
  const upBefore = first >= 0 && !arrived
  const shownBefore = [earlyShot, endShot].some(
    shot => isLit(shot) && shot.askedAtMs + shot.tookMs < withoutFrom
  )
  const earlyCounts =
    !isLit(earlyShot) &&
    isLit(endShot) &&
    arrived &&
    lit.slice(first).every(share => share > litAt) &&
    litBy >= earlyShot.askedAtMs &&
    earlyShot.askedAtMs > withoutFrom
  const absentFrom = earlyCounts ? earlyShot.askedAtMs : withoutFrom

  const placed = pitch.index != null && !upBefore
  const mayShowMs = at.stalledAtMs + absentMs
  const mustShowMs = at.pitchedAtMs + shownMs
  const absentEarly = proven(
    placed && !lost && !shownBefore && absentFrom >= mayShowMs,
    arrived && litBy < mayShowMs
  )
  const shownInTime = proven(
    placed && litBy <= mustShowMs,
    placed && !shownBefore && withoutFrom > mustShowMs
  )

  const open: string[] = []
  if (absentEarly == null)
    open.push(`whether the line is absent until ${absentMs} ms after the stall`)
  if (shownInTime == null)
    open.push(`whether it shows by ${shownMs} ms after the pitch`)
  const unproven = whyUnproven(
    {
      pitch: pitch.unproven,
      upBefore: !upBefore
        ? undefined
        : litBy < at.stalledAtMs
          ? 'was'
          : 'may have been',
      lost,
      shownBefore
    },
    open
  )
  const frameAt = (index: number): LineFrame | undefined =>
    index < 0
      ? undefined
      : lineFrame(at, earliestMs(index), latestMs(index), index)
  const drawnWithout = never
    ? lineFrame(at, endShot.askedAtMs)
    : frameAt(lastDark)
  const early = earlyCounts ? lineFrame(at, earlyShot.askedAtMs) : undefined
  const lastWithout = early ?? drawnWithout
  const firstWith = frameAt(first)
  return {
    ...(absentEarly == null ? {} : { absentEarly }),
    ...(shownInTime == null ? {} : { shownInTime }),
    pitchFrame: pitch,
    ...(lastWithout == null ? {} : { lastWithout }),
    ...(firstWith == null ? {} : { firstWith }),
    ...(unproven == null ? {} : { unproven }),
    detail: [
      pitchText(pitch, ptsSeconds.length),
      frameText(
        'last without the line',
        drawnWithout,
        'the screenshot at the end'
      ),
      ...(early == null
        ? []
        : [frameText('and still without it', early, 'the early screenshot')]),
      frameText('first with the line', firstWith),
      `limits: absent until ${absentMs} ms after the stall, shown by ${shownMs} ms after the pitch`
    ].join('; ')
  }
}
