import {
  asTimedBlackouts,
  type TimedBlackout,
  unionTimedBlackouts
} from './blackouts'
import { addDays } from './calendarDates'
import { type Availability, openAllDay } from './fieldAvailability'
import { gameCalendarDay } from './gameTime'
import { isRecord } from './groupCreation'
import { asBlackouts, MAX_BLACKOUT_DAYS } from './venues'
import type { WeekdayHours } from './weeklyHours'
import {
  asWindowPeriods,
  MAX_WINDOW_PERIODS,
  weeklyWindow,
  type WindowPeriod
} from './windowPeriods'

export interface LeagueFieldWindows {
  fieldId: string
  windows: WindowPeriod[] | null
  blackouts: string[]
  timedBlackouts: TimedBlackout[]
}

export function asLeagueFieldWindows(
  raw: unknown
): Omit<LeagueFieldWindows, 'fieldId'> {
  if (!isRecord(raw)) throw new TypeError('Choose the league’s field hours')
  return {
    windows: raw.windows == null ? null : asWindowPeriods(raw.windows),
    blackouts: raw.blackouts === undefined ? [] : asBlackouts(raw.blackouts),
    timedBlackouts:
      raw.timedBlackouts === undefined
        ? []
        : asTimedBlackouts(raw.timedBlackouts)
  }
}

function sharedHours(
  field: WeekdayHours[],
  league: WeekdayHours[]
): WeekdayHours[] {
  const shared: WeekdayHours[] = []
  for (const { weekday, start, end } of field) {
    const restriction = league.find(day => day.weekday === weekday)
    if (restriction == null) continue
    const opens = start < restriction.start ? restriction.start : start
    const closes = end < restriction.end ? end : restriction.end
    if (opens < closes) shared.push({ weekday, start: opens, end: closes })
  }
  return shared
}

/** An open-ended period stops when the following period starts. */
function bounded(periods: WindowPeriod[]): WindowPeriod[] {
  const ordered = [...periods].sort((a, b) => a.from.localeCompare(b.from))
  return ordered.map((period, index) => {
    const next = ordered[index + 1]
    return period.until == null && next != null
      ? { ...period, until: addDays(next.from, -1) }
      : period
  })
}

/** Intersect dated windows, preserving closed gaps and an unbounded final period. */
function sharedWindows(
  field: WindowPeriod[],
  league: WindowPeriod[]
): WindowPeriod[] {
  const result: WindowPeriod[] = []
  const restrictions = bounded(league)
  for (const fieldPeriod of bounded(field)) {
    for (const leaguePeriod of restrictions) {
      const from =
        fieldPeriod.from < leaguePeriod.from
          ? leaguePeriod.from
          : fieldPeriod.from
      const until =
        fieldPeriod.until == null ||
        (leaguePeriod.until != null && leaguePeriod.until < fieldPeriod.until)
          ? leaguePeriod.until
          : fieldPeriod.until
      if (until != null && until < from) continue
      const hours = sharedHours(fieldPeriod.hours, leaguePeriod.hours)
      if (hours.length > 0)
        result.push(until == null ? { from, hours } : { from, until, hours })
    }
  }
  return result
}

/** A per-league view of a field. The shared venue facts can be reused for other leagues. */
export function narrowAvailability(
  field: Availability,
  league: LeagueFieldWindows | null
): Availability {
  if (league == null) return field
  return {
    ...field,
    ...(league.windows == null
      ? {}
      : {
          windows: sharedWindows(
            field.windows ?? weeklyWindow(field.hours),
            league.windows
          )
        }),
    blackouts: [...new Set([...field.blackouts, ...league.blackouts])].sort(),
    timedBlackouts: unionTimedBlackouts(
      field.timedBlackouts ?? [],
      league.timedBlackouts
    )
  }
}

/**
 * When a league may schedule on a field. A league that keeps the field's
 * times (`owner`: one owning the venue, or the first claimant while no
 * claim counts) narrows them with its row, as `narrowAvailability` does.
 * Any other league schedules on its own times: its row replaces the
 * field's windows, dates and blackouts, since a copy already holds the
 * owners' dates in its windows. With no row it takes the owners' times as
 * they stand, and a row with no windows takes the owners' windows with its
 * own blackouts added.
 */
export function leagueAvailability(
  field: Availability,
  row: LeagueFieldWindows | null,
  role: { owner: boolean }
): Availability {
  if (role.owner || row?.windows == null) return narrowAvailability(field, row)
  return {
    ...field,
    startsOn: null,
    endsOn: null,
    windows: row.windows,
    blackouts: [...row.blackouts].sort(),
    timedBlackouts: unionTimedBlackouts(row.timedBlackouts)
  }
}

