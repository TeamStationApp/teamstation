import {
  asArray,
  asBoolean,
  asEither,
  asNull,
  asObject,
  asString,
  type Cleaner
} from 'cleaners'

import { asTimedBlackouts, type TimedBlackout } from './blackouts'
import { monthDay } from './calendarDates'
import {
  asWindowPeriods,
  LEGACY_WINDOW_START,
  type WindowPeriod
} from './windowPeriods'

/** A league's times for one field, as the field's list shows them. */
export interface LeagueTimesLeague {
  leagueId: string
  name: string
  imageUrl: string | null
  /** Its claim on the field's venue counts. */
  owner: boolean
  /** The viewer administers the league, so may change its times. */
  canEdit: boolean
  /** Null schedules on the field's own date windows. */
  windows: WindowPeriod[] | null
  blackouts: string[]
  timedBlackouts: TimedBlackout[]
}

/** A league the viewer administers that has set no times for the field. */
export interface LeagueTimesViewerLeague {
  leagueId: string
  name: string
  owner: boolean
}

/** The league a league's own screen asked about, whatever lists it is in. */
export interface LeagueTimesAsked {
  leagueId: string
  name: string
  imageUrl: string | null
  owner: boolean
}

/**
 * Every league's times for a field: the field and its venue by name, the
 * field's own effective windows, each league with times for it (owners
 * first, oldest claim first, then the rest by name), and the viewer's leagues
 * with none. `asked` answers only a read that names a league: that league, or
 * null when there is no such league.
 */
export interface LeagueTimes {
  fieldName: string
  venueName: string
  byVenue: boolean
  fieldWindows: WindowPeriod[]
  leagues: LeagueTimesLeague[]
  viewerLeagues: LeagueTimesViewerLeague[]
  asked?: LeagueTimesAsked | null
}

const asNullable = <T>(cleaner: Cleaner<T>): Cleaner<T | null> =>
  asEither(asNull, cleaner)

const asLeague = asObject({
  leagueId: asString,
  name: asString,
  imageUrl: asNullable(asString),
  owner: asBoolean,
  canEdit: asBoolean,
  windows: asNullable(asWindowPeriods),
  blackouts: asArray(asString),
  timedBlackouts: asTimedBlackouts
})

const asAsked = asObject({
  leagueId: asString,
  name: asString,
  imageUrl: asNullable(asString),
  owner: asBoolean
})

export const asLeagueTimes: Cleaner<LeagueTimes> = asObject({
  fieldName: asString,
  venueName: asString,
  byVenue: asBoolean,
  fieldWindows: asWindowPeriods,
  leagues: asArray(asLeague),
  viewerLeagues: asArray(
    asObject({ leagueId: asString, name: asString, owner: asBoolean })
  ),
  // Absent when no league was asked about, null when none such exists.
  asked: (raw: unknown): LeagueTimesAsked | null | undefined =>
    raw === undefined ? undefined : asNullable(asAsked)(raw)
})

/** What Step 1 says of a league that schedules on the field's own windows. */
export const USES_FIELD_WINDOWS = 'Uses the field’s date windows.'
/** What Step 1 says of a league whose own windows are none. */
export const NO_LEAGUE_WINDOWS =
  'No date windows. No games or practices can be scheduled.'

/**
 * A window's dates as its card's header reads them: `Mar 1 – Jun 30`,
 * `From Mar 1`, `Existing hours` for hours saved before windows had dates,
 * each date with its year only where that is not `today`'s.
 */
function windowDates(window: WindowPeriod, today: string): string {
  const day = (date: string): string =>
    monthDay(date, date.slice(0, 4) !== today.slice(0, 4))
  if (window.from === LEGACY_WINDOW_START)
    return window.until == null
      ? 'Existing hours'
      : `Until ${day(window.until)}`
  return window.until == null
    ? `From ${day(window.from)}`
    : `${day(window.from)} – ${day(window.until)}`
}

/**
 * A league's times for a field in short, as its row in the field's list
 * reads them: one window's dates and how many days a week it has hours, the
 * number of windows when there are several, or that it has none. Windows
 * that are `null` are the field's own.
 */
export function leagueTimesSummary(
  windows: WindowPeriod[] | null,
  today: string
): string {
  if (windows == null) return 'The field’s date windows'
  if (windows.length === 0) return 'No date windows'
  if (windows.length > 1) return `${windows.length} date windows`
  const [window] = windows
  const days = new Set(window.hours.map(hours => hours.weekday)).size
  return `${windowDates(window, today)} · ${days} ${days === 1 ? 'day' : 'days'} a week`
}

/**
 * What a league's own screen says in Step 1 when no window card shows: that
 * it schedules on the field's windows, or that it has none. Undefined while
 * it has windows of its own.
 */
export function leagueWindowsEmpty(
  windows: WindowPeriod[] | null
): string | undefined {
  if (windows == null) return USES_FIELD_WINDOWS
  return windows.length === 0 ? NO_LEAGUE_WINDOWS : undefined
}
