import type { PlannedGame } from '../../common/autoScheduler/types'
import { addDays, daysBetween, monthDay } from '../../common/calendarDates'
import { weekdayOf } from '../../common/fieldAvailability'
import { fieldLabels } from '../../common/fieldLabels'
import { gameCalendarDay } from '../../common/gameTime'
import { compareIds, compareText } from '../../common/nameOrder'
import type { PracticeBookedOver } from '../../common/practicePreviews'
import type { PlannedPractice } from '../../common/practiceScheduler/types'
import type {
  PreviewOptionPractices,
  SchedulePreview
} from '../../common/schedulePreviews'

export { fieldLabels, fieldPillLabel } from '../../common/fieldLabels'

/** A practice as the calendar has it: all the teams of a division there then. */
export interface PracticeEvent {
  kind: 'practice'
  /** Names its practices, so one with a team fewer is another. */
  key: string
  divisionId: string
  fieldId: string
  startAt: string
  endAt: string
  teamIds: string[]
  /** The other league's booking it was placed over. */
  bookedOver?: PracticeBookedOver
}

/** What the calendar of a preview holds. */
export type PreviewEvent = { kind: 'game'; game: PlannedGame } | PracticeEvent

export const gameEvent = (game: PlannedGame): PreviewEvent => ({
  kind: 'game',
  game
})

/** What games and practices both say: which they are, where and when. */
const placed = (
  event: PreviewEvent
): Pick<PracticeEvent, 'key' | 'divisionId' | 'fieldId' | 'startAt'> =>
  event.kind === 'game' ? event.game : event

/** The teams at an event. */
const teamsAt = (event: PreviewEvent): string[] =>
  event.kind === 'game'
    ? [event.game.homeTeamId, event.game.awayTeamId]
    : event.teamIds

/** By start, and at one start the games first. */
function byStart(a: PreviewEvent, b: PreviewEvent): number {
  const one = placed(a)
  const other = placed(b)
  if (one.startAt !== other.startAt)
    return compareIds(one.startAt, other.startAt)
  return a.kind === b.kind
    ? compareIds(one.key, other.key)
    : compareIds(a.kind, b.kind)
}

/**
 * An option's practices as events: those of one division, field and start are
 * one, with the teams of the published practices they join.
 */
export function practiceEvents(
  practices: readonly PlannedPractice[],
  {
    joinedTeamIds = {},
    bookedOver = {}
  }: Pick<PreviewOptionPractices, 'joinedTeamIds' | 'bookedOver'>
): PracticeEvent[] {
  const slots = new Map<string, PlannedPractice[]>()
  for (const practice of practices) {
    const { divisionId, fieldId, startAt } = practice
    const slot = JSON.stringify([divisionId, fieldId, startAt])
    const together = slots.get(slot)
    if (together == null) slots.set(slot, [practice])
    else together.push(practice)
  }
  return [...slots.values()].map(together => {
    const [{ divisionId, fieldId, startAt, endAt }] = together
    const over = together.find(({ key }) => bookedOver[key] != null)
    return {
      kind: 'practice',
      key: `practice:${together.map(({ key }) => key).join('+')}`,
      divisionId,
      fieldId,
      startAt,
      endAt,
      teamIds: [
        ...new Set(
          together.flatMap(({ key, teamId }) => [
            teamId,
            ...(joinedTeamIds[key] ?? [])
          ])
        )
      ],
      ...(over != null && { bookedOver: bookedOver[over.key] })
    }
  })
}

/**
 * What the schedule preview shows: one division, team and field, each `null`
 * for all of them.
 */
export interface PreviewFilter {
  divisionId: string | null
  teamId: string | null
  fieldId: string | null
}

export const ALL_EVENTS: PreviewFilter = {
  divisionId: null,
  teamId: null,
  fieldId: null
}

const NO_CROSSOVERS: ReadonlyMap<string, string> = new Map()

export interface FilterChoices {
  teams: Array<{ id: string; label: string }>
  fields: Array<{ id: string; label: string }>
}

/** What of a preview says which divisions it holds, and in which leagues. */
type PreviewDivisions = Pick<
  SchedulePreview,
  'divisions' | 'leagues' | 'groups'
>

/**
 * Each division's name, in the preview's order: with its league's after it
 * when the preview schedules several, "Majors · Eastside", those of the league
 * it was built for first.
 */
