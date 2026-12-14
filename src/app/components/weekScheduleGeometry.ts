/**
 * The arithmetic of the week of schedule blocks: the columns' widths, a
 * day's minutes against its track, the snap of a dragged time, and which
 * part of the block a press takes. Pure, so the drag's rules are tested
 * without a gesture.
 */

/** Minutes in a day: a track runs from 0 at its top to this at its bottom. */
export const DAY_MINUTES = 24 * 60

/** The track is 1 rem tall an hour. */
export const TRACK_HEIGHT_REM = 24

/** The time axis at the left, outside the sideways scroll. */
export const AXIS_WIDTH_REM = 2.5

/**
 * A column's narrowest width: room for a focused field's full time
 * (`10:00 AM`) inside its padding. Seven share a card that gives each this
 * much; on a narrower card four share it, but none goes under it, so a
 * phone narrower than about 390 points shows a little less than four.
 */
export const COLUMN_MIN_REM = 4.5

/** A column's widest; beyond it the week stays centred in its card. */
export const COLUMN_MAX_REM = 8

/** A column narrower than this shows its times in the compact form. */
export const COMPACT_UNDER_REM = 6

/** The columns a narrow card shares out, scrolling to the rest. */
export const NARROW_COLUMNS = 4

/** The days in a week, and so the columns. */
const WEEK_DAYS = 7

/** An edge's grab area for a mouse or a pen, in points, centred on the edge. */
export const POINTER_GRAB = 12

/** An edge's grab area for a finger, in points. */
export const TOUCH_GRAB = 24

/** How long a finger holds the block before a drag picks it up. */
export const HOLD_MS = 250

/** How far a resting finger may wander during the hold, in points. */
export const HOLD_TOLERANCE = 10

export interface WeekLayout {
  /** Each column's width. */
  widthRem: number
  /** Under `COMPACT_UNDER_REM`. */
  compact: boolean
  /** The seven columns do not fit: about four show and the rest scroll in. */
  scrolls: boolean
  /** The whole week's width, axis to the inset after Sunday, when it fits. */
  weekRem: number
}

/**
 * The columns' width in a card `cardRem` wide inside. The axis sits after
 * the card's inset on its left; each column follows a `gapRem` gap; the
 * inset follows Sunday. Seven columns share the width where each gets at
 * least `COLUMN_MIN_REM`, growing to `COLUMN_MAX_REM`, past which the week
 * keeps that width; narrower, four share it, each still at least
 * `COLUMN_MIN_REM`, and the rest scroll in.
 */
export function weekLayout(
  cardRem: number,
  { insetRem, gapRem }: { insetRem: number; gapRem: number }
): WeekLayout {
  const columnsRem = cardRem - insetRem - AXIS_WIDTH_REM
  const seven = (columnsRem - insetRem - WEEK_DAYS * gapRem) / WEEK_DAYS
  const scrolls = seven < COLUMN_MIN_REM
  const widthRem = scrolls
    ? Math.max(
        COLUMN_MIN_REM,
        (columnsRem - NARROW_COLUMNS * gapRem) / NARROW_COLUMNS
      )
    : Math.min(COLUMN_MAX_REM, seven)
  return {
    widthRem,
    compact: widthRem < COMPACT_UNDER_REM,
    scrolls,
    weekRem:
      insetRem + AXIS_WIDTH_REM + WEEK_DAYS * (widthRem + gapRem) + insetRem
  }
}

/** "HH:MM" as minutes since midnight; "24:00" is `DAY_MINUTES`. */
export function minutesOf(time: string): number {
  const [hour, minute] = time.split(':').map(Number)
  return hour * 60 + minute
}

/** Minutes since midnight as "HH:MM"; `DAY_MINUTES` is "24:00". */
export function timeOf(minutes: number): string {
  const hour = Math.floor(minutes / 60)
  const minute = minutes % 60
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
}

/** Points down a track `height` tall at `minutes`. */
export function pointsAt(minutes: number, height: number): number {
  return (minutes / DAY_MINUTES) * height
}

