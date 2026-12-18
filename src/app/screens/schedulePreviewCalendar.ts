import type { PlannedGame } from '../../common/autoScheduler/types'
import { addDays, daysBetween, monthDay } from '../../common/calendarDates'
import { weekdayOf } from '../../common/fieldAvailability'
import type { SchedulePreview } from '../../common/schedulePreviews'
import { placeLabel, type PlaceName } from '../../common/venues'
import { placeholderTeamName } from '../scoring/placeholderPlayers'

/**
 * What the schedule preview shows: one division, team and field, each `null`
 * for all of them.
 */
export interface PreviewFilter {
  divisionId: string | null
  teamId: string | null
  fieldId: string | null
}

export const ALL_GAMES: PreviewFilter = {
  divisionId: null,
  teamId: null,
  fieldId: null
}

/**
 * A field as its pill names it: the venue shortened the way a team's name
 * is for its roster placeholders, then the field, with no spaces around the
 * slash. `Morley Field Sports Complex` and `TB1` read `MFS/TB1`.
 * A venue's only Main field reads the shortened venue alone: `MFS`.
 */
export function fieldPillLabel(field: PlaceName): string {
  return placeLabel({
    ...field,
    venueName: placeholderTeamName(field.venueName)
  })
}

/**
 * Each field's label, by id: `fieldPillLabel`, except where two fields'
 * would read the same (two venues sharing the shortened name), or the venue
 * has nothing to shorten (no letter or digit, or only "The", which the
 * shortener reads as a placeholder "Team"); those read in full,
 * `venue/field`, or the venue alone.
 */
export function fieldLabels(
  fields: Array<PlaceName & { id: string }>
): Map<string, string> {
  const short = fields.map(field => fieldPillLabel(field))
  return new Map(
    fields.map((field, index) => {
      const label = short[index]
      const clashes = short.filter(each => each === label).length > 1
      const nothingToShorten =
        !/[\p{L}\p{N}]/u.test(field.venueName) ||
        (placeholderTeamName(field.venueName) === 'TEAM' &&
          field.venueName.trim().toUpperCase() !== 'TEAM')
      return [field.id, clashes || nothingToShorten ? placeLabel(field) : label]
    })
  )
}

export interface FilterChoices {
  teams: Array<{ id: string; label: string }>
  fields: Array<{ id: string; label: string }>
}

const byLabel = (a: { label: string }, b: { label: string }): number =>
  a.label.localeCompare(b.label)

/**
 * The Teams and Fields rows under a division: its participants and exhibition
 * teams, and the fields its games are on. With no division, every team and
 * every field.
 */
export function filterChoices(
  preview: Pick<SchedulePreview, 'teams' | 'divisions' | 'fields'>,
  games: PlannedGame[],
  divisionId: string | null
): FilterChoices {
  const division = preview.divisions.find(each => each.id === divisionId)
  const names = new Map(preview.teams.map(team => [team.id, team.name]))
  const teams =
    division == null
      ? preview.teams.map(team => ({ id: team.id, label: team.name }))
      : [...division.participants, ...division.exhibitionTeams].map(id => ({
          id,
          label: names.get(id) ?? 'A team'
        }))
  const used = new Set(
    games
      .filter(game => division == null || game.divisionId === division.id)
      .map(game => game.fieldId)
  )
  const labels = fieldLabels(preview.fields)
  const fields = preview.fields
    .filter(field => division == null || used.has(field.id))
    .map(field => ({ id: field.id, label: labels.get(field.id)! }))
  return { teams: teams.sort(byLabel), fields: fields.sort(byLabel) }
}

/**
 * The filter as it can be drawn, with the rows it is drawn in: a division the
 * preview no longer has, or a team or field the rows no longer offer, goes
 * back to all of them.
 */
export function normalizeFilter(
  filter: PreviewFilter,
  preview: Pick<SchedulePreview, 'teams' | 'divisions' | 'fields'>,
  games: PlannedGame[]
): { filter: PreviewFilter; choices: FilterChoices } {
  const divisionId = preview.divisions.some(
    each => each.id === filter.divisionId
  )
    ? filter.divisionId
    : null
  const choices = filterChoices(preview, games, divisionId)
  return {
    filter: {
      divisionId,
      teamId: choices.teams.some(each => each.id === filter.teamId)
        ? filter.teamId
        : null,
      fieldId: choices.fields.some(each => each.id === filter.fieldId)
        ? filter.fieldId
        : null
    },
    choices
  }
}

/** Whether two filters choose the same division, team and field. */
export function sameFilter(a: PreviewFilter, b: PreviewFilter): boolean {
  return (
    a.divisionId === b.divisionId &&
    a.teamId === b.teamId &&
    a.fieldId === b.fieldId
  )
}

/** The games in the division, with the team home or away, on the field. */
export function filteredGames(
  games: PlannedGame[],
  filter: PreviewFilter
): PlannedGame[] {
  return games.filter(
    game =>
      (filter.divisionId == null || game.divisionId === filter.divisionId) &&
      (filter.teamId == null ||
        game.homeTeamId === filter.teamId ||
        game.awayTeamId === filter.teamId) &&
      (filter.fieldId == null || game.fieldId === filter.fieldId)
  )
}