/** Every day of the week, all day. */
const ALL_DAY = openAllDay()[0].hours

/** Whether the windows are the open-all-day fallback of a field with none. */
function openAllDayOnly(windows: WindowPeriod[]): boolean {
  return JSON.stringify(windows) === JSON.stringify(openAllDay())
}

/**
 * The owners' times for a field as a league's own copy: the field's
 * windows with its dates folded into their `from` and `until`, and its
 * blackout dates and timed blackouts. A field nobody has given windows,
 * open all day, every day, is copied as one such window from today in its
 * zone, so the copy reads as starting now rather than as times from before
 * date windows.
 */
export function ownersTimesCopy(
  field: Availability,
  now: Date
): Omit<LeagueFieldWindows, 'fieldId'> {
  const windows = field.windows ?? weeklyWindow(field.hours)
  const periods = openAllDayOnly(windows)
    ? [
        {
          from: gameCalendarDay(now.toISOString(), field.timezone),
          hours: ALL_DAY.map(day => ({ ...day }))
        }
      ]
    : windows
  return {
    windows: foldDates(periods, field.startsOn, field.endsOn),
    blackouts: [...field.blackouts].sort(),
    timedBlackouts: unionTimedBlackouts(field.timedBlackouts ?? [])
  }
}

/**
 * Times copied for a league's row, held to what every reader of its row
 * takes: neighbouring periods with the same hours joined, and, while still
 * past a limit, what ended before `today` dropped (each open-ended period
 * closed by the next first), then the farthest periods, blackout dates and
 * timed blackouts past each limit. It never
 * refuses: a copy or a freeze nobody can trim is stored as the soonest
 * times that fit.
 */
export function storableTimes(
  times: Omit<LeagueFieldWindows, 'fieldId'>,
  today: string
): Omit<LeagueFieldWindows, 'fieldId'> {
  const whole = {
    ...times,
    windows: times.windows == null ? null : joined(times.windows)
  }
  if (
    (whole.windows?.length ?? 0) <= MAX_WINDOW_PERIODS &&
    whole.blackouts.length <= MAX_BLACKOUT_DAYS &&
    whole.timedBlackouts.length <= MAX_BLACKOUT_DAYS
  )
    return asLeagueFieldWindows(whole)
  return asLeagueFieldWindows({
    // Each open-ended period closed by the next first, as its readers read
    // it, so dropping a period never lengthens the one before it.
    windows:
      whole.windows == null
        ? null
        : bounded(whole.windows)
            .filter(period => period.until == null || period.until >= today)
            .slice(0, MAX_WINDOW_PERIODS),
    blackouts: whole.blackouts
      .filter(date => date >= today)
      .sort()
      .slice(0, MAX_BLACKOUT_DAYS),
    timedBlackouts: whole.timedBlackouts
      .filter(blackout => blackout.date >= today)
      .sort((a, b) =>
        a.date === b.date
          ? a.start.localeCompare(b.start)
          : a.date.localeCompare(b.date)
      )
      .slice(0, MAX_BLACKOUT_DAYS)
  })
}

/** Neighbouring periods with the same hours as one. */
function joined(periods: WindowPeriod[]): WindowPeriod[] {
  const result: WindowPeriod[] = []
  for (const period of [...periods].sort((a, b) =>
    a.from.localeCompare(b.from)
  )) {
    const last = result.at(-1)
    if (
      last?.until != null &&
      addDays(last.until, 1) === period.from &&
      JSON.stringify(last.hours) === JSON.stringify(period.hours)
    )
      result[result.length - 1] =
        period.until == null
          ? { from: last.from, hours: last.hours }
          : { from: last.from, until: period.until, hours: last.hours }
    else result.push(period)
  }
  return result
}

/** The periods kept within the dates, each open-ended one closed by the next. */
function foldDates(
  periods: WindowPeriod[],
  startsOn: string | null,
  endsOn: string | null
): WindowPeriod[] {
  if (startsOn == null || endsOn == null) return periods
  const folded: WindowPeriod[] = []
  for (const period of bounded(periods)) {
    const from = period.from < startsOn ? startsOn : period.from
    const until =
      period.until == null || period.until > endsOn ? endsOn : period.until
    if (until < from) continue
    folded.push({ from, until, hours: period.hours.map(day => ({ ...day })) })
  }
  return folded
}
