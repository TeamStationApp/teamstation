import { asFieldRanks, type FieldRanks } from './autoScheduler/fieldRanks'
import { asTimedBlackouts, type TimedBlackout } from './blackouts'
import { daysBetween } from './calendarDates'
import { asCalendarDate, isRecord } from './groupCreation'
import { asBlackouts } from './venues'
import { asWeeklyHours, wallMinutes, type WeekdayHours } from './weeklyHours'

/** What each practice date window sets for the practices in its dates. */
export interface WindowPractice {
  practiceMinutes: number
  /** Prefer the same day, time and field each week. */
  sameSlot: boolean
  /** How many other teams of the division may share one practice slot. */
  shareTeams: number
}

export interface PracticeBlock extends WindowPractice {
  from: string
  until: string
  hours: WeekdayHours[]
  weekdayPractices: number
  weekendPractices: number
}

/** A team's preferred practice time on one day of the week, 0 for Sunday. */
export interface TeamPreference {
  weekday: number
  /** Off keeps the time and asks nothing of the scheduler. */
  on: boolean
  start: string
  /** `24:00` is the day's end, so 00:00 to 24:00 is all day. */
  end: string
}

/** Teams' preferred practice times, by team id: at most one a weekday. */
export type TeamPreferences = Record<string, TeamPreference[]>

export interface PracticeSettings {
  fieldIds: string[]
  blocks: PracticeBlock[]
  /** Days closed to the division's practices in every date window. */
  blackouts: string[]
  timedBlackouts: TimedBlackout[]
  teamPreferences: TeamPreferences
  /**
   * The division's priority on each field for practices, by field id; a field
   * left out has 1. A save without them keeps the stored ones.
   */
  fieldRanks?: FieldRanks
}

/**
 * Practice settings as they are sent. An app from before each window had its
 * own length, same day and sharing sends one of each for the division and none
 * on the blocks, and no team preferences.
 */
export interface SubmittedPracticeSettings
  extends
    Omit<PracticeSettings, 'blocks' | 'teamPreferences'>,
    Partial<WindowPractice> {
  blocks: Array<
    Omit<PracticeBlock, keyof WindowPractice> & Partial<WindowPractice>
  >
  teamPreferences?: TeamPreferences
}

/** What a window has where nothing sets it. */
export const WINDOW_PRACTICE: WindowPractice = {
  practiceMinutes: 90,
  sameSlot: true,
  shareTeams: 0
}

export const PRACTICE_MINUTES = { min: 30, max: 240 } as const

/** At most this many other teams share a team's practice slot. */
export const MAX_SHARE_TEAMS = 4

/**
 * Whether a division has practices to schedule: a field to practice on, and a
 * date window that asks for practices on a day it has hours for and has not
 * ended by `today`, the date where the division is. The server and the
 * Auto-Scheduler's screen both decide it here.
 */
export function hasPracticeDates(
  {
    fieldIds,
    blocks
  }: {
    fieldIds: readonly string[]
    blocks: ReadonlyArray<
      Pick<PracticeBlock, 'hours' | 'weekdayPractices' | 'weekendPractices'> & {
        until?: string
      }
    >
  },
  today: string
): boolean {
  return (
    fieldIds.length > 0 &&
    blocks.some(
      ({ hours, until, weekdayPractices, weekendPractices }) =>
        (until == null || until >= today) &&
        hours.some(
          ({ weekday }) =>
            (weekday === 0 || weekday === 6
              ? weekendPractices
              : weekdayPractices) > 0
        )
    )
  )
}

/** Limit expanded calendar dates, including partial weeks, while allowing gaps between blocks. */
export function checkPracticeHorizon(
  blocks: ReadonlyArray<Pick<PracticeBlock, 'from' | 'until'>>
): void {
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

/** The window's own practice values that are given, each checked. */
function asWindowPractice(
  raw: Record<string, unknown>
): Partial<WindowPractice> {
  const { practiceMinutes, sameSlot, shareTeams } = raw
  const given: Partial<WindowPractice> = {}
  if (practiceMinutes !== undefined) {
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
    given.practiceMinutes = practiceMinutes
  }
  if (sameSlot !== undefined) {
    if (typeof sameSlot !== 'boolean')
      throw new TypeError('Choose whether to prefer the same day each week')
    given.sameSlot = sameSlot
  }
  if (shareTeams !== undefined) {
    if (
      typeof shareTeams !== 'number' ||
      !Number.isInteger(shareTeams) ||
      shareTeams < 0 ||
      shareTeams > MAX_SHARE_TEAMS
    )
      throw new TypeError(
        `Choose from 0 to ${MAX_SHARE_TEAMS} other teams to share a practice`
      )
    given.shareTeams = shareTeams
  }
  return given
}

/** A time on a 30-minute step, `24:00` only as an end. */
function asPreferredTime(raw: unknown, role: 'start' | 'end'): string {
  if (
    typeof raw !== 'string' ||
    !(
      /^([01]\d|2[0-3]):(00|30)$/.test(raw) ||
      (role === 'end' && raw === '24:00')
    )
  )
    throw new TypeError('Choose preferred times in 30-minute steps')
  return raw
}

export function asTeamPreferences(raw: unknown): TeamPreferences {
  if (!isRecord(raw)) throw new TypeError('Choose the teams’ preferred times')
  return Object.fromEntries(
    Object.entries(raw).map(([teamId, days]) => {
      if (!Array.isArray(days))
        throw new TypeError('Choose the teams’ preferred times')
      const preferences = days.map((day: unknown): TeamPreference => {
        if (
          !isRecord(day) ||
          typeof day.weekday !== 'number' ||
          !Number.isInteger(day.weekday) ||
          day.weekday < 0 ||
          day.weekday > 6
        )
          throw new TypeError('Choose a day of the week for a preferred time')
        if (typeof day.on !== 'boolean')
          throw new TypeError('Choose whether a preferred time is on')
        const start = asPreferredTime(day.start, 'start')
        const end = asPreferredTime(day.end, 'end')
        if (end <= start)
          throw new TypeError('End a preferred time after it starts')
        return { weekday: day.weekday, on: day.on, start, end }
      })
      if (new Set(preferences.map(day => day.weekday)).size !== days.length)
        throw new TypeError('Choose one preferred time a day for a team')
      return [teamId, preferences.sort((a, b) => a.weekday - b.weekday)]
    })
  )
}

function asPracticeBlock(
  raw: unknown
): SubmittedPracticeSettings['blocks'][number] {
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
    weekendPractices: count(raw.weekendPractices, 2),
    ...asWindowPractice(raw)
  }
}

