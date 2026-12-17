import { type ClockRole, parseClock } from '../../common/clockText'
import { wallMinutes, type WeekdayHours } from '../../common/weeklyHours'
import { WEEK_COLUMNS } from './weekScheduleDays'

/** A day's times, as the week shows them. */
export interface DayTimes {
  /** "HH:MM". */
  start: string
  /** "HH:MM", after `start`; "24:00" is midnight at the day's end. */
  end: string
}

/** A day turned on with no times to restore: midnight to midnight. */
export const ALL_DAY: DayTimes = { start: '00:00', end: '24:00' }

/**
 * The week being edited, between the host's `value` and the `onChange` that
 * saves a burst of edits.
 */
export interface WeekDraft {
  /**
   * The host's latest `value`, or the hours a burst last sent it, which the
   * host holds from then on: its echo of them changes nothing.
   */
  value: WeekdayHours[]
  /** The week as edited: one entry per day that is on, in weekday order. */
  hours: WeekdayHours[]
  /** The times of days turned off, by weekday, restored when turned back on. */
  kept: Partial<Record<number, DayTimes>>
  /** Edits are waiting to be saved. */
  burst: boolean
  /** A drag has the block: no burst ends until it lets go. */
  dragging: boolean
  /**
   * Bumped by each change made with no field focused (a day-button tap, a
   * drag's end, an adjustable step), which starts the 1.5 s idle again.
   */
  idle: number
}

/** How long after the last change made with no field focused a burst ends. */
export const IDLE_MS = 1500

function sorted(hours: WeekdayHours[]): WeekdayHours[] {
  return [...hours].sort((a, b) => a.weekday - b.weekday)
}

/** Whether two weeks hold the same hours, whatever their order. */
export function sameHours(a: WeekdayHours[], b: WeekdayHours[]): boolean {
  if (a.length !== b.length) return false
  const left = sorted(a)
  const right = sorted(b)
  return left.every(
    (entry, index) =>
      entry.weekday === right[index].weekday &&
      entry.start === right[index].start &&
      entry.end === right[index].end
  )
}

/** A fresh draft of the host's `value`, with no times kept. */
export function draftOf(value: WeekdayHours[]): WeekDraft {
  return {
    value,
    hours: sorted(value),
    kept: {},
    burst: false,
    dragging: false,
    idle: 0
  }
}

/**
 * A new `value` from the host. It replaces the draft only when no burst is
 * pending; the same hours again change nothing.
 */
export function withValue(draft: WeekDraft, value: WeekdayHours[]): WeekDraft {
  if (draft.burst)
    return sameHours(draft.value, value) ? draft : { ...draft, value }
  if (sameHours(draft.value, value) && sameHours(draft.hours, value))
    return draft
  return { ...draft, value, hours: sorted(value) }
}

/** The draft with new hours: a burst is pending while they differ from `value`. */
function edited(
  draft: WeekDraft,
  hours: WeekdayHours[],
  idle: boolean,
  kept = draft.kept
): WeekDraft {
  return {
    ...draft,
    hours: sorted(hours),
    kept,
    burst: !sameHours(hours, draft.value),
    idle: idle ? draft.idle + 1 : draft.idle
  }
}

function setDay(
  draft: WeekDraft,
  weekday: number,
  times: DayTimes,
  idle: boolean
): WeekDraft {
  return edited(
    draft,
    [
      ...draft.hours.filter(entry => entry.weekday !== weekday),
      { weekday, ...times }
    ],
    idle
  )
}

/** A day's times and whether it is off: an off day shows its kept times, or all day. */
export function dayTimes(
  draft: WeekDraft,
  weekday: number
): DayTimes & { off: boolean } {
  const entry = draft.hours.find(item => item.weekday === weekday)
  if (entry != null) return { start: entry.start, end: entry.end, off: false }
  return { ...(draft.kept[weekday] ?? ALL_DAY), off: true }
}

/**
 * The day button: a day turned off keeps its times while the week is
 * mounted, and a day turned on takes them back, or all day. Starts the idle.
 */
export function toggleDay(draft: WeekDraft, weekday: number): WeekDraft {
  const entry = draft.hours.find(item => item.weekday === weekday)
  if (entry == null)
    return setDay(draft, weekday, draft.kept[weekday] ?? ALL_DAY, true)
  return edited(
    draft,
    draft.hours.filter(item => item.weekday !== weekday),
    true,
    { ...draft.kept, [weekday]: { start: entry.start, end: entry.end } }
  )
}

