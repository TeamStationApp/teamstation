import {
  subtractIntervals,
  type TimedBlackout,
  timedBlackoutIntervals,
  unionTimedBlackouts
} from './blackouts'
import { addDays } from './calendarDates'
import { gameCalendarDay } from './gameTime'
import { wallInstant, type WeekdayHours, WEEKDAYS } from './weeklyHours'
import { weeklyWindow, type WindowPeriod } from './windowPeriods'
import { wallTimeIntervals } from './zoneOffsets'
export type { WindowPeriod } from './windowPeriods'

// Re-exported for the modules that import it from here.
export { addDays, wallInstant }

/** When a field is open: its dates, weekly hours and blackouts, in a zone. */
export interface Availability {
  /** Both or neither; neither is open every date. */
  startsOn: string | null
  endsOn: string | null
  hours: WeekdayHours[]
  windows?: WindowPeriod[]
  blackouts: string[]
  /** Absent on a stored or device input from before timed blackouts. */
  timedBlackouts?: TimedBlackout[]
  timezone: string
}

/** An interval of instants, in epoch milliseconds, end exclusive. */
export interface Interval {
  start: number
  end: number
}

/**
 * What no date windows means: one undated window, open 00:00–24:00 every
 * day.
 */
export function openAllDay(): WindowPeriod[] {
  return weeklyWindow(
    WEEKDAYS.map((_, weekday) => ({ weekday, start: '00:00', end: '24:00' }))
  )
}

/**
 * A week of hours as the windows that keep it: none for an empty week, so
 * it reads as open all day rather than as every day closed.
 */
export function weekWindows(hours: WeekdayHours[]): WindowPeriod[] {
  return hours.length === 0 ? [] : weeklyWindow(hours)
}

/**
 * A field's availability: its own hours when it has them, otherwise the
 * venue's. With no date windows and no hours it is open all day, every day,
 * though a window with every day off still closes its dates. Blackouts add
 * up, since a day the venue is closed closes every field.
 */
export function effectiveAvailability(
  venue: {
    defaultWindows?: WindowPeriod[]
    defaultHours: WeekdayHours[]
    defaultTimedBlackouts?: TimedBlackout[]
    defaultBlackouts: string[]
    timezone: string
  },
  field: {
    startsOn: string | null
    endsOn: string | null
    windows?: WindowPeriod[] | null
    hours: WeekdayHours[] | null
    timedBlackouts?: TimedBlackout[]
    blackouts: string[]
  }
): Availability {
  const windows =
    field.windows !== undefined
      ? (field.windows ??
        venue.defaultWindows ??
        weekWindows(venue.defaultHours))
      : field.hours == null
        ? (venue.defaultWindows ?? weekWindows(venue.defaultHours))
        : weekWindows(field.hours)
  return {
    startsOn: field.startsOn,
    endsOn: field.endsOn,
    hours: field.hours ?? venue.defaultHours,
    windows: windows.length === 0 ? openAllDay() : windows,
    blackouts: [
      ...new Set([...venue.defaultBlackouts, ...field.blackouts])
    ].sort(),
    timedBlackouts: unionTimedBlackouts(
      venue.defaultTimedBlackouts ?? [],
      field.timedBlackouts ?? []
    ),
    timezone: venue.timezone
  }
}

/** The weekday of a calendar date, 0 being Sunday. */
export function weekdayOf(date: string): number {
  return new Date(`${date}T12:00:00Z`).getUTCDay()
}

function hoursOn(
  hours: WeekdayHours[],
  date: string,
  timezone: string
): Interval[] {
  const weekday = weekdayOf(date)
  return hours
    .filter(entry => entry.weekday === weekday)
    .flatMap(entry => wallTimeIntervals(date, entry.start, entry.end, timezone))
}

/** The field's open intervals on a date in its own zone. */
export function fieldWindows(
  availability: Availability,
  date: string
): Interval[] {
  if (
    availability.startsOn != null &&
    availability.endsOn != null &&
    (date < availability.startsOn || date > availability.endsOn)
  )
    return []
  if (availability.blackouts.includes(date)) return []
  const open = hoursOn(
    availability.windows === undefined
      ? availability.hours
      : (periodOn(availability.windows, date)?.hours ?? []),
    date,
    availability.timezone
  )
  return subtractIntervals(
    open,
    timedBlackoutIntervals(
      availability.timedBlackouts ?? [],
      availability.timezone,
      date
    )
  )
}

/**
 * The period in force on a date: the last that has begun, unless it ended
 * before the date, which leaves the date with no windows.
 */
export function periodOn(
  periods: WindowPeriod[],
  date: string
): WindowPeriod | null {
  let found: WindowPeriod | null = null
  for (const period of [...periods].sort((a, b) =>
    a.from.localeCompare(b.from)
  ))
    if (period.from <= date) found = period
  return found?.until == null || date <= found.until ? found : null
}

/** The division's game windows on a date in its zone. */
export function divisionWindows(
  periods: WindowPeriod[],
  timezone: string,
  date: string
): Interval[] {
  const period = periodOn(periods, date)
  return period == null ? [] : hoursOn(period.hours, date, timezone)
}

/**
 * Whether a game fits wholly inside the field's open time: its windows on
 * the game's date and the dates either side, touching ones joined, as the
 * Auto-Scheduler reads them when it places games.
 */
export function coversGame(
  availability: Availability,
  startAt: string,
  endAt: string
): boolean {
  const start = Date.parse(startAt)
  const end = Date.parse(endAt)
  const date = gameCalendarDay(startAt, availability.timezone)
  return mergeIntervals(
    [-1, 0, 1].flatMap(offset =>
      fieldWindows(availability, addDays(date, offset))
    )
  ).some(window => window.start <= start && end <= window.end)
}

/** Overlapping or touching intervals joined into one. */
export function mergeIntervals(intervals: Interval[]): Interval[] {
  const sorted = [...intervals].sort((a, b) => a.start - b.start)
  const out: Interval[] = []
  for (const interval of sorted) {
    const last = out[out.length - 1]
    if (last != null && interval.start <= last.end)
      last.end = Math.max(last.end, interval.end)
    else out.push({ ...interval })
  }
  return out
}

/** The overlap of two lists of intervals. */
export function intersect(a: Interval[], b: Interval[]): Interval[] {
  const out: Interval[] = []
  for (const x of a)
    for (const y of b) {
      const start = Math.max(x.start, y.start)
      const end = Math.min(x.end, y.end)
      if (start < end) out.push({ start, end })
    }
  return out.sort((x, y) => x.start - y.start)
}