export function divisionLabels({
  divisions,
  leagues = []
}: PreviewDivisions): Map<string, string> {
  if (leagues.length < 2)
    return new Map(divisions.map(({ id, name }) => [id, name]))
  const inLeague = new Map<string | undefined, typeof divisions>()
  for (const division of divisions) {
    const listed = inLeague.get(division.leagueId)
    if (listed == null) inLeague.set(division.leagueId, [division])
    else listed.push(division)
  }
  return new Map(
    leagues.flatMap(league =>
      (inLeague.get(league.id) ?? []).map(({ id, name }) => [
        id,
        `${name} · ${league.name}`
      ])
    )
  )
}

/**
 * The away team's division of each game between two divisions of a group, by
 * the game's key: the game itself is filed in its home team's.
 */
export function awayDivisions(
  { divisions, groups = [] }: PreviewDivisions,
  games: readonly PlannedGame[]
): Map<string, string> {
  const crossed = games.filter(game => game.groupId != null)
  if (crossed.length === 0) return new Map()
  const membersOf = new Map(groups.map(group => [group.id, group.divisionIds]))
  const teamsOf = new Map(
    divisions.map(({ id, participants }) => [id, new Set(participants)])
  )
  return new Map(
    crossed.flatMap(({ key, groupId, divisionId, awayTeamId }) => {
      const away = membersOf
        .get(groupId!)
        ?.find(
          id => id !== divisionId && teamsOf.get(id)?.has(awayTeamId) === true
        )
      return away == null ? [] : [[key, away] as const]
    })
  )
}

/**
 * What a game between divisions is, and whom its home team plays:
 * "Interleague · vs Rays (Eastside)", or "Interdivision · vs Rays (12U)" when
 * both are of one league.
 */
export function crossoverLine(
  { divisions, leagues = [] }: PreviewDivisions,
  divisionId: string,
  awayDivisionId: string,
  awayTeam: string
): string {
  const home = divisions.find(({ id }) => id === divisionId)
  const away = divisions.find(({ id }) => id === awayDivisionId)
  const league =
    home?.leagueId === away?.leagueId
      ? undefined
      : leagues.find(({ id }) => id === away?.leagueId)
  return league == null
    ? `Interdivision · vs ${awayTeam} (${away?.name ?? 'another division'})`
    : `Interleague · vs ${awayTeam} (${league.name})`
}

/** Whether an event is a division's: filed in it, or its team's away. */
const isIn = (
  event: PreviewEvent,
  divisionId: string,
  away: ReadonlyMap<string, string>
): boolean => {
  const { key, divisionId: filedIn } = placed(event)
  return filedIn === divisionId || away.get(key) === divisionId
}

const byLabel = (a: { label: string }, b: { label: string }): number =>
  compareText(a.label, b.label)

/** What Add game's Division row offers: a division, or a group of several. */
export interface GameScope {
  /** Tells a group from a division of the same name. */
  id: string
  label: string
  /** A group's divisions. */
  detail?: string
  divisionIds: string[]
  /** A game across a group's divisions, not one of a division's own. */
  crosses: boolean
}

/** The run's divisions, then each group of two or more of them. */
export function gameScopes(preview: PreviewDivisions): GameScope[] {
  const labels = divisionLabels(preview)
  return [
    ...[...labels].map(([id, label]) => ({
      id: `division:${id}`,
      label,
      divisionIds: [id],
      crosses: false
    })),
    ...(preview.groups ?? []).flatMap(({ id, name, divisionIds }) => {
      const members = divisionIds.filter(each => labels.has(each))
      return members.length < 2
        ? []
        : [
            {
              id: `group:${id}`,
              label: name,
              detail: members.map(each => labels.get(each)!).join(', '),
              divisionIds: members,
              crosses: true
            }
          ]
    })
  ]
}

/** A team Add game offers, in the division it would play for. */
export interface GameTeam {
  /** Tells a team from itself in another division. */
  id: string
  teamId: string
  divisionId: string
  label: string
  /** Its division, where the list has several. */
  detail?: string
}

function gameTeams(
  preview: PreviewDivisions & Pick<SchedulePreview, 'teams'>,
  divisionIds: readonly string[],
  detailed: (divisionId: string) => boolean
): GameTeam[] {
  const names = new Map(preview.teams.map(({ id, name }) => [id, name]))
  const labels = divisionLabels(preview)
  const divisions = new Map(preview.divisions.map(each => [each.id, each]))
  return divisionIds.flatMap(divisionId =>
    (divisions.get(divisionId)?.participants ?? []).map(teamId => ({
      id: `${divisionId}:${teamId}`,
      teamId,
      divisionId,
      label: names.get(teamId) ?? 'A team',
      ...(detailed(divisionId) && { detail: labels.get(divisionId) })
    }))
  )
}

