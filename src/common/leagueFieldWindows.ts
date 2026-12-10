import {
  asTimedBlackouts,
  type TimedBlackout,
  unionTimedBlackouts
} from './blackouts'
import { addDays } from './calendarDates'
import type { Availability } from './fieldAvailability'
import { isRecord } from './groupCreation'
import { asBlackouts } from './venues'
import type { WeekdayHours } from './weeklyHours'
import {
  asWindowPeriods,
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