/**
 * The first day of the division, or of the earliest division for all of them;
 * undefined when none says, and the weeks count from the first game.
 */
export function firstDayOf(
  preview: Pick<SchedulePreview, 'divisions'>,
  divisionId: string | null
): string | undefined {
  return preview.divisions
    .filter(division => divisionId == null || division.id === divisionId)
    .flatMap(division => (division.startsOn == null ? [] : [division.startsOn]))
    .sort()[0]
}

/**
 * The calendar day of each instant in a zone, `YYYY-MM-DD`, with the one
 * formatter a list of games shares.
 */
function dayReader(zone: string): (startAt: string) => string {
  const format = new Intl.DateTimeFormat('en', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  })
  return startAt => {
    const parts = Object.fromEntries(
      format
        .formatToParts(new Date(startAt))
        .map(part => [part.type, part.value])
    )
    return `${parts.year}-${parts.month}-${parts.day}`
  }
}

/**
 * Where the weeks count from: the earlier of the division's first day
 * (`firstDayOf`) and the day its first game is read on in `zone`, which a
 * viewer west of the field can read before the division starts. Taken from
 * the division's games, never a team's or a field's, so a week keeps its
 * number whichever team or field is chosen.
 */
export function weekAnchor(
  preview: Pick<SchedulePreview, 'divisions'>,
  games: PlannedGame[],
  divisionId: string | null,
  zone: string
): string | undefined {
  const dayOf = dayReader(zone)
  const first = firstDayOf(preview, divisionId)
  return [
    ...(first == null ? [] : [first]),
    ...games
      .filter(game => divisionId == null || game.divisionId === divisionId)
      .map(game => dayOf(game.startAt))
  ].sort()[0]
}

/** The Monday on or before a calendar date. */
export function mondayOnOrBefore(day: string): string {
  return addDays(day, -((weekdayOf(day) + 6) % 7))
}

/** One week of the calendar, Monday to Sunday. */
export interface CalendarWeek {
  /** Counted from Week 1, the Monday on or before the first day. */
  number: number
  /** Its seven calendar days, Monday first. */
  days: string[]
  /**
   * As many rows as its busiest day has games: day `d`'s games, in start
   * order, are `rows[0][d]`, `rows[1][d]`, …; the other cells are empty.
   */
  rows: Array<Array<PlannedGame | undefined>>
}

/**
 * The weeks with a game in them. Days are read in `zone`, the zone every
 * time on the screen is read in, so a game sits under the date its time is
 * read on. Week 1 starts on the Monday on or before `firstDay`, or before
 * the first game when that is earlier; a week with no game is left out and
 * the others keep their numbers.
 */
export function calendarWeeks(
  games: PlannedGame[],
  options: { firstDay: string | undefined; zone: string }
): CalendarWeek[] {
  if (games.length === 0) return []
  const sorted = [...games].sort((a, b) =>
    a.startAt === b.startAt
      ? a.key.localeCompare(b.key)
      : a.startAt.localeCompare(b.startAt)
  )
  const dayOf = dayReader(options.zone)
  const days = new Map<string, PlannedGame[]>()
  for (const game of sorted) {
    const day = dayOf(game.startAt)
    const played = days.get(day)
    if (played == null) days.set(day, [game])
    else played.push(game)
  }
  // The games are in start order, so the days and the weeks are too.
  const [earliest] = days.keys()
  const start = mondayOnOrBefore(
    options.firstDay != null && options.firstDay < earliest
      ? options.firstDay
      : earliest
  )
  const weeks = new Map<number, CalendarWeek>()
  for (const [day, played] of days) {
    const number = Math.floor(daysBetween(start, day) / 7) + 1
    const monday = addDays(start, (number - 1) * 7)
    const week = weeks.get(number) ?? {
      number,
      days: [0, 1, 2, 3, 4, 5, 6].map(offset => addDays(monday, offset)),
      rows: []
    }
    const column = daysBetween(monday, day)
    played.forEach((game, row) => {
      while (week.rows.length <= row) week.rows.push(Array(7).fill(undefined))
      week.rows[row][column] = game
    })
    weeks.set(number, week)
  }
  return [...weeks.values()]
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec'
]

/**
 * A column's header: `Tue · Mar · 02`. Built from the day itself, not
 * `Intl`, because Hermes leaves the weekday and month out of
 * `formatToParts`.
 */
export function dayHeader(day: string): string {
  const date = new Date(`${day}T12:00:00Z`)
  return `${WEEKDAYS[date.getUTCDay()]} · ${MONTHS[date.getUTCMonth()]} · ${day.slice(8, 10)}`
}

/** A week's title: `Week 4 · Mar 23 – Mar 29`. */
export function weekTitle(week: CalendarWeek): string {
  return `Week ${week.number} · ${monthDay(week.days[0])} – ${monthDay(week.days[6])}`
}
