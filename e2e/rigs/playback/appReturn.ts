import type { PNG } from 'pngjs'

import {
  COUNTER_RULES,
  type CounterReading,
  type CounterVerdict,
  judgeCounter,
  withoutMisreads
} from './counter'
import {
  analyzeMotion,
  MOTION_RULES,
  type MotionSample,
  type MotionVerdict,
  PLAYING_ADVANCE,
  type Rect
} from './motion'
import { PATTERN_FPS } from './testPattern'
import { STEP_RULES } from './verdict'

/**
 * What the burned-in counter says of a picture its viewer left and came back
 * to, kept apart from the phone so each judgement can be tested on its own.
 */

type Numbered = CounterReading & { frame: number }

const numbered = (readings: readonly CounterReading[]): Numbered[] =>
  readings.filter((one): one is Numbered => one.frame != null)

/**
 * What is wrong with a picture that was readable before leaving and showed
 * nothing readable within `budgetMs` of the app being shown: a card that is
 * black is a failed return, not one that was not measured. Null when it was
 * readable in time, or when no picture was taken at all.
 */
function unseen(
  after: readonly CounterReading[],
  shownAtMs: number,
  budgetMs: number
): string | null {
  const last = after.at(-1)
  if (last == null) return null
  const first = after.find(one => one.frame != null && one.atMs >= shownAtMs)
  if (first != null && first.atMs <= shownAtMs + budgetMs) return null
  return `black or unreadable for ${Math.round((first ?? last).atMs - shownAtMs)} ms after the app was shown`
}

/** A stretch with nothing readable, after something was. */
export interface BlackGap {
  /** When something was last read, and next; or the film's end. */
  fromMs: number
  toMs: number
  /** When it was looked at and not read. */
  unreadAtMs: number[]
  /** It was read again before the film ended. */
  over: boolean
}

/** Every such stretch since `sinceMs`. */
export function blackGaps(
  readings: readonly CounterReading[],
  sinceMs: number
): BlackGap[] {
  const gaps: BlackGap[] = []
  let seenAtMs: number | null = null
  let gap: BlackGap | null = null
  for (const { atMs, frame } of readings) {
    if (atMs < sinceMs) continue
    if (gap != null) gap.toMs = atMs
    if (frame != null) {
      if (gap != null) gap.over = true
      gap = null
      seenAtMs = atMs
    } else if (gap != null) gap.unreadAtMs.push(atMs)
    else if (seenAtMs != null) {
      gap = { fromMs: seenAtMs, toMs: atMs, unreadAtMs: [atMs], over: false }
      gaps.push(gap)
    }
  }
  return gaps
}

/**
 * Whether `gap` is a black picture, looking at it from `sinceMs` on: longer
 * than a picture may stand still (`MOTION_RULES.freezeMs`), and unread more
 * than once. A counter misread once is no black picture, however far apart
 * the screenshots are. In 384 films of returns the longest stretch unread
 * while the picture was up was 200 ms.
 */
function isBlack(gap: BlackGap, sinceMs = -Infinity): boolean {
  return (
    gap.toMs - Math.max(gap.fromMs, sinceMs) > MOTION_RULES.freezeMs &&
    gap.unreadAtMs.filter(atMs => atMs >= sinceMs).length > 1
  )
}

/**
 * What is wrong with a picture that was readable after the return and then
 * went black. The first thing readable can be the phone's own snapshot of the
 * app, with a black gap between it and the player's picture, so:
 *
 * - a gap that is over by `limitAtMs`, the end of the step's start limit, is
 *   the start still going on, and no fault: the step's output says how long
 *   it was (`gapLine`);
 * - from `limitAtMs` on, a black picture (`isBlack`) is a failed return,
 *   whether it comes back or not;
 * - one still black as the film ends has failed whenever that began, within
 *   the start limit too.
 *
 * Only a step that allows a reload, and has the stack's word that there was
 * one, gives a later `limitAtMs`: that of the reload.
 */