/** The home teams of a division, or of all of a group's divisions. */
export function homeTeams(
  preview: PreviewDivisions & Pick<SchedulePreview, 'teams'>,
  scope: GameScope
): GameTeam[] {
  return gameTeams(preview, scope.divisionIds, () => scope.crosses)
}

/**
 * The teams the home team can play. In a division, its own teams, then those
 * of the divisions it is grouped with. In a group, the teams of its other
 * divisions: one that is in the home team's division too is left out, since
 * their game would be that division's own.
 */
export function awayTeams(
  preview: PreviewDivisions & Pick<SchedulePreview, 'teams'>,
  scope: GameScope,
  home: GameTeam | undefined
): GameTeam[] {
  if (scope.crosses) {
    const all = homeTeams(preview, scope)
    if (home == null) return all
    const own = new Set(
      all
        .filter(({ divisionId }) => divisionId === home.divisionId)
        .map(({ teamId }) => teamId)
    )
    return all.filter(({ teamId }) => !own.has(teamId))
  }
  const [divisionId] = scope.divisionIds
  const grouped = new Set(
    preview.groups?.find(group => group.divisionIds.includes(divisionId))
      ?.divisionIds
  )
  grouped.delete(divisionId)
  const listed = new Set<string>()
  return gameTeams(
    preview,
    [
      divisionId,
      ...preview.divisions.flatMap(({ id }) => (grouped.has(id) ? [id] : []))
    ],
    id => id !== divisionId
  ).filter(({ teamId }) => {
    if (listed.has(teamId)) return false
    listed.add(teamId)
    return true
  })
}

/**
 * Whether a game can be on a field: in the home team's division, or while a
 * group has no home team yet, in any of its divisions. A preview that does not
 * say which fields a division uses lets it have them all.
 */
export function playsOn(
  { divisions }: Pick<SchedulePreview, 'divisions'>,
  scope: GameScope,
  home: GameTeam | undefined,
  fieldId: string
): boolean {
  const ids = home == null ? scope.divisionIds : [home.divisionId]
  return divisions.some(
    division =>
      ids.includes(division.id) &&
      (division.fieldIds?.includes(fieldId) ?? true)
  )
}

/** What of a preview its Teams and Fields rows are made from. */
type PreviewChoices = Pick<
  SchedulePreview,
  | 'teams'
  | 'divisions'
  | 'fields'
  | 'leagues'
  | 'practiceFields'
  | 'joinedTeams'
>

/** A place games or practices are on, as its names and zone say it. */
export type PreviewPlace = Pick<
  SchedulePreview['fields'][number],
  'id' | 'name' | 'venueName' | 'byVenue' | 'timezone'
>

/** The fields of a preview's games, then those only its practices are on. */
export function previewPlaces({
  fields,
  practiceFields = []
}: Pick<SchedulePreview, 'fields' | 'practiceFields'>): PreviewPlace[] {
  const known = new Set(fields.map(({ id }) => id))
  return [...fields, ...practiceFields.filter(({ id }) => !known.has(id))]
}

/**
 * Each team's name, with its league's after it where the preview schedules
 * several leagues and two of its teams share the name: "Rays · Eastside".
 */
function teamLabels({
  teams: own,
  joinedTeams = [],
  divisions,
  leagues = []
}: PreviewChoices): Map<string, string> {
  const teams = [...own, ...joinedTeams]
  const teamsNamed = new Map<string, number>()
  for (const { name } of teams)
    teamsNamed.set(name, (teamsNamed.get(name) ?? 0) + 1)
  const leagueNames = new Map(leagues.map(({ id, name }) => [id, name]))
  const leagueOf = new Map(
    divisions.flatMap(({ leagueId, participants }) =>
      participants.map(id => [id, leagueNames.get(leagueId ?? '')] as const)
    )
  )
  return new Map(
    teams.map(({ id, name }) => {
      const league = leagueOf.get(id)
      return [
        id,
        leagues.length < 2 || league == null || teamsNamed.get(name) === 1
          ? name
          : `${name} · ${league}`
      ]
    })
  )
}

/**
 * The Teams and Fields rows under a division: the teams at its events, less
 * another division's that play it, and the fields those are on. With no
 * division, those of every event.
 */
