import { priorityLevels } from '../autoScheduler/fieldRanks'
import { finishSteps } from '../autoScheduler/steps'
import { addDays, daysBetween } from '../calendarDates'
import { weekdayOf } from '../fieldAvailability'
import { gameCalendarDay } from '../gameTime'
import { checkPracticeHorizon } from '../practiceSettings'
import type { BuildSession, PracticeLimit } from '../schedulePreviews'
import { type EngineDecision, EngineFailureError } from '../scheduler/wire'
import { wallInstant, wallMinutes } from '../weeklyHours'
import {
  BusyTimes,
  fieldFree,
  joinable,
  type PracticeWeek,
  practiceWeekSteps,
  type Slot,
  SlotHolds,
  type SlotWindow,
  type SubmittedPracticeDates
} from './practiceCandidates'
import type {
  PlannedPractice,
  PracticeInput,
  PracticeResult,
  PracticeShortfall
} from './types'
import {
  type PracticeWeekAnswer,
  type PracticeWeekRequest,
  readPracticeWeek,
  type WireDemand,
  type WireSlot
} from './wire'

export type { PlannedPractice, PracticeInput, PracticeShortfall } from './types'

type Division = PracticeInput['divisions'][number]

/**
 * How a team may take a slot: on a free field, joining its division's teams
 * there, over another league's booking, or not at all.
 */
type Taking = 'free' | 'join' | 'soft' | undefined

/**
 * Fields, team calendars, and the calendars shared by teams with the same
 * head coach. The practice slots of the divisions being placed are held apart
 * from what closes a field or a coach's time whole, so teams of one division
 * may share a slot up to its share.
 */
class PracticeCalendar {
  readonly fields = new SlotHolds()
  /** Other leagues' bookings, by field, which a practice takes only last. */
  private readonly soft = new BusyTimes()
  private readonly practiceDays = new BusyTimes()
  private readonly teams = new BusyTimes()
  private readonly coaches = new SlotHolds()
  private readonly gameDaysByField = new Map<string, BusyTimes>()
  private readonly datesByZone = new Map<string, Map<string, Set<string>>>()
  /** The divisions being placed. */
  private readonly placed: Set<string>

  constructor(private readonly input: PracticeInput) {
    this.placed = new Set(input.divisions.map(division => division.id))
  }

  *load(): Generator<void, void> {
    const input = this.input
    for (const hold of input.fieldBusy) {
      yield
      // A published practice of a division being placed is one team in its
      // slot; anything else holds the field whole.
      if (hold.divisionId !== undefined && this.placed.has(hold.divisionId))
        this.fields.hold(
          hold.fieldId,
          hold.start,
          hold.end,
          hold.divisionId,
          hold.fieldId
        )
      else this.fields.close(hold.fieldId, hold.start, hold.end)
    }
    for (const hold of input.softFieldBusy ?? []) {
      yield
      this.soft.add(hold.fieldId, hold.start, hold.end)
    }
    for (const hold of input.practiceDayHolds ?? []) {
      yield
      this.practiceDays.add(hold.teamId, hold.start, hold.end)
    }
    const gameDaysByZone = new Map<string, BusyTimes>()
    for (const field of input.fields) {
      const zone = field.availability.timezone
      const days = gameDaysByZone.get(zone) ?? new BusyTimes()
      gameDaysByZone.set(zone, days)
      this.gameDaysByField.set(field.id, days)
    }
    for (const hold of input.teamBusy) {
      yield
      for (const team of hold.teamIds) {
        this.teams.add(team, hold.start, hold.end)
        const coach = this.input.headCoaches[team]
        if (coach === undefined) continue
        // The coach of a published practice of a division being placed holds
        // its slot, which another of the coach's teams may share.
        if (
          hold.fieldId !== undefined &&
          hold.divisionId !== undefined &&
          this.placed.has(hold.divisionId)
        )
          this.coaches.hold(
            coach,
            hold.start,
            hold.end,
            hold.divisionId,
            hold.fieldId
          )
        else this.coaches.close(coach, hold.start, hold.end)
      }
      if (hold.game !== true) continue
      // Publishing this practice first would reserve its field-local day against games.
      // A game ending at midnight occupies only the previous day.
      for (const [zone, days] of gameDaysByZone) {
        const first = gameCalendarDay(new Date(hold.start).toISOString(), zone)
        const last = gameCalendarDay(new Date(hold.end - 1).toISOString(), zone)
        const from = wallInstant(first, '00:00', zone)
        const until = wallInstant(last, '24:00', zone)
        for (const team of hold.teamIds) days.add(team, from, until)
      }
    }
    for (const division of input.divisions) {
      const zone = division.timezone
      const days =
        division.occupiedPracticeDates ??
        input.gameDaysByTimezone?.[zone] ??
        input.gameDays
      const teams = this.datesByZone.get(zone) ?? new Map<string, Set<string>>()
      for (const [id, dates] of Object.entries(days))
        teams.set(id, new Set(dates))
      this.datesByZone.set(zone, teams)
    }
  }