function wentBlack(
  after: readonly CounterReading[],
  shownAtMs: number,
  limitAtMs: number
): string[] {
  const gap = blackGaps(after, shownAtMs).find(one =>
    isBlack(one, one.over ? limitAtMs : undefined)
  )
  if (gap == null) return []
  const { fromMs, toMs, over } = gap
  return [
    `went black ${Math.round(fromMs - shownAtMs)} ms after the app was shown, for ${Math.round(toMs - fromMs)} ms${over ? '' : ', to the end of the film'}`
  ]
}

/** The black gaps after the return, for the log; null when there is none. */
export function gapLine(
  after: readonly CounterReading[],
  shownAtMs: number
): string | null {
  const gaps = blackGaps(after, shownAtMs).filter(
    one => one.unreadAtMs.length > 1
  )
  if (gaps.length === 0) return null
  return gaps
    .map(
      ({ fromMs, toMs }) =>
        `${Math.round(toMs - fromMs)} ms from ${Math.round(fromMs - shownAtMs)} ms`
    )
    .join(', ')
}

/** A second's grace on where a picture may have stopped. */
export const PLACE_SLACK_MS = 1000

/** How far apart two tiles' frames may be and still play together. */
export const TOGETHER_FRAMES = PATTERN_FPS / 2

const frames = (ms: number): number => (Math.max(0, ms) * PATTERN_FPS) / 1000

/** Readings in a row that must move at real speed to count as playing. */
const RUN_STEPS = 3

/** A film's own picture rate can put a reading this many frames ahead. */
const STEP_SLACK_FRAMES = 4

/** Whether the counter moved on from `from` to `to` at about real speed. */
function advanced(from: Numbered, to: Numbered): boolean {
  const spent = frames(to.atMs - from.atMs)
  const gained = to.frame - from.frame
  return (
    spent > 0 &&
    gained >= PLAYING_ADVANCE.min * spent &&
    gained <= PLAYING_ADVANCE.max * spent + STEP_SLACK_FRAMES
  )
}

/**
 * The first reading that begins a run at real speed; -1 when none does. A
 * frame a reload draws before its seek back lands, or a picture that starts
 * and is stopped within a few frames, begins none.
 */
function runFrom(read: readonly Numbered[]): number {
  return read.findIndex(
    (_, i) =>
      i + RUN_STEPS < read.length &&
      Array.from({ length: RUN_STEPS }, (_step, n) =>
        advanced(read[i + n], read[i + n + 1])
      ).every(Boolean)
  )
}

/**
 * How long after `sinceMs` the run at `from` began: as far before its second
 * reading as the frames gained take to play, but not before its first.
 */
function startOf(
  read: readonly Numbered[],
  from: number,
  sinceMs: number
): number {
  const gained = read[from + 1].frame - read[from].frame
  return Math.round(
    Math.max(
      read[from].atMs,
      read[from + 1].atMs - (gained / PATTERN_FPS) * 1000
    ) - sinceMs
  )
}

/** Where the picture went in the readings: when it moved first and last. */
export interface Movement {
  /** The first and the last frame read; null when none was. */
  first: number | null
  last: number | null
  /** ms after the return of the last reading before the picture first moved on. */
  movedFromMs: number | null
  /** ms after the return of the first reading to show the last frame. */
  lastNewMs: number | null
  /**
   * The last frame was still new at the last reading: it had not stopped, nor
   * gone black.
   */
  moving: boolean
}

/**
 * How the picture moved after a return at `returnedAtMs`. A player that
 * starts by itself and is stopped a moment later moved from `movedFromMs` to
 * `lastNewMs` and is not `moving`.
 */
export function movementOf(
  readings: readonly CounterReading[],
  returnedAtMs: number
): Movement {
  const read = numbered(readings)
  const last = read.at(-1)
  if (last == null)
    return {
      first: null,
      last: null,
      movedFromMs: null,
      lastNewMs: null,
      moving: false
    }
  const change = read.findIndex(
    (one, i) => i > 0 && one.frame !== read[i - 1].frame
  )
  const settled = read.findIndex((_, i) =>
    read.slice(i).every(one => one.frame === last.frame)
  )
  return {
    first: read[0].frame,
    last: last.frame,
    movedFromMs: change < 0 ? null : read[change - 1].atMs - returnedAtMs,
    lastNewMs: read[settled].atMs - returnedAtMs,
    moving:
      settled === read.length - 1 &&
      change >= 0 &&
      !blackGaps(readings, -Infinity).some(one => !one.over && isBlack(one))
  }
}