export function filterChoices(
  preview: PreviewChoices,
  events: readonly PreviewEvent[],
  divisionId: string | null,
  away: ReadonlyMap<string, string> = NO_CROSSOVERS
): FilterChoices {
  const division = preview.divisions.find(({ id }) => id === divisionId)
  const inIt =
    division == null
      ? events
      : events.filter(event => isIn(event, division.id, away))
  const names = teamLabels(preview)
  const own = new Set(division?.participants)
  const teams = new Set(
    inIt.flatMap(event =>
      division == null || event.kind === 'practice'
        ? teamsAt(event)
        : teamsAt(event).filter(id => own.has(id))
    )
  )
  const used = new Set(inIt.map(event => placed(event).fieldId))
  const places = previewPlaces(preview)
  const labels = fieldLabels(places)
  return {
    teams: [...teams]
      .map(id => ({ id, label: names.get(id) ?? 'A team' }))
      .sort(byLabel),
    fields: places
      .filter(({ id }) => used.has(id))
      .map(({ id }) => ({ id, label: labels.get(id)! }))
      .sort(byLabel)
  }
}

/**
 * The filter as it can be drawn, with the rows it is drawn in: a division the
 * preview no longer has, or a team or field the rows no longer offer, goes
 * back to all of them.
 */
export function normalizeFilter(
  filter: PreviewFilter,
  preview: PreviewChoices,
  events: readonly PreviewEvent[],
  away: ReadonlyMap<string, string> = NO_CROSSOVERS
): { filter: PreviewFilter; choices: FilterChoices } {
  const divisionId = preview.divisions.some(
    each => each.id === filter.divisionId
  )
    ? filter.divisionId
    : null
  const choices = filterChoices(preview, events, divisionId, away)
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

/**
 * The events in the division, with the team at them, on the field. A game
 * between divisions is in both (`awayDivisions`).
 */
export function filteredEvents(
  events: readonly PreviewEvent[],
  filter: PreviewFilter,
  away: ReadonlyMap<string, string> = NO_CROSSOVERS
): PreviewEvent[] {
  return events.filter(
    event =>
      (filter.divisionId == null || isIn(event, filter.divisionId, away)) &&
      (filter.teamId == null || teamsAt(event).includes(filter.teamId)) &&
      (filter.fieldId == null || placed(event).fieldId === filter.fieldId)
  )
}

/**
 * The first day of the division, or of the earliest division for all of them;
 * undefined when none says, and the weeks count from the first event.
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
 * The days of each zone's instants, once read: a schedule's thousands of events
 * share a few hundred starts, and each turn of its tabs and pills asks for them
 * again. Cleared when they grow many.
 */
const dayReaders = new Map<string, (startAt: string) => string>()
const DAYS_KEPT = 20_000

/** The calendar day of each instant in a zone, `YYYY-MM-DD`. */
function dayReader(zone: string): (startAt: string) => string {
  let reader = dayReaders.get(zone)
  if (reader == null) {
    const days = new Map<string, string>()
    reader = startAt => {
      let day = days.get(startAt)
      if (day == null) {
        day = gameCalendarDay(startAt, zone)
        if (days.size >= DAYS_KEPT) days.clear()
        days.set(startAt, day)
      }
      return day
    }
    dayReaders.set(zone, reader)
  }
  return reader
}

/**
 * Where the weeks count from: the earlier of the division's first day
 * (`firstDayOf`) and the day its first event is read on in `zone`, which a
 * viewer west of the field can read before the division starts. Given the
 * division's events of every kind, never a team's or a field's, a week keeps
 * its number on each tab and whichever team or field is chosen.
 */
export function weekAnchor(
  preview: Pick<SchedulePreview, 'divisions'>,
  events: readonly PreviewEvent[],
  divisionId: string | null,
  zone: string,
  away: ReadonlyMap<string, string> = NO_CROSSOVERS
): string | undefined {
  const first = firstDayOf(preview, divisionId)
  let earliest: string | undefined
  for (const event of events) {
    const { startAt } = placed(event)
    if (
      (earliest == null || compareIds(startAt, earliest) < 0) &&
      (divisionId == null || isIn(event, divisionId, away))
    )
      earliest = startAt
  }
  if (earliest == null) return first
  const day = dayReader(zone)(earliest)
  return first != null && first < day ? first : day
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
   * As many rows as its busiest day has events: day `d`'s events, in start
   * order, are `rows[0][d]`, `rows[1][d]`, …; the other cells are empty.
   */
  rows: Array<Array<PreviewEvent | undefined>>
}

/**
 * The weeks with an event in them. Days are read in `zone`, the zone every
 * time on the screen is read in, so an event sits under the date its time is
 * read on. Week 1 starts on the Monday on or before `firstDay`, or before
 * the first event when that is earlier; a week with none is left out and
 * the others keep their numbers.
 */
export function calendarWeeks(
  events: readonly PreviewEvent[],
  options: { firstDay: string | undefined; zone: string }
): CalendarWeek[] {
  if (events.length === 0) return []
  const sorted = [...events].sort(byStart)
  const dayOf = dayReader(options.zone)
  const days = new Map<string, PreviewEvent[]>()
  for (const event of sorted) {
    const day = dayOf(placed(event).startAt)
    const held = days.get(day)
    if (held == null) days.set(day, [event])
    else held.push(event)
  }
  // The events are in start order, so the days and the weeks are too.
  const [earliest] = days.keys()
  const start = mondayOnOrBefore(
    options.firstDay != null && options.firstDay < earliest
      ? options.firstDay
      : earliest
  )
  const weeks = new Map<number, CalendarWeek>()
  for (const [day, held] of days) {
    const number = Math.floor(daysBetween(start, day) / 7) + 1
    const monday = addDays(start, (number - 1) * 7)
    const week = weeks.get(number) ?? {
      number,
      days: [0, 1, 2, 3, 4, 5, 6].map(offset => addDays(monday, offset)),
      rows: []
    }
    const column = daysBetween(monday, day)
    held.forEach((event, row) => {
      while (week.rows.length <= row) week.rows.push(Array(7).fill(undefined))
      week.rows[row][column] = event
    })
    weeks.set(number, week)
  }
  return [...weeks.values()]
}

/** What a game's box says. */
export interface GameWords {
  kind: 'game'
  key: string
  time: string
  /** Its field and size. */
  place: string
  /** Its division, where the preview schedules several leagues. */
  division?: string
  /** What a game between divisions is. */
  crossover?: string
  away: string
  home: string
  exhibition: boolean
  /** Where the game stands, when that needs saying. */
  state?: string
  /** What its ✕ is called; none for a game that can't be rejected. */
  reject?: string
}

/** What a practice's box says. */
export interface PracticeWords {
  kind: 'practice'
  key: string
  time: string
  place: string
  /** Its division, where the preview schedules several leagues. */
  division?: string
  teams: string[]
  /** Whose booking it was placed over. */
  bookedOver?: string
}

export type EventWords = GameWords | PracticeWords

/** A week as it is drawn. */
export interface WeekWords {
  /** Its Monday, which names it: another first event renumbers the weeks. */
  monday: string
  title: string
  days: string[]
  rows: Array<Array<EventWords | undefined>>
  /** Names its events, each in its place: a week under another name fades in. */
  mark: string
}

/**
 * A week with each event as its box says it. `settled` is what a game has come
 * to that takes its week along: one rejected fades with its week, where one
 * that only waits for approval gains its line in place.
 */
export function weekWords(
  week: CalendarWeek,
  wordsOf: (event: PreviewEvent) => EventWords,
  settled: (game: PlannedGame) => string
): WeekWords {
  return {
    monday: week.days[0],
    title: weekTitle(week),
    days: week.days,
    rows: week.rows.map(row =>
      row.map(event => (event == null ? undefined : wordsOf(event)))
    ),
    mark: week.rows
      .map(row =>
        row
          .map(event =>
            event == null
              ? ''
              : event.kind === 'game'
                ? `${event.game.key}${settled(event.game)}`
                : event.key
          )
          .join('|')
      )
      .join('/')
  }
}

/** Whether two boxes say the same. */
export function sameEventWords(
  a: EventWords | undefined,
  b: EventWords | undefined
): boolean {
  if (a === b) return true
  if (a == null || b == null) return false
  if (
    a.key !== b.key ||
    a.time !== b.time ||
    a.place !== b.place ||
    a.division !== b.division
  )
    return false
  return a.kind === 'practice'
    ? b.kind === 'practice' &&
        a.bookedOver === b.bookedOver &&
        a.teams.length === b.teams.length &&
        a.teams.every((team, index) => team === b.teams[index])
    : b.kind === 'game' &&
        a.crossover === b.crossover &&
        a.away === b.away &&
        a.home === b.home &&
        a.exhibition === b.exhibition &&
        a.state === b.state &&
        a.reject === b.reject
}

/**
 * Whether two weeks draw the same: each answer of the server is a preview of
 * new objects, most of whose weeks are as they were.
 */
export function sameWeekWords(a: WeekWords, b: WeekWords): boolean {
  return (
    a === b ||
    (a.monday === b.monday &&
      a.title === b.title &&
      a.mark === b.mark &&
      a.rows.length === b.rows.length &&
      a.rows.every((row, index) =>
        row.every((words, day) => sameEventWords(words, b.rows[index][day]))
      ))
  )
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
