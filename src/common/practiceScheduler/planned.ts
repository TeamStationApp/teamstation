import { finishSteps } from '../autoScheduler/steps'
import type { PlannedGame } from '../autoScheduler/types'
import { eventWallTime } from '../eventTime'
import { gameCalendarDay } from '../gameTime'
import type { SharedCoaches } from '../schedulePreviews'
import { wallInstant, wallMinutes } from '../weeklyHours'
import type { PlannedPractice, PracticeInput } from './types'

/** The minutes a game keeps free before it where its division saved none. */
export const DEFAULT_BUFFER_MINUTES = 15

/** What a run has planned so far, which its later steps work around. */
export interface Planned {
  games: ReadonlyArray<
    Pick<
      PlannedGame,
      | 'divisionId'
      | 'homeTeamId'
      | 'awayTeamId'
      | 'fieldId'
      | 'startAt'
      | 'endAt'
    >
  >
  practices: readonly PlannedPractice[]
  /** Each game division's minutes free before a game on its field, by id. */
  buffers: Readonly<Record<string, number>>
  /**
   * The zone of each division with practices, by id: a practice holds its
   * team's day there, in whichever league's input it is entered.
   */
  zones: Readonly<Record<string, string>>
}

/**
 * Reads the local day of instants. Practices share their starts, and reading a
 * day is slow, so each is kept for as long as the reader is.
 */
function dayReader(): (instant: number, zone: string) => string {
  const zones = new Map<string, Map<number, string>>()
  return (instant, zone) => {
    let days = zones.get(zone)
    if (days === undefined) zones.set(zone, (days = new Map()))
    let day = days.get(instant)
    if (day === undefined) {
      day = gameCalendarDay(new Date(instant).toISOString(), zone)
      days.set(instant, day)
    }
    return day
  }
}

const bufferMs = (
  buffers: Planned['buffers'],
  { divisionId }: { divisionId: string }
): number => (buffers[divisionId] ?? DEFAULT_BUFFER_MINUTES) * 60_000

/** The days, each a list, that one of these teams gains; the lists are new. */
class DayLists {
  private readonly added = new Set<string>()
  constructor(readonly days: Record<string, string[]>) {}

  add(team: string, day: string): void {
    // Copied once: the input the lists came from is not changed.
    if (this.added.has(team)) this.days[team].push(day)
    else {
      this.days[team] = [...(this.days[team] ?? []), day]
      this.added.add(team)
    }
  }
}

/**
 * A league's input with what the run has planned entered in it as if it were
 * published, the way `practiceInput` enters what is: every planned game and
 * practice is a hard hold for the rest of the run. A practice of one of the
 * input's own divisions counts toward its week, and other teams of the
 * division may join its slot. The input itself is not changed.
 */
export function withPlanned(
  input: PracticeInput,
  planned: Planned
): PracticeInput {
  return finishSteps(withPlannedSteps(input, planned))
}

/** `withPlanned` in steps, for a server that answers others between them. */
export function* withPlannedSteps(
  input: PracticeInput,
  { games, practices, buffers, zones }: Planned
): Generator<void, PracticeInput> {
  const dayOf = dayReader()
  const fields = new Set(input.fields.map(field => field.id))
  const fieldBusy = [...input.fieldBusy]
  const teamBusy = [...input.teamBusy]
  const practiceDayHolds = [...(input.practiceDayHolds ?? [])]
  const divisions = input.divisions.map(division => ({
    ...division,
    practiced: new DayLists({ ...division.practiceDates }),
    occupied: new DayLists({ ...division.occupiedPracticeDates }),
    slots: [...(division.publishedSlots ?? [])]
  }))
  const byId = new Map(divisions.map(division => [division.id, division]))
  const divisionsOf = new Map<string, typeof divisions>()
  for (const division of divisions)
    for (const team of division.teamIds) {
      const list = divisionsOf.get(team)
      if (list === undefined) divisionsOf.set(team, [division])
      else list.push(division)
    }
  const gameDays = new DayLists({ ...input.gameDays })
  const byZone = new Map(
    Object.entries(input.gameDaysByTimezone ?? {}).map(([zone, days]) => [
      zone,
      new DayLists({ ...days })
    ])
  )
  /** Marks a game's or practice's day in each of its team's divisions. */
  function mark(team: string, start: number, practice: boolean): void {
    for (const division of divisionsOf.get(team) ?? []) {
      const day = dayOf(start, division.timezone)
      const days = byZone.get(division.timezone) ?? gameDays
      days.add(team, day)
      if (practice) division.occupied.add(team, day)
    }
  }
  for (const [index, game] of games.entries()) {
    if (index % 128 === 0) yield
    const start = Date.parse(game.startAt)
    const end = Date.parse(game.endAt)
    if (fields.has(game.fieldId))
      fieldBusy.push({
        fieldId: game.fieldId,
        start: start - bufferMs(buffers, game),
        end
      })
    const teamIds = [game.homeTeamId, game.awayTeamId]
    // A team of neither these divisions nor their coaches holds nothing here.
    const held = teamIds.filter(
      id => divisionsOf.has(id) || input.headCoaches[id] !== undefined
    )
    if (held.length === 0) continue
    teamBusy.push({ teamIds: held, start, end, game: true })
    for (const team of held) mark(team, start, false)
  }
  for (const [index, practice] of practices.entries()) {
    if (index % 128 === 0) yield
    const { divisionId, teamId, fieldId } = practice
    const start = Date.parse(practice.startAt)
    const end = Date.parse(practice.endAt)
    const own = byId.get(divisionId)
    if (fields.has(fieldId))
      fieldBusy.push({
        fieldId,
        start,
        end,
        ...(own !== undefined && { divisionId, teamId })
      })
    if (divisionsOf.has(teamId) || input.headCoaches[teamId] !== undefined)
      teamBusy.push({
        teamIds: [teamId],
        start,
        end,
        ...(own !== undefined && { fieldId, divisionId })
      })
    mark(teamId, start, true)
    const zone = own?.timezone ?? zones[divisionId] ?? 'UTC'
    const day = dayOf(start, zone)
    if (divisionsOf.has(teamId))
      practiceDayHolds.push({
        teamId,
        start: wallInstant(day, '00:00', zone),
        end: wallInstant(day, '24:00', zone)
      })
    if (own === undefined) continue
    own.practiced.add(teamId, day)
    if (
      own.settings.blocks.some(({ from, until }) => from <= day && day <= until)
    )
      own.slots.push({
        teamId,
        fieldId,
        date: day,
        minute: wallMinutes(eventWallTime(practice.startAt, zone))
      })
  }
  return {
    ...input,
    fieldBusy,
    teamBusy,
    practiceDayHolds,
    gameDays: gameDays.days,
    ...(input.gameDaysByTimezone !== undefined && {
      gameDaysByTimezone: Object.fromEntries(
        [...byZone].map(([zone, { days }]) => [zone, days])
      )
    }),
    divisions: divisions.map(({ practiced, occupied, slots, ...division }) => ({
      ...division,
      practiceDates: practiced.days,
      // Without them a division reads the days of `gameDays`, marked above.
      ...(division.occupiedPracticeDates !== undefined && {
        occupiedPracticeDates: occupied.days
      }),
      ...((division.publishedSlots !== undefined || slots.length > 0) && {
        publishedSlots: slots.sort((a, b) =>
          a.date === b.date ? a.minute - b.minute : a.date < b.date ? -1 : 1
        )
      })
    }))
  }
}