/**
 * A return's film with every number before the app is in place turned
 * unread. While its window slides in, the counter's last digits can lie
 * outside the box and the rest read as a smaller number (1428 as 142). The
 * app is in place at the first two pictures in a row that agree: one frame,
 * or one moved on from the other at about real speed.
 */
export function onceInPlace<T extends CounterReading>(film: readonly T[]): T[] {
  const from = film.findIndex((one, i) => {
    const next = film[i + 1]
    if (one.frame == null || next?.frame == null) return false
    const [a, b] = numbered([one, next])
    return a.frame === b.frame || advanced(a, b)
  })
  return film.map((one, i) =>
    from >= 0 && i >= from ? one : { ...one, frame: null }
  )
}

/**
 * The film of leaving, with every number after the app was last in place
 * turned unread: `onceInPlace`, backwards, for the window sliding away.
 */
export function untilGone<T extends CounterReading>(film: readonly T[]): T[] {
  const last = film.findLastIndex((one, i) => {
    const before = film[i - 1]
    if (one.frame == null || before?.frame == null) return false
    const [a, b] = numbered([before, one])
    return a.frame === b.frame || advanced(a, b)
  })
  return film.map((one, i) => (i <= last ? one : { ...one, frame: null }))
}

/** A picture as a grid of mean brightnesses, `CELLS.across` a row, 0-255. */
export type Cells = readonly number[]
const CELLS = { across: 36, down: 72 } as const
/** Every which pixel, across and down, is looked at. */
const CELL_STEP = 3

/** The picture's brightness, cell by cell, whatever its size. */
export function cellsOf(
  picture: Pick<PNG, 'width' | 'height' | 'data'>
): Cells {
  const { width, height, data } = picture
  const count = CELLS.across * CELLS.down
  const sums = new Array<number>(count).fill(0)
  const seen = new Array<number>(count).fill(0)
  for (let y = 0; y < height; y += CELL_STEP) {
    const row = Math.floor((y * CELLS.down) / height) * CELLS.across
    for (let x = 0; x < width; x += CELL_STEP) {
      const at = (y * width + x) * 4
      const cell = row + Math.floor((x * CELLS.across) / width)
      sums[cell] +=
        0.299 * data[at] + 0.587 * data[at + 1] + 0.114 * data[at + 2]
      seen[cell]++
    }
  }
  return sums.map((sum, cell) => (seen[cell] === 0 ? 0 : sum / seen[cell]))
}

/** The clock and the battery change by themselves: this much of the top. */
const STATUS_BAR = 0.06

/**
 * How far apart two pictures are, the mean over their cells, leaving out the
 * status bar and `playing`: the pictures that move, as shares of the screen.
 */
export function cellsApart(
  one: Cells,
  two: Cells,
  playing: readonly Rect[]
): number {
  let sum = 0
  let count = 0
  one.forEach((value, cell) => {
    const x = ((cell % CELLS.across) + 0.5) / CELLS.across
    const y = (Math.floor(cell / CELLS.across) + 0.5) / CELLS.down
    if (y < STATUS_BAR) return
    if (
      playing.some(
        ({ x: left, y: top, w, h }) =>
          x >= left && x <= left + w && y >= top && y <= top + h
      )
    )
      return
    sum += Math.abs(value - two[cell])
    count++
  })
  return count === 0 ? 0 : sum / count
}

/** One picture of a return's film: how far it is from each still screen. */
export interface ReturnPicture {
  atMs: number
  /** From what stood on the screen while the app was away. */
  fromAway: number
  /** From the app as it stood before it was left. */
  fromApp: number
}