  /**
   * Whether the team's head coach is free then: nothing of the coach's holds
   * the time, or it is the very slot, on the same field, that another of the
   * coach's teams of the division holds.
   */
  private coachFree(team: string, slot: Slot, division: Division): boolean {
    const coach = this.input.headCoaches[team]
    if (coach === undefined) return true
    const held = this.coaches.meets(coach, slot.start, slot.end)
    return (
      held === undefined ||
      (held !== null &&
        held.divisionId === division.id &&
        held.fieldId === slot.fieldId)
    )
  }

  teamFree(team: string, slot: Slot, division: Division): boolean {
    return (
      this.datesByZone.get(slot.timezone)!.get(team)?.has(slot.date) !== true &&
      this.gameDaysByField
        .get(slot.fieldId)!
        .free(team, slot.start, slot.start + 1) &&
      this.practiceDays.free(team, slot.start, slot.start + 1) &&
      this.teams.free(team, slot.start, slot.end) &&
      this.coachFree(team, slot, division)
    )
  }

  /**
   * How a team of the window's division may take the slot, if it may. Another league's
   * booking leaves the field free, as the publish recheck reads it, but a
   * slot on it is taken only after every free and shared one.
   */
  taking(team: string, slot: Slot, window: SlotWindow): Taking {
    if (!this.teamFree(team, slot, window.division)) return undefined
    const held = this.fields.meets(slot.fieldId, slot.start, slot.end)
    if (held === undefined)
      return this.soft.free(slot.fieldId, slot.start, slot.end)
        ? 'free'
        : 'soft'
    return held !== null && joinable(held, window) ? 'join' : undefined
  }

  /** How many published practices hold this very slot. */
  teamsIn(slot: Slot): number {
    return this.fields.meets(slot.fieldId, slot.start, slot.end)?.teams ?? 0
  }

  free(team: string, slot: Slot, window: SlotWindow): boolean {
    return this.taking(team, slot, window) !== undefined
  }

  reserve(team: string, slot: Slot, division: Division): void {
    this.fields.hold(
      slot.fieldId,
      slot.start,
      slot.end,
      division.id,
      slot.fieldId
    )
    this.teams.add(team, slot.start, slot.end)
    const coach = this.input.headCoaches[team]
    if (coach !== undefined)
      this.coaches.hold(coach, slot.start, slot.end, division.id, slot.fieldId)
    if (this.datesByZone.size > 1)
      this.practiceDays.add(
        team,
        wallInstant(slot.date, '00:00', slot.timezone),
        wallInstant(slot.date, '24:00', slot.timezone)
      )
    for (const [zone, teams] of this.datesByZone) {
      let dates = teams.get(team)
      if (dates === undefined) {
        dates = new Set()
        teams.set(team, dates)
      }
      dates.add(
        zone === slot.timezone
          ? slot.date
          : gameCalendarDay(new Date(slot.start).toISOString(), zone)
      )
    }
  }
}