/** Why a game takes a practice's place. */
export type DisplacementCause = 'overlap' | 'sameDay' | 'coach'

export interface DisplacementContext {
  buffers: Planned['buffers']
  /** The zone of each field practices are on (`practiceFields`), by id. */
  fieldZones: Readonly<Record<string, string>>
  /** The run's teams that share a head coach (`SchedulePreview`). */
  sharedCoaches: readonly SharedCoaches[]
}

/**
 * The practices a game takes the place of, each with its cause, the first
 * that applies: the game, with the time its division keeps free before it,
 * meets the practice on its field, or meets it in time with a team in both;
 * one of its teams practices on the game's day, as the practice's field has
 * it; or one of its teams shares a head coach with the practicing team, where
 * their league keeps those apart. They are the practices `practiceConflicts`
 * finds once the game is planned.
 */
export function displacedBy(
  game: Planned['games'][number],
  practices: readonly PlannedPractice[],
  { buffers, fieldZones, sharedCoaches }: DisplacementContext
): Array<{ practice: PlannedPractice; cause: DisplacementCause }> {
  const dayOf = dayReader()
  const start = Date.parse(game.startAt)
  const end = Date.parse(game.endAt)
  const closes = start - bufferMs(buffers, game)
  const teams = new Set([game.homeTeamId, game.awayTeamId])
  /** By division, the teams with the head coach of one of the game's teams. */
  const coached = new Map<string, Set<string>>()
  for (const { divisionIds, teams: lists } of sharedCoaches) {
    const together = new Set(
      lists.filter(list => list.some(team => teams.has(team))).flat()
    )
    if (together.size > 0)
      for (const id of divisionIds) coached.set(id, together)
  }
  const days = new Map<string, { first: string; last: string }>()
  /** The game's days in a zone; one that ends at midnight has the day before. */
  const daysIn = (zone: string): { first: string; last: string } => {
    let known = days.get(zone)
    if (known === undefined) {
      known = { first: dayOf(start, zone), last: dayOf(end - 1, zone) }
      days.set(zone, known)
    }
    return known
  }
  const why = (practice: PlannedPractice): DisplacementCause | undefined => {
    const from = Date.parse(practice.startAt)
    const until = Date.parse(practice.endAt)
    const plays = teams.has(practice.teamId)
    const meets = from < end && start < until
    if (
      (practice.fieldId === game.fieldId && from < end && closes < until) ||
      (plays && meets)
    )
      return 'overlap'
    if (plays) {
      const zone = fieldZones[practice.fieldId] ?? 'UTC'
      const { first, last } = daysIn(zone)
      const day = dayOf(from, zone)
      if (first <= day && day <= last) return 'sameDay'
    }
    return meets &&
      coached.get(practice.divisionId)?.has(practice.teamId) === true
      ? 'coach'
      : undefined
  }
  return practices.flatMap(practice => {
    const cause = why(practice)
    return cause === undefined ? [] : [{ practice, cause }]
  })
}