/** At or under this, a film picture shows the still screen it is held to. */
export const SAME_SCREEN = { away: 4, app: 6 } as const

/** How long the launch may take to bring the app up. */
export const LAUNCH_LIMIT_MS = 15_000

/**
 * When the app replaced the other one on the screen, read off the film: the
 * first picture that no longer shows the other app, which counts only when a
 * later one, or it, shows the app as it was left. The player's start budget
 * runs from there, so a moment that cannot be told is a failure and never a
 * later guess: the film must open on the other app, and the two screens must
 * not look alike. A launch over `LAUNCH_LIMIT_MS` fails as the launch's.
 */
export function appShown(
  film: readonly ReturnPicture[],
  requestedAtMs: number,
  /** How far apart the two still screens are. */
  screensApart: number
): { shownAtMs: number | null; reasons: string[] } {
  const untold = (why: string): { shownAtMs: null; reasons: string[] } => ({
    shownAtMs: null,
    reasons: [`when the app came up cannot be told: ${why}`]
  })
  if (screensApart <= SAME_SCREEN.away + SAME_SCREEN.app)
    return untold('it looks like the screen it was away on')
  if (film.length === 0) return untold('the return was not filmed')
  if (film[0].fromAway > SAME_SCREEN.away)
    return untold('the film does not open on the screen it was away on')
  const gone = film.findIndex(one => one.fromAway > SAME_SCREEN.away)
  const app =
    gone >= 0 && film.slice(gone).some(one => one.fromApp <= SAME_SCREEN.app)
  if (!app)
    return {
      shownAtMs: null,
      reasons: [
        `the launch was not seen to bring the app up in ${film[film.length - 1].atMs - requestedAtMs} ms of film`
      ]
    }
  const shownAtMs = film[gone].atMs
  const tookMs = shownAtMs - requestedAtMs
  return {
    shownAtMs,
    reasons:
      tookMs > LAUNCH_LIMIT_MS
        ? [`the launch took ${tookMs} ms to bring the app up`]
        : []
  }
}

/**
 * What is wrong with the place `back` plays on from: before the last frame
 * read on leaving, or past what could have played until the app was away and
 * since `unseenSinceMs`, plus a second.
 */
function misplaced(
  left: Numbered,
  back: Numbered,
  awayAtMs: number,
  unseenSinceMs: number
): string[] {
  const latest =
    left.frame +
    frames(awayAtMs - left.atMs) +
    frames(back.atMs - unseenSinceMs) +
    frames(PLACE_SLACK_MS)
  if (back.frame < left.frame)
    return [`played on from frame ${back.frame}, before ${left.frame}`]
  if (back.frame > latest)
    return [
      `played on from frame ${back.frame}, past ${Math.round(latest)}, the furthest it could have stopped`
    ]
  return []
}

export interface PlayedOn {
  pass: boolean
  reasons: string[]
  /** The last frame read before the viewer left. */
  leftAt: number | null
  /** The frame it played on from; the first one read when it never did. */
  cameBackAt: number | null
  /** From the app being shown to the picture moving on for good; null when it never did. */
  startMs: number | null
  counter: CounterVerdict | null
}

/**
 * Whether the picture played on after the return: moving within `budgetMs`,
 * at real speed and without standing still or going black again, from the
 * place it stopped.
 * The place is judged on the first run of readings at real speed. It is no
 * earlier than the last frame read before leaving, and no later than what
 * could have played from that read until the app was away (`awayAtMs`), plus
 * a second. A picture that was playing before its counter could be read is
 * allowed the time it was unread for, since the app was shown at the most.
 */