type Anchor = Pick<Slot, 'weekday' | 'minute' | 'fieldId'>

interface Preferences {
  anchors: Array<Anchor | undefined>
  published: Map<string, Anchor[]>
  weekdays: number[]
  early: number
  late: number
}

const LATE_START = 17 * 60

function countStart(
  history: Preferences,
  weekday: number,
  minute: number
): void {
  history.weekdays[weekday]++
  if (minute < LATE_START) history.early++
  else history.late++
}

function preferencesFor(
  preferences: Map<string, Preferences>,
  division: string,
  blockFrom: string,
  part: PracticeWeek['part'],
  team: string
): Preferences {
  const key = JSON.stringify([division, blockFrom, part, team])
  let history = preferences.get(key)
  if (history === undefined) {
    history = {
      anchors: [],
      published: new Map(),
      weekdays: [0, 0, 0, 0, 0, 0, 0],
      early: 0,
      late: 0
    }
    preferences.set(key, history)
  }
  return history
}

/** Match the known nights first. A moved practice (or an older date-only hold)
 * then counts toward the first remaining weekly placement. */
function occupiedOrdinals(
  anchors: Array<Anchor | undefined>,
  published: Anchor[],
  scheduled: number
): number[] {
  const used = new Set<number>()
  const ordinals = published.map(slot => {
    const index = anchors.findIndex(
      (anchor, i) => anchor?.weekday === slot.weekday && !used.has(i)
    )
    if (index >= 0) used.add(index)
    return index
  })
  let next = 0
  for (let i = 0; i < scheduled; i++) {
    if (ordinals[i] >= 0) continue
    while (used.has(next)) next++
    ordinals[i] = next++
  }
  return ordinals
}

function* publishedPreferences(
  input: PracticeInput
): Generator<void, Map<string, Preferences>> {
  const preferences = new Map<string, Preferences>()
  for (const division of input.divisions) {
    for (const [i, slot] of (division.publishedSlots ?? []).entries()) {
      if (i % 128 === 0) yield
      const block = division.settings.blocks.find(
        b => b.from <= slot.date && slot.date <= b.until
      )
      if (block === undefined) continue
      const weekday = weekdayOf(slot.date)
      const part = weekday === 0 || weekday === 6 ? 'weekend' : 'weekdays'
      const wanted =
        part === 'weekend' ? block.weekendPractices : block.weekdayPractices
      if (wanted === 0) continue
      const history = preferencesFor(
        preferences,
        division.id,
        block.from,
        part,
        slot.teamId
      )
      if (!block.sameSlot) {
        countStart(history, weekday, slot.minute)
        continue
      }
      const weekOf = addDays(slot.date, -((weekday + 6) % 7))
      let slots = history.published.get(weekOf)
      if (slots === undefined) {
        slots = []
        history.published.set(weekOf, slots)
      }
      if (slots.length < wanted)
        slots.push({ weekday, minute: slot.minute, fieldId: slot.fieldId })
    }
  }
  // Process whole weeks so a surviving second practice still has its own ordinal.
  // The first published slot for each ordinal remains its anchor through one-offs.
  for (const history of preferences.values()) {
    for (const slots of history.published.values()) {
      yield
      if (slots.length <= history.anchors.length) continue
      const ordinals = occupiedOrdinals(history.anchors, slots, slots.length)
      for (const [i, ordinal] of ordinals.entries())
        history.anchors[ordinal] ??= slots[i]
    }
  }
  return preferences
}

function* shortage(
  week: PracticeWeek,
  calendar: PracticeCalendar
): Generator<void, PracticeShortfall['cause']> {
  if (week.dates > 0 && week.dates === week.blackouts) return 'blackout'
  for (const [index, slot] of week.slots.entries()) {
    if (index % 128 === 0) yield
    // A slot the division's teams may still join is field time too.
    if (fieldFree(calendar.fields, week, slot.fieldId, slot.start, slot.end))
      return 'teamBusy'
  }
  return 'noFieldTime'
}

