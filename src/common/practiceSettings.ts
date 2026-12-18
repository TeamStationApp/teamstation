import { asTimedBlackouts, type TimedBlackout } from './blackouts'
import { daysBetween } from './calendarDates'
import { asCalendarDate, isRecord } from './groupCreation'
import { asBlackouts } from './venues'
import { asWeeklyHours, wallMinutes, type WeekdayHours } from './weeklyHours'

export interface PracticeBlock {
  from: string
  until: string
  hours: WeekdayHours[]
  weekdayPractices: number
  weekendPractices: number
}

export interface PracticeSettings {
  fieldIds: string[]
  practiceMinutes: number
  sameSlot: boolean
  /** How many other teams of the division may share one practice slot. */
  shareTeams: number
  blocks: PracticeBlock[]
  /** Days closed to the division's practices in every date window. */
  blackouts: string[]
  timedBlackouts: TimedBlackout[]
}

export const PRACTICE_MINUTES = { min: 30, max: 240 } as const

/** At most this many other teams share a team's practice slot. */
export const MAX_SHARE_TEAMS = 4

/** Limit expanded calendar dates, including partial weeks, while allowing gaps between blocks. */
export function checkPracticeHorizon(blocks: PracticeBlock[]): void {
  const days = blocks.reduce(
    (sum, block) => sum + daysBetween(block.from, block.until) + 1,
    0
  )
  if (days > 731)
    throw new TypeError(
      'Choose at most 731 days across the practice date windows'
    )
}

function count(raw: unknown, max: number): number {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0 || raw > max)
    throw new TypeError(`Choose a practice count from 0 to ${max}`)
  return raw
}

function asPracticeBlock(raw: unknown): PracticeBlock {
  if (!isRecord(raw)) throw new TypeError('Choose a practice date window')
  const from = asCalendarDate(raw.from)
  const until = asCalendarDate(raw.until)
  if (until < from)
    throw new TypeError('End the practice date window on or after it starts')
  const hours = asWeeklyHours(raw.hours)
  if (
    hours.some(
      day =>
        wallMinutes(day.start) % 30 !== 0 || wallMinutes(day.end) % 30 !== 0
    )
  )
    throw new TypeError('Choose practice hours in 30-minute steps')
  return {
    from,
    until,
    hours,
    weekdayPractices: count(raw.weekdayPractices, 7),
    weekendPractices: count(raw.weekendPractices, 2)
  }
}

/** Practice settings have their own date ranges, independent of the division's game dates. */
export function asPracticeSettings(raw: unknown): PracticeSettings {
  if (!isRecord(raw))
    throw new TypeError('Choose the division’s practice settings')
  const {
    fieldIds = [],
    practiceMinutes = 90,
    sameSlot = true,
    shareTeams = 0,
    blocks: supplied = [],
    blackouts = [],
    timedBlackouts = []
  } = raw
  if (
    !Array.isArray(fieldIds) ||
    !fieldIds.every(
      (id: unknown): id is string =>
        typeof id === 'string' && id.trim().length > 0
    )
  )
    throw new TypeError('Choose practice fields')
  if (
    typeof practiceMinutes !== 'number' ||
    !Number.isInteger(practiceMinutes) ||
    practiceMinutes < PRACTICE_MINUTES.min ||
    practiceMinutes > PRACTICE_MINUTES.max ||
    practiceMinutes % 30 !== 0
  )
    throw new TypeError(
      'Choose a practice length from 30 to 240 minutes in 30-minute steps'
    )
  if (typeof sameSlot !== 'boolean')
    throw new TypeError('Choose whether to prefer the same day each week')
  if (
    typeof shareTeams !== 'number' ||
    !Number.isInteger(shareTeams) ||
    shareTeams < 0 ||
    shareTeams > MAX_SHARE_TEAMS
  )
    throw new TypeError(
      `Choose from 0 to ${MAX_SHARE_TEAMS} other teams to share a practice`
    )
  if (!Array.isArray(supplied) || supplied.length > 20)
    throw new TypeError('Choose at most 20 practice date windows')
  const blocks = supplied
    .map(asPracticeBlock)
    .sort((a, b) => a.from.localeCompare(b.from))
  for (let i = 1; i < blocks.length; i++) {
    if (blocks[i].from <= blocks[i - 1].until)
      throw new TypeError('Practice date windows can’t overlap')
  }
  return {
    fieldIds: [...new Set(fieldIds)],
    practiceMinutes,
    sameSlot,
    shareTeams,
    blocks,
    blackouts: asBlackouts(blackouts),
    timedBlackouts: asTimedBlackouts(timedBlackouts)
  }
}