export function playedOn(absence: {
  before: readonly CounterReading[]
  after: readonly CounterReading[]
  awayAtMs: number
  /** When the app was on the screen again (`appShown`). */
  shownAtMs: number
  budgetMs?: number
  /** How soon it must be readable, when that is sooner than it must move. */
  blackMs?: number
}): PlayedOn {
  const { shownAtMs, budgetMs = STEP_RULES.startBudgetMs } = absence
  const left = numbered(absence.before).at(-1)
  const after = numbered(absence.after)
  const from = runFrom(after)
  const back = after[Math.max(0, from)]
  const reasons: string[] = []
  const verdict = (
    startMs: number | null,
    counter: CounterVerdict | null
  ): PlayedOn => ({
    pass: reasons.length === 0,
    reasons,
    leftAt: left?.frame ?? null,
    cameBackAt: back?.frame ?? null,
    startMs,
    counter
  })
  if (left == null) reasons.push('no counter read before leaving')
  const black = unseen(absence.after, shownAtMs, absence.blackMs ?? budgetMs)
  if (left != null && black != null) reasons.push(black)
  else if (back == null) reasons.push('no counter read after the return')
  reasons.push(...wentBlack(absence.after, shownAtMs, shownAtMs + budgetMs))
  if (left == null || back == null) return verdict(null, null)
  if (from < 0) {
    reasons.push(
      `never played on after the return: frame ${back.frame} to ${after[after.length - 1].frame}`
    )
    return verdict(null, null)
  }

  const seenMs = Math.max(after[from - 1]?.atMs ?? shownAtMs, shownAtMs)
  reasons.push(...misplaced(left, back, absence.awayAtMs, seenMs))
  const startMs = startOf(after, from, shownAtMs)
  if (startMs > budgetMs)
    reasons.push(`moved only ${startMs} ms after the app was shown`)
  const counter = judgeCounter(after.slice(from))
  reasons.push(...counter.reasons)
  return verdict(startMs, counter)
}

/** How far ahead of the film's time a tile may get while it catches up. */
export const CATCH_UP_FRAMES = 15

export interface TilePlayedOn extends PlayedOn {
  /** Its speed, of real time, until it was furthest behind; null when it never fell behind. */
  creepRate: number | null
  /** The most one reading was ahead of real time from the one before it. */
  jumpFrames: number | null
}

/**
 * `playedOn` for one tile of a grid. A grid's tiles creep on for a second
 * from where they stopped, then catch up at once, so the place is judged on
 * the first frame seen after the app was shown. From there to the end of the
 * run that counts as playing, no reading may be further on than the time that
 * passed plus `CATCH_UP_FRAMES`: a tile that skipped footage is.
 */
export function tilePlayedOn(
  absence: Parameters<typeof playedOn>[0]
): TilePlayedOn {
  const { shownAtMs, awayAtMs, budgetMs = STEP_RULES.startBudgetMs } = absence
  const left = numbered(absence.before).at(-1)
  const after = numbered(absence.after).filter(one => one.atMs >= shownAtMs)
  const from = runFrom(after)
  const back = after[0]
  const verdict: TilePlayedOn = {
    pass: false,
    reasons: [],
    leftAt: left?.frame ?? null,
    cameBackAt: back?.frame ?? null,
    startMs: null,
    counter: null,
    creepRate: null,
    jumpFrames: null
  }
  const { reasons } = verdict
  if (left == null) reasons.push('no counter read before leaving')
  const black = unseen(absence.after, shownAtMs, budgetMs)
  if (left != null && black != null) reasons.push(black)
  else if (back == null) reasons.push('no counter read after the return')
  reasons.push(...wentBlack(absence.after, shownAtMs, shownAtMs + budgetMs))
  if (left == null || back == null) return verdict
  reasons.push(...misplaced(left, back, awayAtMs, shownAtMs))
  if (from < 0) {
    reasons.push(
      `never played on after the return: frame ${back.frame} to ${after[after.length - 1].frame}`
    )
    return verdict
  }

  const starting = after.slice(0, from + RUN_STEPS + 1)
  const ahead = (one: Numbered, since: Numbered): number =>
    Math.round(one.frame - since.frame - frames(one.atMs - since.atMs))
  const furthest = Math.max(...starting.map(one => ahead(one, back)))
  if (furthest > CATCH_UP_FRAMES)
    reasons.push(`skipped ahead: ${furthest} frames more than the time played`)
  verdict.jumpFrames = Math.max(
    ...starting.slice(1).map((one, i) => ahead(one, starting[i]))
  )
  const slowest = starting.reduce((worst, one) =>
    ahead(one, back) < ahead(worst, back) ? one : worst
  )
  if (slowest !== back)
    verdict.creepRate =
      (slowest.frame - back.frame) / frames(slowest.atMs - back.atMs)
  verdict.startMs = startOf(after, from, shownAtMs)
  if (verdict.startMs > budgetMs)
    reasons.push(`moved only ${verdict.startMs} ms after the app was shown`)
  verdict.counter = judgeCounter(after.slice(from))
  reasons.push(...verdict.counter.reasons)
  verdict.pass = reasons.length === 0
  return verdict
}