/** Minutes down a track `height` tall for a travel of `points`. */
export function minutesFor(points: number, height: number): number {
  return height <= 0 ? 0 : (points / height) * DAY_MINUTES
}

/** A drag snaps to 15 minutes, or 30 where the editor's step is 30. */
export function dragStep(minuteStep: number): number {
  return minuteStep === 30 ? 30 : 15
}

/** What a press takes: an edge, the middle, or nothing. */
export type BlockGrab = 'start' | 'end' | 'middle'

/**
 * What a press `y` points down a track `height` tall takes from a block
 * from `top` to `bottom`, each edge's area `area` points tall, centred on
 * the edge and kept within the track. A block shorter than the inside
 * halves of its two areas has no middle: its upper half takes the start,
 * its lower half the end.
 */
export function grabAt(
  y: number,
  {
    top,
    bottom,
    height,
    area
  }: {
    top: number
    bottom: number
    height: number
    area: number
  }
): BlockGrab | undefined {
  const half = area / 2
  if (y < Math.max(0, top - half) || y > Math.min(height, bottom + half))
    return undefined
  if (bottom - top < area) return y < (top + bottom) / 2 ? 'start' : 'end'
  if (y <= top + half) return 'start'
  if (y >= bottom - half) return 'end'
  return 'middle'
}

/** The block's times, in minutes since midnight. */
export interface BlockSpan {
  start: number
  end: number
}

/**
 * The block after a drag of `grab` by `travel` minutes from `from`, snapped
 * to `step`. An edge lands on the snap nearest where the travel takes it,
 * and stays put until the travel reaches half a step, so a press that does
 * not move never changes a time that is off the snaps. The start stays at
 * least one snap before the end and the end one after the start, each on a
 * snap; the middle moves both by the same amount, keeping the length. Both
 * are kept within midnight at each end.
 */
export function draggedSpan(
  grab: BlockGrab,
  from: BlockSpan,
  travel: number,
  step: number
): BlockSpan {
  if (Math.round(travel / step) === 0) return from
  const snap = (minutes: number): number => Math.round(minutes / step) * step
  if (grab === 'start') {
    const latest = Math.floor((from.end - step) / step) * step
    return {
      start: Math.max(0, Math.min(latest, snap(from.start + travel))),
      end: from.end
    }
  }
  if (grab === 'end') {
    const earliest = Math.ceil((from.start + step) / step) * step
    return {
      start: from.start,
      end: Math.min(DAY_MINUTES, Math.max(earliest, snap(from.end + travel)))
    }
  }
  const length = from.end - from.start
  const start = Math.max(
    0,
    Math.min(DAY_MINUTES - length, snap(from.start + travel))
  )
  return { start, end: start + length }
}

/**
 * The block moved whole by `steps` steps of `step` minutes, as an
 * adjustable action moves it, kept within midnight at each end.
 */
export function shiftedSpan(
  from: BlockSpan,
  steps: number,
  step: number
): BlockSpan {
  const length = from.end - from.start
  const start = Math.max(
    0,
    Math.min(DAY_MINUTES - length, from.start + steps * step)
  )
  return { start, end: start + length }
}

/** The two web resize zones over a block's edges, in points down the track. */
export interface ResizeZones {
  top: { top: number; height: number }
  bottom: { top: number; height: number }
}

/**
 * Where the `row-resize` zones sit over a block from `top` to `bottom`: each
 * over its edge's mouse area, kept within the track; on a block with no
 * middle they meet at its half.
 */
export function resizeZones({
  top,
  bottom,
  height
}: {
  top: number
  bottom: number
  height: number
}): ResizeZones {
  const half = POINTER_GRAB / 2
  const short = bottom - top < POINTER_GRAB
  const middle = (top + bottom) / 2
  const upper = Math.max(0, top - half)
  const upperEnd = short ? middle : top + half
  const lower = short ? middle : bottom - half
  const lowerEnd = Math.min(height, bottom + half)
  return {
    top: { top: upper, height: upperEnd - upper },
    bottom: { top: lower, height: lowerEnd - lower }
  }
}