/**
 * Practice settings as sent, by this app or an older one: what they leave out
 * is left out here too, for `filledPracticeSettings`. The date windows have
 * their own ranges, independent of the division's game dates.
 */
export function asSubmittedPracticeSettings(
  raw: unknown
): SubmittedPracticeSettings {
  if (!isRecord(raw))
    throw new TypeError('Choose the division’s practice settings')
  const {
    fieldIds = [],
    blocks: supplied = [],
    blackouts = [],
    timedBlackouts = [],
    teamPreferences,
    fieldRanks
  } = raw
  if (
    !Array.isArray(fieldIds) ||
    !fieldIds.every(
      (id: unknown): id is string =>
        typeof id === 'string' && id.trim().length > 0
    )
  )
    throw new TypeError('Choose practice fields')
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
    ...asWindowPractice(raw),
    blocks,
    blackouts: asBlackouts(blackouts),
    timedBlackouts: asTimedBlackouts(timedBlackouts),
    ...(teamPreferences !== undefined && {
      teamPreferences: asTeamPreferences(teamPreferences)
    }),
    ...(fieldRanks !== undefined && { fieldRanks: asFieldRanks(fieldRanks) })
  }
}

/**
 * Sent settings with everything they left out: a window's value is that of
 * the stored window with the same first day, so an older app's save never
 * resets one this app set, else the one sent for the whole division, else the
 * default. Preferences and field priorities left out stay as stored.
 */
export function filledPracticeSettings(
  sent: SubmittedPracticeSettings,
  stored?: PracticeSettings
): PracticeSettings {
  const {
    practiceMinutes = WINDOW_PRACTICE.practiceMinutes,
    sameSlot = WINDOW_PRACTICE.sameSlot,
    shareTeams = WINDOW_PRACTICE.shareTeams,
    blocks,
    teamPreferences = stored?.teamPreferences ?? {},
    fieldRanks = stored?.fieldRanks,
    ...rest
  } = sent
  const kept = new Map(stored?.blocks.map(block => [block.from, block]))
  return {
    ...rest,
    blocks: blocks.map(block => {
      const before = kept.get(block.from)
      return {
        ...block,
        practiceMinutes:
          block.practiceMinutes ?? before?.practiceMinutes ?? practiceMinutes,
        sameSlot: block.sameSlot ?? before?.sameSlot ?? sameSlot,
        shareTeams: block.shareTeams ?? before?.shareTeams ?? shareTeams
      }
    }),
    teamPreferences,
    ...(fieldRanks !== undefined && { fieldRanks })
  }
}

/**
 * The values an app from before each window had its own reads and sends for
 * the whole division: its first window's.
 */
export function divisionWidePractice({
  blocks
}: Pick<PracticeSettings, 'blocks'>): WindowPractice {
  const { practiceMinutes, sameSlot, shareTeams } = blocks[0] ?? WINDOW_PRACTICE
  return { practiceMinutes, sameSlot, shareTeams }
}

/**
 * Whether a save changes a division-wide value that `filledPracticeSettings`
 * would not use: one other than was answered, for a window that keeps what it
 * has, or for no window at all.
 */
export function losesDivisionWide(
  sent: SubmittedPracticeSettings,
  stored: PracticeSettings
): boolean {
  const answered = divisionWidePractice(stored)
  const kept = new Set(stored.blocks.map(block => block.from))
  return (['practiceMinutes', 'sameSlot', 'shareTeams'] as const).some(
    key =>
      sent[key] !== undefined &&
      sent[key] !== answered[key] &&
      (sent.blocks.length === 0 ||
        sent.blocks.some(
          block => block[key] === undefined && kept.has(block.from)
        ))
  )
}

/** A division's whole practice settings, each window's values its own. */
export function asPracticeSettings(raw: unknown): PracticeSettings {
  return filledPracticeSettings(asSubmittedPracticeSettings(raw))
}