/** How long a preview is watched moving after its start. */
export const KEEPS_MOVING_MS = 10_000

/**
 * Whether a preview is moving again after the return, wherever it starts
 * from: its counter runs at real speed within `budgetMs`, and its pictures
 * (`samples`) then keep changing for `KEEPS_MOVING_MS`.
 */
export function movesAgain(back: {
  after: readonly CounterReading[]
  samples: MotionSample[]
  /** When the app was on the screen again (`appShown`). */
  shownAtMs: number
  budgetMs?: number
}): {
  pass: boolean
  reasons: string[]
  startMs: number | null
  motion: MotionVerdict | null
} {
  const { shownAtMs, budgetMs = STEP_RULES.startBudgetMs } = back
  const after = numbered(back.after)
  const black = unseen(back.after, shownAtMs, budgetMs)
  if (after.length === 0)
    return {
      pass: false,
      reasons: [black ?? 'no counter read after the return'],
      startMs: null,
      motion: null
    }
  const from = runFrom(after)
  if (from < 0)
    return {
      pass: false,
      reasons: ['never moved after the return'],
      startMs: null,
      motion: null
    }
  const reasons: string[] = [
    ...(black == null ? [] : [black]),
    ...wentBlack(back.after, shownAtMs, shownAtMs + budgetMs)
  ]
  const startMs = startOf(after, from, shownAtMs)
  if (startMs > budgetMs)
    reasons.push(`moved only ${startMs} ms after the app was shown`)
  const motion = analyzeMotion(
    back.samples,
    shownAtMs,
    MOTION_RULES,
    withoutMisreads(after),
    PATTERN_FPS,
    { notBeforeMs: after[from].atMs }
  )
  if (motion.startMs == null) reasons.push('its pictures did not keep changing')
  for (const { fromMs, toMs } of motion.freezes)
    reasons.push(`stood still for ${toMs - fromMs} ms`)
  const watchedMs =
    (back.samples.at(-1)?.atMs ?? shownAtMs) - shownAtMs - startMs
  if (watchedMs < KEEPS_MOVING_MS)
    reasons.push(`only ${watchedMs} readable ms after its start`)
  return { pass: reasons.length === 0, reasons, startMs, motion }
}

/**
 * How far past its frame a paused picture may stand after the return.
 * Android redraws the held picture on the return and it comes back one frame
 * on, the player still paused; develop does the same. An iPhone's stays exact.
 */
export const REDRAW_FRAMES = { ios: 0, android: 1 } as const

/**
 * Whether a paused picture stayed on its frame: at least four readable
 * counters after the return, the first the frame it was paused on (or at most
 * the platform's `REDRAW_FRAMES` past it) and every later one the same, and
 * the picture not black again once its start limit is over.
 */
