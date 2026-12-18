import { finishSteps } from '../autoScheduler/steps'
import { addDays, daysBetween } from '../calendarDates'
import { weekdayOf } from '../fieldAvailability'
import { gameCalendarDay } from '../gameTime'
import { checkPracticeHorizon } from '../practiceSettings'
import { wallInstant } from '../weeklyHours'
import {
  BusyTimes,
  fieldFree,
  joinable,
  type PracticeWeek,
  practiceWeekSteps,
  type Slot,
  SlotHolds,
  type SubmittedPracticeDates
} from './practiceCandidates'
import type {
  PlannedPractice,
  PracticeInput,
  PracticeResult,
  PracticeShortfall
} from './types'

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
   * How a team of `division` may take the slot, if it may. Another league's
   * booking leaves the field free, as the publish recheck reads it, but a
   * slot on it is taken only after every free and shared one.
   */
  taking(team: string, slot: Slot, division: Division): Taking {
    if (!this.teamFree(team, slot, division)) return undefined
    const held = this.fields.meets(slot.fieldId, slot.start, slot.end)
    if (held === undefined)
      return this.soft.free(slot.fieldId, slot.start, slot.end)
        ? 'free'
        : 'soft'
    return held !== null && joinable(held, division) ? 'join' : undefined
  }

  free(team: string, slot: Slot, division: Division): boolean {
    return this.taking(team, slot, division) !== undefined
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
      if (!division.settings.sameSlot) {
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

function* chooseSlot(
  week: PracticeWeek,
  team: string,
  ordinal: number,
  history: Preferences,
  calendar: PracticeCalendar
): Generator<void, Slot | undefined> {
  const anchor = week.division.settings.sameSlot
    ? history.anchors[ordinal]
    : undefined
  let best: Slot | undefined
  let bestAnchor = Infinity
  let bestTime = Infinity
  let bestDay = Infinity
  // A slot another team of the division holds is joined only when the week has
  // no free one left: the anchor's first, then the earliest.
  let join: Slot | undefined
  let joinAnchor = Infinity
  // A slot over another league's booking only when neither is left.
  let soft: Slot | undefined
  let softAnchor = Infinity
  for (const [index, slot] of week.slots.entries()) {
    if (index % 128 === 0) yield
    const taking = calendar.taking(team, slot, week.division)
    if (taking === undefined) continue
    const sameTime =
      anchor?.weekday === slot.weekday && slot.minute === anchor.minute
    const anchorRank = sameTime ? (slot.fieldId === anchor.fieldId ? 0 : 1) : 2
    if (taking === 'join') {
      if (anchorRank < joinAnchor) {
        join = slot
        joinAnchor = anchorRank
      }
      continue
    }
    if (taking === 'soft') {
      if (anchorRank < softAnchor) {
        soft = slot
        softAnchor = anchorRank
      }
      continue
    }
    const timeCount = week.division.settings.sameSlot
      ? 0
      : slot.minute < LATE_START
        ? history.early
        : history.late
    const dayCount = week.division.settings.sameSlot
      ? 0
      : history.weekdays[slot.weekday]
    if (
      anchorRank < bestAnchor ||
      (anchorRank === bestAnchor &&
        (timeCount < bestTime ||
          (timeCount === bestTime && dayCount < bestDay)))
    ) {
      best = slot
      bestAnchor = anchorRank
      bestTime = timeCount
      bestDay = dayCount
      // Slots are in date, local time and field order, giving stable ties.
      if (
        anchorRank === 0 ||
        (week.division.settings.sameSlot && anchor === undefined)
      )
        break
    }
  }
  return best ?? join ?? soft
}

function* shortage(
  week: PracticeWeek,
  calendar: PracticeCalendar
): Generator<void, PracticeShortfall['cause']> {
  if (week.dates > 0 && week.dates === week.blackouts) return 'blackout'
  for (const [index, slot] of week.slots.entries()) {
    if (index % 128 === 0) yield
    // A slot the division's teams may still join is field time too.
    if (
      fieldFree(
        calendar.fields,
        week.division,
        slot.fieldId,
        slot.start,
        slot.end
      )
    )
      return 'teamBusy'
  }
  return 'noFieldTime'
}

interface Demand {
  week: PracticeWeek
  team: string
  available: number
  rotation: number
}

function* demands(
  weeks: PracticeWeek[],
  calendar: PracticeCalendar
): Generator<void, Demand[]> {
  const result: Demand[] = []
  const teamIds = [...new Set(weeks.flatMap(w => w.division.teamIds))].sort()
  // Count calendar weeks from a fixed Monday so rebuilding later keeps the same turn.
  const rotation = daysBetween('1970-01-05', weeks[0].weekOf) / 7
  const ranks = new Map(
    teamIds.map((id, i) => [
      id,
      (i - (rotation % teamIds.length) + teamIds.length) % teamIds.length
    ])
  )
  for (const week of weeks) {
    for (const team of week.division.teamIds) {
      let available = 0
      yield
      for (const [index, slot] of week.slots.entries()) {
        if (index % 128 === 0) yield
        if (calendar.free(team, slot, week.division)) available++
      }
      result.push({ team, week, available, rotation: ranks.get(team)! })
    }
  }
  return result.sort((a, b) => {
    if (a.available !== b.available) return a.available - b.available
    if (a.rotation !== b.rotation) return a.rotation - b.rotation
    return a.week.division.id.localeCompare(b.week.division.id, 'en')
  })
}

/** Place each team's weekly practices, prioritizing teams with fewer legal times. */
export function buildPractices(input: PracticeInput): PracticeResult {
  return finishSteps(buildPracticeSteps(input))
}

export function* buildPracticeSteps(
  input: PracticeInput
): Generator<void, PracticeResult> {
  const calendar = new PracticeCalendar(input)
  yield* calendar.load()
  const weeks = yield* practiceWeekSteps(input, calendar.fields)
  const practices: PlannedPractice[] = []
  const shortfalls: PracticeShortfall[] = []
  const preferences = yield* publishedPreferences(input)
  for (let begin = 0; begin < weeks.length;) {
    let until = begin + 1
    while (until < weeks.length && weeks[until].weekOf === weeks[begin].weekOf)
      until++
    for (const { week, team } of yield* demands(
      weeks.slice(begin, until),
      calendar
    )) {
      let placed = week.scheduled.get(team) ?? 0
      if (placed >= week.wanted) continue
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
          placed
        )
      )
      for (let ordinal = 0; ordinal < week.wanted; ordinal++) {
        if (occupied.has(ordinal)) continue
        const slot = yield* chooseSlot(week, team, ordinal, history, calendar)
        if (slot === undefined) break
        calendar.reserve(team, slot, week.division)
        placed++
        history.anchors[ordinal] ??= slot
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
      if (placed < week.wanted)
        shortfalls.push({
          divisionId: week.division.id,
          teamId: team,
          weekOf: week.weekOf,
          part: week.part,
          wanted: week.wanted,
          placed,
          cause: yield* shortage(week, calendar)
        })
    }
    begin = until
  }
  practices.sort((a, b) => {
    if (a.startAt !== b.startAt) return a.startAt < b.startAt ? -1 : 1
    if (a.fieldId !== b.fieldId) return a.fieldId < b.fieldId ? -1 : 1
    return a.key.localeCompare(b.key, 'en')
  })
  return { practices, shortfalls }
}

/** Check the proposed times themselves against the current calendar. Other legal schedules can exist. */
export function practiceConflicts(
  input: PracticeInput,
  practices: PlannedPractice[]
): string[] {
  for (const division of input.divisions)
    checkPracticeHorizon(division.settings.blocks)
  if (practices.length === 0) return []
  const zones = new Map(
    input.divisions.map(division => [division.id, division.timezone])
  )
  const submitted = new Map<string, SubmittedPracticeDates>()
  for (const practice of practices) {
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
  finishSteps(calendar.load())
  const placements = new Map<string, { week: PracticeWeek; slot: Slot }>()
  for (const week of finishSteps(
    practiceWeekSteps(input, calendar.fields, submitted)
  ))
    for (const slot of week.slots)
      placements.set(
        JSON.stringify([week.division.id, slot.fieldId, slot.start]),
        { week, slot }
      )
  const counts = new Map<string, number>()
  const keys = new Set<string>()
  const stale: string[] = []
  for (const practice of practices) {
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
      !calendar.free(practice.teamId, choice.slot, choice.week.division)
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
