import { divisionFields } from './autoScheduler/divisionZones'
import { monthDay as shortDate } from './calendarDates'
import type { ScheduleSettings } from './divisionScheduling'
import { addDays, type WindowPeriod } from './fieldAvailability'
import {
  type FieldSize,
  fieldSizeLabel,
  type PlaceName,
  placeWhere,
  wallMinutes
} from './venues'

export type SchedulingCheckKind =
  | 'noDivisions'
  | 'noGames'
  | 'noGameDays'
  | 'oddTotal'
  | 'unevenExhibition'
  | 'noExhibitionTeams'
  | 'noField'
  | 'fieldDates'
  | 'noWindows'
  | 'shortWindow'
  | 'windowGap'

/** Something about a run worth knowing before it is built. */
export interface SchedulingCheck {
  kind: SchedulingCheckKind
  /** The division it is about; empty for the run as a whole. */
  divisionId: string
  message: string
  /** A blocking check keeps the schedule from being built. */
  blocking: boolean
}

export interface CheckedDivision {
  id: string
  name: string
  participants: number
  exhibitionTeams: number
  settings: Pick<
    ScheduleSettings,
    | 'fieldIds'
    | 'fieldSize'
    | 'gameMinutes'
    | 'regularGames'
    | 'exhibitionGames'
    | 'startsOn'
    | 'endsOn'
    | 'windows'
  > &
    Partial<Pick<ScheduleSettings, 'maxGamesOnWeekdays' | 'maxGamesOnWeekend'>>
}

export interface CheckedField extends PlaceName {
  id: string
  sizes: readonly FieldSize[]
  startsOn: string | null
  endsOn: string | null
  deleted: boolean
}

const WEEKDAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday'
]

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`
}

/** "Mar 1", or "Mar 1 – May 31" for a run of days. */
function dateSpan(from: string, to: string): string {
  return from === to ? shortDate(from) : `${shortDate(from)} – ${shortDate(to)}`
}

/**
 * The runs of the division's days that no window period covers: before the
 * first period begins, after a period's end date and before the next, and
 * after the last period's end date.
 */
export function windowGaps(
  settings: Pick<ScheduleSettings, 'startsOn' | 'endsOn' | 'windows'>
): Array<{ from: string; to: string }> {
  const { startsOn, endsOn } = settings
  const periods = [...settings.windows].sort((a, b) =>
    a.from.localeCompare(b.from)
  )
  const gaps: Array<{ from: string; to: string }> = []
  const gap = (from: string, to: string): void => {
    const last = to > endsOn ? endsOn : to
    if (from <= last) gaps.push({ from, to: last })
  }
  // The first day not yet known to be covered.
  let next = startsOn
  periods.forEach((period: WindowPeriod, index) => {
    const following = periods[index + 1]
    const end =
      period.until ?? (following == null ? endsOn : addDays(following.from, -1))
    if (period.from > next) gap(next, addDays(period.from, -1))
    if (end >= next) next = addDays(end, 1)
  })
  gap(next, endsOn)
  return gaps
}

/**
 * The early warnings of a run, live as its grid changes: arithmetic that
 * can't come out even, and divisions with nowhere or no time to play.
 */
export function schedulingChecks(
  divisions: CheckedDivision[],
  fields: CheckedField[]
): SchedulingCheck[] {
  const checks: SchedulingCheck[] = []
  const add = (
    kind: SchedulingCheckKind,
    divisionId: string,
    message: string,
    blocking = false
  ): void => {
    checks.push({ kind, divisionId, message, blocking })
  }
  if (divisions.length === 0)
    add('noDivisions', '', 'Choose a division to schedule.', true)
  const usable = fields.filter(field => !field.deleted)
  for (const division of divisions) {
    const s = division.settings
    const name = division.name
    if (s.regularGames === 0 && s.exhibitionGames === 0)
      add('noGames', division.id, `${name} has no games to schedule.`, true)
    // Both weekly maxima at 0 leave a team no day to play on.
    if ((s.maxGamesOnWeekdays ?? 1) === 0 && (s.maxGamesOnWeekend ?? 1) === 0)
      add(
        'noGameDays',
        division.id,
        `${name}: Max weekday games and Max weekend games are both 0, so no game can be scheduled. Raise one of them.`,
        true
      )
    const total = division.participants * s.regularGames
    if (total % 2 === 1)
      add(
        'oddTotal',
        division.id,
        `${name}: ${plural(division.participants, 'team')} × ${plural(s.regularGames, 'game')} is ${plural(total, 'team game')}, an odd number, so one team plays one regular-season game fewer.`
      )
    if (s.exhibitionGames > 0 && division.exhibitionTeams === 0)
      add(
        'noExhibitionTeams',
        division.id,
        `${name} has exhibition games but no exhibition teams, so none are scheduled. Flag exhibition teams on the division.`
      )
    else if (s.exhibitionGames > 0) {
      const games = division.participants * s.exhibitionGames
      const each = Math.floor(games / division.exhibitionTeams)
      const more = games % division.exhibitionTeams
      if (more !== 0) {
        const rest = division.exhibitionTeams - more
        add(
          'unevenExhibition',
          division.id,
          `${name}: ${games} exhibition games don’t split evenly over ${plural(division.exhibitionTeams, 'exhibition team')}: ${each + 1} for ${more === 1 ? 'one' : 'some'}, ${each} for ${rest === 1 ? 'the other' : 'the others'}.`
        )
      }
    }
    const sized = divisionFields(usable, s)
    if (sized.length === 0)
      add(
        'noField',
        division.id,
        `${name} has no chosen field that sets up as ${fieldSizeLabel(s.fieldSize)}.`,
        true
      )
    for (const field of sized)
      if (
        field.startsOn != null &&
        field.endsOn != null &&
        (field.startsOn > s.startsOn || field.endsOn < s.endsOn)
      )
        add(
          'fieldDates',
          division.id,
          `${placeWhere(field)} is open ${shortDate(field.startsOn)} to ${shortDate(field.endsOn)}, not all of ${name}.`
        )
    if (s.windows.every(period => period.hours.length === 0))
      add('noWindows', division.id, `${name} has no game windows.`, true)
    else
      for (const gap of windowGaps(s))
        add(
          'windowGap',
          division.id,
          `${name} has no game windows ${dateSpan(gap.from, gap.to)}.`
        )
    for (const period of s.windows)
      for (const day of period.hours)
        if (wallMinutes(day.end) - wallMinutes(day.start) < s.gameMinutes)
          add(
            'shortWindow',
            division.id,
            `${name}: the ${WEEKDAY_NAMES[day.weekday]} window ${day.start}–${day.end} from ${shortDate(period.from)}${period.until == null ? '' : ` to ${shortDate(period.until)}`} is shorter than a ${s.gameMinutes}-minute game.`
          )
  }
  return checks
}

/** Whether a run may be built: no blocking check. */
export function buildable(checks: SchedulingCheck[]): boolean {
  return checks.every(check => !check.blocking)
}