export function stoodStill(
  paused: readonly CounterReading[],
  after: readonly CounterReading[],
  platform: keyof typeof REDRAW_FRAMES,
  /** When the app was on the screen again (`appShown`). */
  shownAtMs: number,
  /** What `wentBlack` says of it, with the step's start limit. */
  gone = wentBlack(after, shownAtMs, shownAtMs + STEP_RULES.startBudgetMs)
): { pass: boolean; reasons: string[]; frame: number | null } {
  const frame = numbered(paused).at(-1)?.frame ?? null
  const seen = numbered(after)
  const reasons: string[] = []
  if (frame == null) reasons.push('no counter read while paused')
  const black = unseen(after, shownAtMs, STEP_RULES.startBudgetMs)
  if (frame != null && black != null) reasons.push(black)
  else if (seen.length < COUNTER_RULES.minReadable)
    reasons.push(`only ${seen.length} readable counters after the return`)
  reasons.push(...gone)
  const first = seen[0]?.frame
  if (frame != null && first != null) {
    const step = first - frame
    if (step < 0 || step > REDRAW_FRAMES[platform])
      reasons.push(`paused at frame ${frame}, then showed ${first}`)
    const moved = seen.find(one => one.frame !== first)
    if (moved != null)
      reasons.push(`came back at frame ${first}, then showed ${moved.frame}`)
  }
  return { pass: reasons.length === 0, reasons, frame }
}

/** How soon after the app was shown a paused picture is back after a reload. */
export const SETTLED_BY_MS = 10_000
/** How long the reload may show other frames before that, in all. */
export const WRONG_FRAMES_MS = 1000
/** How long it then has to stand. */
export const STANDS_MS = 12_000

export interface StoodAfterReload {
  pass: boolean
  reasons: string[]
  /** When it was back at the paused frame for good, from the app being shown. */
  settledMs: number | null
  /** The readings of other frames before that, and how long they stood. */
  wrong: { count: number; ms: number }
}

/**
 * `stoodStill` for a paused picture whose stream was loaded again after the
 * return, at `reloadedAtMs` by the phone's own event: a reload draws the
 * stream's newest frame before its seek back lands. It is judged from the
 * first reading at the paused frame after the reload and after the last other
 * frame of `SETTLED_BY_MS`, since the replaced player's held frame can still
 * be read after `reloadedAtMs`, an estimate. It comes within `SETTLED_BY_MS`;
 * other frames before it stand for `WRONG_FRAMES_MS` at the most. With no such event (null) it is `stoodStill` and nothing else. Given
 * `blackMs`, something has to be readable that soon after the app was shown,
 * as it has to be with no reload.
 */
export function stoodAfterReload(
  paused: readonly CounterReading[],
  after: readonly CounterReading[],
  platform: keyof typeof REDRAW_FRAMES,
  shownAtMs: number,
  reloadedAtMs: number | null,
  blackMs?: number
): StoodAfterReload {
  const frame = numbered(paused).at(-1)?.frame
  if (reloadedAtMs == null || frame == null) {
    const { pass, reasons } = stoodStill(paused, after, platform, shownAtMs)
    return { pass, reasons, settledMs: null, wrong: { count: 0, ms: 0 } }
  }
  const right = (one: CounterReading): boolean =>
    one.frame != null &&
    one.frame >= frame &&
    one.frame <= frame + REDRAW_FRAMES[platform]
  const others = after.filter(
    one =>
      one.frame != null && !right(one) && one.atMs - shownAtMs <= SETTLED_BY_MS
  )
  const fromMs = Math.max(reloadedAtMs, others.at(-1)?.atMs ?? reloadedAtMs)
  const settled = after.findIndex(one => one.atMs >= fromMs && right(one))
  const wrong = { count: 0, ms: 0 }
  after.slice(0, settled < 0 ? undefined : settled).forEach((one, i) => {
    if (one.frame == null || one.atMs < shownAtMs || right(one)) return
    wrong.count++
    wrong.ms += (after[i + 1] ?? one).atMs - one.atMs
  })
  const reasons: string[] = []
  const black = blackMs == null ? null : unseen(after, shownAtMs, blackMs)
  if (black != null) reasons.push(black)
  if (wrong.ms > WRONG_FRAMES_MS)
    reasons.push(`showed other frames than ${frame} for ${wrong.ms} ms`)
  if (settled < 0) {
    reasons.push(`never came back to frame ${frame} after it was loaded again`)
    return { pass: false, reasons, settledMs: null, wrong }
  }
  const { atMs } = after[settled]
  const rest = after.slice(settled)
  const settledMs = atMs - shownAtMs
  if (settledMs > SETTLED_BY_MS)
    reasons.push(
      `came back to frame ${frame} only ${settledMs} ms after the app was shown`
    )
  // The replaced player's frame can be the one it was taken to settle on, with
  // the reload's black after it: that is over within the reload's own limit.
  reasons.push(
    ...stoodStill(
      paused,
      rest,
      platform,
      atMs,
      wentBlack(rest, shownAtMs, shownAtMs + SETTLED_BY_MS)
    ).reasons
  )
  const stoodMs = (numbered(rest).at(-1)?.atMs ?? atMs) - atMs
  if (stoodMs < STANDS_MS)
    reasons.push(`seen for only ${stoodMs} ms after it came back`)
  return { pass: reasons.length === 0, reasons, settledMs, wrong }
}