/** What a team still wants in one part of a week. */
interface Demand {
  week: PracticeWeek
  team: string
  history: Preferences
  /** The weekly placements still to fill, by their place in the week. */
  open: number[]
  wanted: number
  /** The slots it may take, beside the request's list of them. */
  slots: Slot[]
}

/** Costs of leaving a team's usual slot: another field, or another time. */
const OTHER_FIELD = 8
const OTHER_TIME = 16

/**
 * What each slot costs the team: with the same day preferred, how far it is
 * from the usual slots still to fill, a team with none yet having no cost;
 * otherwise the bands of the day and the weekdays it has practiced more than
 * the least of those it may take, the band first.
 */
function habits({ week, history, open, slots }: Demand): number[] {
  if (week.block.sameSlot) {
    const anchors = open.flatMap(ordinal => history.anchors[ordinal] ?? [])
    if (anchors.length === 0) return slots.map(() => 0)
    return slots.map(slot =>
      Math.min(
        ...anchors.map(anchor =>
          anchor.weekday !== slot.weekday || anchor.minute !== slot.minute
            ? OTHER_TIME
            : anchor.fieldId === slot.fieldId
              ? 0
              : OTHER_FIELD
        )
      )
    )
  }
  const bands = slots.map(({ minute }) =>
    minute < LATE_START ? history.early : history.late
  )
  const days = slots.map(({ weekday }) => history.weekdays[weekday])
  const band = Math.min(...bands)
  const day = Math.min(...days)
  return slots.map(
    (_, i) => 8 * Math.min(bands[i] - band, 9) + Math.min(days[i] - day, 7)
  )
}

/**
 * How far each slot is from the team's preferred times: 0 inside one, 1 on
 * its day outside it, 2 on another day. A team with none on has no cost.
 */
function preferred({ week, team, slots }: Demand): number[] {
  const { settings } = week.division
  const days = new Map(
    (settings.teamPreferences[team] ?? []).flatMap(day =>
      day.on ? [[day.weekday, day] as const] : []
    )
  )
  if (days.size === 0) return slots.map(() => 0)
  return slots.map(({ weekday, minute }) => {
    const day = days.get(weekday)
    if (day === undefined) return 2
    return wallMinutes(day.start) <= minute &&
      minute + week.block.practiceMinutes <= wallMinutes(day.end)
      ? 0
      : 1
  })
}

/** Each division's priority level on a field, 0 the highest; -1 for none. */
function fieldLevels(input: PracticeInput): {
  count: number
  of: (division: Division, fieldId: string) => number
} {
  const levels = priorityLevels(
    input.divisions.map(({ fieldRanks = {} }) =>
      Object.fromEntries(
        Object.entries(fieldRanks).map(([id, tenths]) => [id, tenths / 10])
      )
    )
  )
  const byRank = new Map(
    levels.flatMap((ranks, level) => ranks.map(rank => [rank, level] as const))
  )
  return {
    count: levels.length,
    of: ({ fieldRanks }, fieldId) =>
      byRank.get(fieldRanks?.[fieldId] ?? NaN) ?? -1
  }
}

/** Numbers for the names a request sends, in the order they come. */
function numbered(): (name: string) => number {
  const numbers = new Map<string, number>()
  return name => {
    let number = numbers.get(name)
    if (number === undefined) {
      number = numbers.size
      numbers.set(name, number)
    }
    return number
  }
}

/** Ask the device to solve a week, the `week`th of the build's `weeks`. */
export interface PracticeWeekStep {
  week: number
  weeks: number
  /** The practices of the weeks before it. */
  placed: number
  request: WeekParts
}

/** A week's request, each of its demands already written as its JSON. */
interface WeekParts extends Pick<PracticeWeekRequest, 'slots' | 'levels'> {
  demands: string[]
}

/**
 * The JSON of a `PracticeWeekRequest`. A large league's demands are megabytes,
 * so each was written in the turn it was made in and is only joined here.
 */
