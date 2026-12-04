import { finishSteps } from '../autoScheduler/steps'
import { daysBetween } from '../calendarDates'
import { gameCalendarDay } from '../gameTime'
import { checkPracticeHorizon } from '../practiceSettings'
import { wallInstant } from '../weeklyHours'
import {
  BusyTimes,
  type PracticeWeek,
  practiceWeekSteps,
  type Slot,
  type SubmittedPracticeDates
} from './practiceCandidates'
import type {
  PlannedPractice,
  PracticeInput,
  PracticeResult,
  PracticeShortfall
} from './types'

export type { PlannedPractice, PracticeInput, PracticeShortfall } from './types'

/** Fields, team calendars, and the calendars shared by teams with the same head coach. */
class PracticeCalendar {
  readonly fields = new BusyTimes()
  private readonly practiceDays = new BusyTimes()
  private readonly teams = new BusyTimes()
  private readonly coaches = new BusyTimes()
  private readonly gameDaysByField = new Map<string, BusyTimes>()
  private readonly datesByZone = new Map<string, Map<string, Set<string>>>()

  constructor(private readonly input: PracticeInput) {}

  *load(): Generator<void, void> {
    const input = this.input
    for (const hold of input.fieldBusy) {
      yield
      this.fields.add(hold.fieldId, hold.start, hold.end)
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
      for (const team of hold.teamIds) this.holdTeam(team, hold.start, hold.end)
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
    for (const season of input.seasons) {
      const zone = season.timezone
      const days =
        season.occupiedPracticeDates ??
        input.gameDaysByTimezone?.[zone] ??
        input.gameDays
      const teams = this.datesByZone.get(zone) ?? new Map<string, Set<string>>()
      for (const [id, dates] of Object.entries(days))
        teams.set(id, new Set(dates))
      this.datesByZone.set(zone, teams)
    }
  }

  private holdTeam(team: string, start: number, end: number): void {
    this.teams.add(team, start, end)
    const coach = this.input.headCoaches[team]
    if (coach !== undefined) this.coaches.add(coach, start, end)
  }

  teamFree(team: string, slot: Slot): boolean {
    const coach = this.input.headCoaches[team]
    return (
      this.datesByZone.get(slot.timezone)!.get(team)?.has(slot.date) !== true &&
      this.gameDaysByField
        .get(slot.fieldId)!
        .free(team, slot.start, slot.start + 1) &&
      this.practiceDays.free(team, slot.start, slot.start + 1) &&
      this.teams.free(team, slot.start, slot.end) &&
      (coach === undefined || this.coaches.free(coach, slot.start, slot.end))
    )
  }

  free(team: string, slot: Slot): boolean {
    return (
      this.teamFree(team, slot) &&
      this.fields.free(slot.fieldId, slot.start, slot.end)
    )
  }

  reserve(team: string, slot: Slot): void {
    this.fields.add(slot.fieldId, slot.start, slot.end)
    this.holdTeam(team, slot.start, slot.end)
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

interface Preferences {
  anchors: Slot[]
  weekdays: number[]
  early: number
  late: number
}

function preferenceKey(week: PracticeWeek, team: string): string {
  return JSON.stringify([week.season.id, week.block.from, week.part, team])
}

function* chooseSlot(
  week: PracticeWeek,
  team: string,
  ordinal: number,
  history: Preferences,
  calendar: PracticeCalendar
): Generator<void, Slot | undefined> {
  const anchor = week.season.settings.sameSlot
    ? history.anchors[ordinal]
    : undefined
  let best: Slot | undefined
  let bestAnchor = Infinity
  let bestTime = Infinity
  let bestDay = Infinity
  for (const [index, slot] of week.slots.entries()) {
    if (index % 128 === 0) yield
    if (!calendar.free(team, slot)) continue
    const sameTime =
      anchor?.weekday === slot.weekday && slot.minute === anchor.minute
    const anchorRank = sameTime ? (slot.fieldId === anchor.fieldId ? 0 : 1) : 2
    const timeCount = week.season.settings.sameSlot
      ? 0
      : slot.minute < 17 * 60
        ? history.early
        : history.late
    const dayCount = week.season.settings.sameSlot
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
        (week.season.settings.sameSlot && anchor === undefined)
      )
        break
    }
  }
  return best
}

function* shortage(
  week: PracticeWeek,
  calendar: PracticeCalendar
): Generator<void, PracticeShortfall['cause']> {
  if (week.dates > 0 && week.dates === week.blackouts) return 'blackout'
  for (const [index, slot] of week.slots.entries()) {
    if (index % 128 === 0) yield
    if (calendar.fields.free(slot.fieldId, slot.start, slot.end))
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
  firstWeek: string,
  calendar: PracticeCalendar
): Generator<void, Demand[]> {
  const result: Demand[] = []
  const teamIds = [...new Set(weeks.flatMap(w => w.season.teamIds))].sort()
  const rotation = Math.floor(daysBetween(firstWeek, weeks[0].weekOf) / 7)
  const ranks = new Map(
    teamIds.map((id, i) => [
      id,
      (i - (rotation % teamIds.length) + teamIds.length) % teamIds.length
    ])
  )
  for (const week of weeks) {
    for (const team of week.season.teamIds) {
      let available = 0
      yield
      for (const [index, slot] of week.slots.entries()) {
        if (index % 128 === 0) yield
        if (calendar.free(team, slot)) available++
      }
      result.push({ team, week, available, rotation: ranks.get(team)! })
    }
  }
  return result.sort((a, b) => {
    if (a.available !== b.available) return a.available - b.available
    if (a.rotation !== b.rotation) return a.rotation - b.rotation
    return a.week.season.id.localeCompare(b.week.season.id, 'en')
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
  const preferences = new Map<string, Preferences>()
  for (let begin = 0; begin < weeks.length;) {
    let until = begin + 1
    while (until < weeks.length && weeks[until].weekOf === weeks[begin].weekOf)
      until++
    for (const { week, team } of yield* demands(
      weeks.slice(begin, until),
      weeks[0].weekOf,
      calendar
    )) {
      const key = preferenceKey(week, team)
      let history = preferences.get(key)
      if (history === undefined) {
        history = {
          anchors: [],
          weekdays: [0, 0, 0, 0, 0, 0, 0],
          early: 0,
          late: 0
        }
        preferences.set(key, history)
      }
      let placed = week.scheduled.get(team) ?? 0
      for (; placed < week.wanted; placed++) {
        const slot = yield* chooseSlot(week, team, placed, history, calendar)
        if (slot === undefined) break
        calendar.reserve(team, slot)
        history.anchors[placed] ??= slot
        history.weekdays[slot.weekday]++
        if (slot.minute < 17 * 60) history.early++
        else history.late++
        const startAt = new Date(slot.start).toISOString()
        practices.push({
          key: 'practice:' + week.season.id + ':' + team + ':' + startAt,
          seasonId: week.season.id,
          teamId: team,
          fieldId: slot.fieldId,
          startAt,
          endAt: new Date(slot.end).toISOString()
        })
      }
      if (placed < week.wanted)
        shortfalls.push({
          seasonId: week.season.id,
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
  for (const season of input.seasons)
    checkPracticeHorizon(season.settings.blocks)
  if (practices.length === 0) return []
  const zones = new Map(
    input.seasons.map(season => [season.id, season.timezone])
  )
  const submitted = new Map<string, SubmittedPracticeDates>()
  for (const practice of practices) {
    const zone = zones.get(practice.seasonId)
    const start = Date.parse(practice.startAt)
    if (zone == null || !Number.isFinite(start)) continue
    const date = gameCalendarDay(new Date(start).toISOString(), zone)
    let days = submitted.get(practice.seasonId)
    if (days == null) {
      days = new Map()
      submitted.set(practice.seasonId, days)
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
        JSON.stringify([week.season.id, slot.fieldId, slot.start]),
        { week, slot }
      )
  const counts = new Map<string, number>()
  const keys = new Set<string>()
  const stale: string[] = []
  for (const practice of practices) {
    const choice = placements.get(
      JSON.stringify([
        practice.seasonId,
        practice.fieldId,
        Date.parse(practice.startAt)
      ])
    )
    if (
      choice === undefined ||
      !choice.week.season.teamIds.includes(practice.teamId) ||
      Date.parse(practice.endAt) !== choice.slot.end ||
      keys.has(practice.key) ||
      !calendar.free(practice.teamId, choice.slot)
    ) {
      stale.push(practice.key)
      continue
    }
    const key = JSON.stringify([
      choice.week.season.id,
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
    calendar.reserve(practice.teamId, choice.slot)
  }
  return stale
}