/**
 * What is wrong with where a tap played a standing picture on from, by a film
 * of the tap: the first frame that moved is no earlier than the one it stood
 * at, and no further past it than the film ran since it last stood there, plus
 * a second. It stands at the paused frame, or up to the platform's
 * `REDRAW_FRAMES` past it after a return. The command's own times are no part of it: it can answer long after
 * the picture has moved. A film that does not show it stand and then move
 * measured nothing, which is never a pass.
 */
export function playedFrom(
  paused: readonly CounterReading[],
  film: readonly CounterReading[],
  platform: keyof typeof REDRAW_FRAMES
): string[] {
  const stood = numbered(paused).at(-1)
  if (stood == null)
    return ['the tap was not measured: no counter read while paused']
  const read = numbered(film)
  const standing = read.at(0)?.frame
  if (
    standing == null ||
    standing < stood.frame ||
    standing > stood.frame + REDRAW_FRAMES[platform]
  )
    return [
      `the tap was not measured: the film does not show frame ${stood.frame} before it`
    ]
  const moved = read.findIndex(one => one.frame !== standing)
  if (moved === -1)
    return ['the tap was not measured: the film shows no frame that moved']
  const last = read[moved - 1]
  return misplaced(last, read[moved], last.atMs, last.atMs)
}

/**
 * Whether the picture went on playing while something covered it: the
 * counter moved from the last frame read before to the first read after at
 * the play window's least rate or better.
 */
export function keptMoving(
  before: readonly CounterReading[],
  after: readonly CounterReading[]
): {
  pass: boolean
  rate: number | null
  from: number | null
  to: number | null
} {
  const from = numbered(before).at(-1)
  const to = numbered(after)[0]
  if (from == null || to == null || to.atMs <= from.atMs)
    return {
      pass: false,
      rate: null,
      from: from?.frame ?? null,
      to: to?.frame ?? null
    }
  const rate = (to.frame - from.frame) / frames(to.atMs - from.atMs)
  return {
    pass: rate >= COUNTER_RULES.minRate,
    rate,
    from: from.frame,
    to: to.frame
  }
}

/**
 * How many frames apart the tiles are, each list one tile's readings of the
 * same pictures, in the picture nearest `atMs` that every tile was read in;
 * null when there is none.
 */
export function framesApart(
  tiles: ReadonlyArray<readonly CounterReading[]>,
  atMs: number
): number | null {
  const shared = (tiles[0] ?? [])
    .map(({ atMs: at }) => ({
      at,
      shown: tiles.map(tile => tile.find(one => one.atMs === at)?.frame ?? null)
    }))
    .filter((one): one is { at: number; shown: number[] } =>
      one.shown.every(frame => frame != null)
    )
    .sort((a, b) => Math.abs(a.at - atMs) - Math.abs(b.at - atMs))
  const nearest = shared[0]
  return nearest == null
    ? null
    : Math.max(...nearest.shown) - Math.min(...nearest.shown)
}

/** The readings on one line, `<ms after from>:<frame>`, unread ones as `-`. */
export function readingLine(
  readings: readonly CounterReading[],
  fromMs: number
): string {
  return readings
    .map(one => `${Math.round(one.atMs - fromMs)}:${one.frame ?? '-'}`)
    .join(' ')
}