export function practiceWeekJson(
  { demands, ...week }: WeekParts,
  rest: Pick<PracticeWeekRequest, 'limitMs' | 'stage' | 'start'>
): string {
  return `{"demands":[${demands.join(',')}],${JSON.stringify({ ...week, ...rest }).slice(1)}`
}

/** A solved week, handed back to the build. */
export interface PracticeWeekDone extends Pick<
  PracticeWeekAnswer,
  'chosen' | 'stage'
> {
  /** Its time limit was reached and the build ends with it. */
  stopped: boolean
}

type BuildSteps<T> = Generator<
  // eslint-disable-next-line @typescript-eslint/no-invalid-void-type
  void | PracticeWeekStep,
  T,
  PracticeWeekDone | undefined
>

/**
 * Builds the practices a week at a time: the calendars stay here, and each
 * week's slots go to the solver, whose answer comes back into the step after.
 * A run given no time (`solverLeftMs`) asks for none, as after a stop.
 */
export function* buildPracticeSteps(
  input: PracticeInput
): BuildSteps<PracticeResult> {
  const calendar = new PracticeCalendar(input)
  yield* calendar.load()
  const weeks = yield* practiceWeekSteps(input, calendar.fields)
  const practices: PlannedPractice[] = []
  const shortfalls: PracticeShortfall[] = []
  const preferences = yield* publishedPreferences(input)
  const levels = fieldLevels(input)
  // The zones a team's days are told apart in: those of its divisions.
  const zones = new Map<string, string[]>()
  for (const { teamIds, timezone } of input.divisions)
    for (const team of teamIds) {
      const list = zones.get(team)
      if (list === undefined) zones.set(team, [timezone])
      else if (!list.includes(timezone)) list.push(timezone)
    }
  const groups: PracticeWeek[][] = []
  for (const week of weeks) {
    const last = groups.at(-1)
    if (last?.[0].weekOf === week.weekOf) last.push(week)
    else groups.push([week])
  }
  let stopped = input.solverLeftMs === 0
  for (const [index, group] of groups.entries()) {
    const demands = demandsOf(group, preferences)
    if (stopped) {
      for (const { week, team, wanted } of demands)
        shortfalls.push({
          ...shortfallOf(week, team, wanted),
          cause: 'noFieldTime',
          timeLimit: true
        })
      continue
    }
    const request = yield* weekRequest(demands, calendar, levels, zones, input)
    const done = yield {
      week: index + 1,
      weeks: groups.length,
      placed: practices.length,
      request
    }
    if (done === undefined) throw new Error('A practice week was not solved')
    stopped = done.stopped
    for (const [i, demand] of demands.entries()) {
      const { week, team, history, open } = demand
      const slots = done.chosen[i]
        .map(choice => demand.slots[choice])
        .sort((a, b) => a.start - b.start)
      demand.wanted -= slots.length
      // Each usual night takes its own placement; the rest fill what is left.
      const left = [...open]
      const places = slots.map(slot => {
        const own = left.findIndex(ordinal => {
          const anchor = history.anchors[ordinal]
          return (
            anchor?.weekday === slot.weekday && anchor.minute === slot.minute
          )
        })
        return own < 0 ? undefined : left.splice(own, 1)[0]
      })
      for (const [n, slot] of slots.entries()) {
        calendar.reserve(team, slot, week.division)
        history.anchors[places[n] ?? left.shift()!] ??= slot
        countStart(history, slot.weekday, slot.minute)
        const startAt = new Date(slot.start).toISOString()
        practices.push({
          key: 'practice:' + week.division.id + ':' + team + ':' + startAt,
          divisionId: week.division.id,
          teamId: team,
          fieldId: slot.fieldId,
          startAt,
          endAt: new Date(slot.end).toISOString()
        })
      }
    }
    for (const { week, team, wanted } of demands)
      if (wanted > 0)
        shortfalls.push({
          ...shortfallOf(week, team, wanted),
          // Stopped before its most practices were known: time, not the
          // calendar, is why it is short.
          ...(stopped && done.stage === 0
            ? { cause: 'noFieldTime', timeLimit: true }
            : { cause: yield* shortage(week, calendar) })
        })
  }
  practices.sort((a, b) => {
    if (a.startAt !== b.startAt) return a.startAt < b.startAt ? -1 : 1
    if (a.fieldId !== b.fieldId) return a.fieldId < b.fieldId ? -1 : 1
    return a.key.localeCompare(b.key, 'en')
  })
  return { practices, shortfalls }
}