/** A typed time kept: made with a field focused, so it starts no idle. */
export function typeTimes(
  draft: WeekDraft,
  weekday: number,
  times: DayTimes
): WeekDraft {
  return setDay(draft, weekday, times, false)
}

/** A drag picked the block up: no burst ends until it lets go. */
export function dragStart(draft: WeekDraft): WeekDraft {
  return { ...draft, dragging: true }
}

/** Each snapped step of a drag: the fields follow it. */
export function dragMove(
  draft: WeekDraft,
  weekday: number,
  times: DayTimes
): WeekDraft {
  return { ...setDay(draft, weekday, times, false), dragging: true }
}

/** The drag let go: its times kept, and the idle starts. */
export function dragEnd(
  draft: WeekDraft,
  weekday: number,
  times: DayTimes
): WeekDraft {
  return { ...setDay(draft, weekday, times, true), dragging: false }
}

/**
 * A drag cancelled because its day turned off or the week turned read-only:
 * the drag no longer holds the week, and a burst it held starts its idle.
 * The draft keeps the day as it now is: the drag's times are not put back.
 */
export function dragCancel(draft: WeekDraft): WeekDraft {
  if (!draft.dragging) return draft
  return {
    ...draft,
    dragging: false,
    idle: draft.burst ? draft.idle + 1 : draft.idle
  }
}

/** An adjustable step on native: the block moved, and the idle starts. */
export function adjust(
  draft: WeekDraft,
  weekday: number,
  times: DayTimes
): WeekDraft {
  return setDay(draft, weekday, times, true)
}

/**
 * The week turned read-only: the host has overtaken the pending burst, so it
 * is dropped and the draft goes back to `value`. With nothing held, as when
 * a read-only week mounts, the draft is the same.
 */
export function dropBurst(draft: WeekDraft): WeekDraft {
  if (!draft.burst && !draft.dragging && sameHours(draft.hours, draft.value))
    return draft
  return {
    ...draft,
    hours: sorted(draft.value),
    burst: false,
    dragging: false
  }
}

/**
 * Ends the burst: the hours to save, or null when nothing differs from
 * `value` or a drag still has the block (unless the week is unmounting).
 */
export function endBurst(
  draft: WeekDraft,
  unmounting = false
): { draft: WeekDraft; send: WeekdayHours[] | null } {
  if (!draft.burst || (draft.dragging && !unmounting))
    return { draft, send: null }
  return {
    draft: { ...draft, burst: false, value: draft.hours },
    send: sameHours(draft.hours, draft.value) ? null : draft.hours
  }
}

/** Why a typed time was not kept. */
export type TypedRefusal = 'notTime' | 'order'

export const NOT_TIME_MESSAGE = 'Type a time such as 4:30 PM'
export const ORDER_MESSAGE = 'The end must be after the start'

/**
 * A day's times with `text` typed into its start or end, or why not: text
 * that is not a time, an end not after its start (midnight, "24:00", always
 * is), or a start not before its end.
 */
export function typedTimes(
  draft: WeekDraft,
  weekday: number,
  role: ClockRole,
  text: string,
  minuteStep: 5 | 30
): DayTimes | TypedRefusal {
  const time = parseClock(text, { role, minuteStep })
  if (time == null) return 'notTime'
  const day = dayTimes(draft, weekday)
  const times =
    role === 'start' ? { ...day, start: time } : { ...day, end: time }
  if (wallMinutes(times.start) >= wallMinutes(times.end)) return 'order'
  return { start: times.start, end: times.end }
}

/** A start or end field, as `<weekday>:<role>`. */
export interface FieldKey {
  weekday: number
  role: ClockRole
}

/**
 * The fields in keyboard order: Monday's start, Monday's end, Tuesday's
 * start, … Sunday's end, skipping days that are off.
 */
export function fieldOrder(draft: WeekDraft): FieldKey[] {
  return WEEK_COLUMNS.flatMap(day =>
    draft.hours.some(entry => entry.weekday === day.weekday)
      ? [
          { weekday: day.weekday, role: 'start' as const },
          { weekday: day.weekday, role: 'end' as const }
        ]
      : []
  )
}

/** The field after or before `from` in keyboard order, or undefined past either end. */
export function nextField(
  draft: WeekDraft,
  from: FieldKey,
  direction: 'next' | 'previous'
): FieldKey | undefined {
  const order = fieldOrder(draft)
  const index = order.findIndex(
    key => key.weekday === from.weekday && key.role === from.role
  )
  if (index < 0) return undefined
  return order[index + (direction === 'next' ? 1 : -1)]
}