/** A team's line for a week part it is `missing` this many practices of. */
function shortfallOf(
  week: PracticeWeek,
  team: string,
  missing: number
): Omit<PracticeShortfall, 'cause'> {
  return {
    divisionId: week.division.id,
    teamId: team,
    weekOf: week.weekOf,
    part: week.part,
    wanted: week.wanted,
    placed: week.wanted - missing
  }
}

/** What each team still wants of a week, in the week's turn. */
function demandsOf(
  weeks: PracticeWeek[],
  preferences: Map<string, Preferences>
): Demand[] {
  const teamIds = [...new Set(weeks.flatMap(w => w.division.teamIds))].sort()
  // Count calendar weeks from a fixed Monday so rebuilding later keeps the same turn.
  const rotation = daysBetween('1970-01-05', weeks[0].weekOf) / 7
  const turns = new Map(
    teamIds.map((id, i) => [
      id,
      (i - (rotation % teamIds.length) + teamIds.length) % teamIds.length
    ])
  )
  const demands = weeks.flatMap(week =>
    week.division.teamIds.flatMap((team): Demand[] => {
      const scheduled = week.scheduled.get(team) ?? 0
      const wanted = week.wanted - scheduled
      if (wanted <= 0) return []
      const history = preferencesFor(
        preferences,
        week.division.id,
        week.block.from,
        week.part,
        team
      )
      const occupied = new Set(
        occupiedOrdinals(
          history.anchors,
          history.published.get(week.weekOf) ?? [],
          scheduled
        )
      )
      const open = Array.from({ length: week.wanted }, (_, i) => i).filter(
        ordinal => !occupied.has(ordinal)
      )
      return [{ week, team, history, open, wanted, slots: [] }]
    })
  )
  return demands.sort((a, b) => {
    const turn = turns.get(a.team)! - turns.get(b.team)!
    return turn === 0
      ? a.week.division.id.localeCompare(b.week.division.id, 'en')
      : turn
  })
}

/** The slots each demand may take, noted on it, and the week as it is sent. */
function* weekRequest(
  demands: Demand[],
  calendar: PracticeCalendar,
  levels: ReturnType<typeof fieldLevels>,
  zones: Map<string, string[]>,
  input: PracticeInput
): Generator<void, PracticeWeekStep['request']> {
  const slots: WireSlot[] = []
  const sent = new Map<Slot, number>()
  const teamOf = numbered()
  const coachOf = numbered()
  const fieldOf = numbered()
  const dayOf = numbered()
  const wire: string[] = []
  for (const demand of demands) {
    const { week, team, wanted } = demand
    const taken: number[] = []
    for (const [index, slot] of week.slots.entries()) {
      if (index % 128 === 0) yield
      const taking = calendar.taking(team, slot, week)
      if (taking === undefined) continue
      let number = sent.get(slot)
      if (number === undefined) {
        number = slots.length
        sent.set(slot, number)
        slots.push([
          fieldOf(slot.fieldId),
          slot.start,
          slot.end,
          1 + week.block.shareTeams - calendar.teamsIn(slot),
          taking === 'join' ? 1 : 0,
          taking === 'soft' ? 1 : 0,
          levels.of(week.division, slot.fieldId)
        ])
      }
      taken.push(number)
      demand.slots.push(slot)
    }
    const coach = input.headCoaches[team]
    const made: WireDemand = {
      team: teamOf(team),
      coach: coach === undefined ? -1 : coachOf(coach),
      wanted,
      slots: taken,
      days: zones
        .get(team)!
        .map(zone =>
          demand.slots.map(slot =>
            dayOf(
              zone +
                ' ' +
                (zone === slot.timezone
                  ? slot.date
                  : gameCalendarDay(new Date(slot.start).toISOString(), zone))
            )
          )
        ),
      preference: preferred(demand),
      habit: habits(demand)
    }
    wire.push(JSON.stringify(made))
  }
  return { slots, demands: wire, levels: levels.count }
}

/** Solves one week's request JSON, answering its JSON. */
export type SolvePracticeWeek = (request: string) => string | Promise<string>

/** What a build tells the device's screen, and asks it. */
export interface PracticeBuildSession extends BuildSession {
  /** A week is settled, in this many solves. */
  onSolved?: (week: number, solves: number) => void
  /** Milliseconds on a steady clock. */
  now?: () => number
}

/** How long a build may solve when its server says nothing of it. */
const DEFAULT_LIMIT_MS = 120_000

const canceled = (): EngineFailureError =>
  new EngineFailureError('canceled', 'Practice build canceled')

/** The session's answer to a limit: `use` without `onLimit`, `cancel` when it fails. */
export async function answerPracticeLimit(
  limit: PracticeLimit,
  { onProgress, onLimit, signal }: BuildSession
): Promise<EngineDecision> {
  onProgress?.(limit)
  if (onLimit == null) return 'use'
  let stop = (): void => undefined
  try {
    return await Promise.race([
      onLimit(limit),
      new Promise<EngineDecision>(resolve => {
        stop = () => {
          resolve('cancel')
        }
        signal?.addEventListener('abort', stop, { once: true })
        if (signal?.aborted === true) stop()
      })
    ])
  } catch {
    return 'cancel'
  } finally {
    signal?.removeEventListener('abort', stop)
  }
}

/**
 * Runs a build on this device: its own steps in short turns, so the page or
 * the phone stays free, and each week through `solve`. The weeks share one
 * time limit, or what earlier runs left of it (`solverLeftMs`). At it the
 * build asks: continue gives the week in progress a new limit from where it
 * stopped, use keeps what it has and solves no later week, and cancel, as the
 * session's abort, is the `canceled` failure.
 *
 * A stage of a week stopped at its limit starts its search over from the best
 * it found, so one that needs longer than the limit on this device would stop
 * there for ever. A continue that stops in the stage it went on with is
 * therefore followed by one with twice its time, until the stage is settled;
 * the next stage and the next week have the one limit again.
 */
export async function runPracticeBuild(
  input: PracticeInput,
  solve: SolvePracticeWeek,
  session: PracticeBuildSession = {}
): Promise<PracticeResult> {
  const {
    onProgress,
    onSolved,
    signal,
    now = () => performance.now()
  } = session
  const limitMs = input.solverLimitMs ?? DEFAULT_LIMIT_MS
  let left = input.solverLeftMs ?? limitMs
  let solvedMs = 0
  const checkAbort = (): void => {
    if (signal?.aborted === true) throw canceled()
  }
  const solved = async ({
    week,
    weeks,
    placed,
    request
  }: PracticeWeekStep): Promise<PracticeWeekDone> => {
    onProgress?.({
      kind: 'phase-start',
      phase: 'practices',
      detail: { week, weeks }
    })
    let from: Pick<PracticeWeekRequest, 'stage' | 'start'> = {}
    let solves = 0
    for (;;) {
      const given = left
      const started = now()
      const answer = readPracticeWeek(
        await solve(practiceWeekJson(request, { ...from, limitMs: left }))
      )
      const took = now() - started
      left = Math.max(0, left - took)
      solvedMs += took
      solves += answer.solves
      checkAbort()
      const { chosen, stage } = answer
      let stopped = false
      if (answer.limited) {
        const choice = await answerPracticeLimit(
          {
            kind: 'limit',
            stage: 'practices',
            placed: placed + chosen.reduce((sum, list) => sum + list.length, 0),
            week,
            weeks,
            solvedMs: Math.round(solvedMs)
          },
          session
        )
        if (choice === 'cancel') throw canceled()
        if (choice === 'continue') {
          left = from.stage === stage ? 2 * given : limitMs
          from = { stage, start: chosen }
          continue
        }
        stopped = true
      }
      onSolved?.(week, solves)
      // What a longer try did not use is not the next week's.
      left = Math.min(left, limitMs)
      return { chosen, stage, stopped }
    }
  }
  const steps = buildPracticeSteps(input)
  let done: PracticeWeekDone | undefined
  for (;;) {
    await new Promise<void>(resolve => setTimeout(resolve, 0))
    checkAbort()
    const until = now() + 8
    for (let i = 0; i < 64; i++) {
      const step = steps.next(done)
      done = undefined
      if (step.done === true) return step.value
      if (typeof step.value === 'object') done = await solved(step.value)
      if (now() >= until) break
    }
  }
}

/** Check the proposed times themselves against the current calendar. Other legal schedules can exist. */
export function practiceConflicts(
  input: PracticeInput,
  practices: PlannedPractice[]
): string[] {
  return finishSteps(practiceConflictSteps(input, practices))
}

/**
 * `practiceConflicts` in steps, so a server answers others between them
 * (`runCooperatively`) while it checks months of practices.
 */
export function* practiceConflictSteps(
  input: PracticeInput,
  practices: readonly PlannedPractice[]
): Generator<void, string[]> {
  for (const division of input.divisions)
    checkPracticeHorizon(division.settings.blocks)
  if (practices.length === 0) return []
  const zones = new Map(
    input.divisions.map(division => [division.id, division.timezone])
  )
  const submitted = new Map<string, SubmittedPracticeDates>()
  for (const [index, practice] of practices.entries()) {
    if (index % 128 === 0) yield
    const zone = zones.get(practice.divisionId)
    const start = Date.parse(practice.startAt)
    if (zone == null || !Number.isFinite(start)) continue
    const date = gameCalendarDay(new Date(start).toISOString(), zone)
    let days = submitted.get(practice.divisionId)
    if (days == null) {
      days = new Map()
      submitted.set(practice.divisionId, days)
    }
    let fields = days.get(date)
    if (fields == null) {
      fields = new Map()
      days.set(date, fields)
    }
    let starts = fields.get(practice.fieldId)
    if (starts == null) {
      starts = new Set()
      fields.set(practice.fieldId, starts)
    }
    starts.add(start)
  }
  const calendar = new PracticeCalendar(input)
  yield* calendar.load()
  const placements = new Map<string, { week: PracticeWeek; slot: Slot }>()
  const weeks = yield* practiceWeekSteps(input, calendar.fields, submitted)
  for (const week of weeks) {
    yield
    for (const slot of week.slots)
      placements.set(
        JSON.stringify([week.division.id, slot.fieldId, slot.start]),
        { week, slot }
      )
  }
  const counts = new Map<string, number>()
  const keys = new Set<string>()
  const stale: string[] = []
  for (const [index, practice] of practices.entries()) {
    if (index % 128 === 0) yield
    const choice = placements.get(
      JSON.stringify([
        practice.divisionId,
        practice.fieldId,
        Date.parse(practice.startAt)
      ])
    )
    if (
      choice === undefined ||
      !choice.week.division.teamIds.includes(practice.teamId) ||
      Date.parse(practice.endAt) !== choice.slot.end ||
      keys.has(practice.key) ||
      !calendar.free(practice.teamId, choice.slot, choice.week)
    ) {
      stale.push(practice.key)
      continue
    }
    const key = JSON.stringify([
      choice.week.division.id,
      choice.week.block.from,
      choice.week.weekOf,
      choice.week.part,
      practice.teamId
    ])
    const count =
      counts.get(key) ?? choice.week.scheduled.get(practice.teamId) ?? 0
    if (count >= choice.week.wanted) {
      stale.push(practice.key)
      continue
    }
    keys.add(practice.key)
    counts.set(key, count + 1)
    calendar.reserve(practice.teamId, choice.slot, choice.week.division)
  }
  return stale
}
