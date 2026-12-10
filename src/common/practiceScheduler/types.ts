import type { Availability, Interval } from '../fieldAvailability'
import type { PracticeSettings } from '../practiceSettings'

export interface PracticeInput {
  seasons: Array<{
    id: string
    timezone: string
    settings: PracticeSettings
    teamIds: string[]
    /** Already scheduled practice dates for each team in this season's time zone. */
    practiceDates?: Record<string, string[]>
    /** Published scheduler placements in chronological order, using this season's local date and minute. */
    publishedSlots?: Array<{
      teamId: string
      fieldId: string
      date: string
      minute: number
    }>
    /** Practices in any season that already occupy a local day for these teams. */
    occupiedPracticeDates?: Record<string, string[]>
  }>
  fields: Array<{ id: string; name: string; availability: Availability }>
  fieldBusy: Array<Interval & { fieldId: string }>
  /** Combined season-local game and practice dates for earlier device builds. */
  gameDays: Record<string, string[]>
  /** Per-zone calendars when the selected seasons use different local dates. */
  gameDaysByTimezone?: Record<string, Record<string, string[]>>
  /** Existing practices hold their team's start date in their original season or event zone. */
  practiceDayHolds?: Array<Interval & { teamId: string }>
  teamBusy: Array<Interval & { teamIds: string[]; game?: boolean }>
  headCoaches: Record<string, string>
  notBefore: number
}

export interface PlannedPractice {
  key: string
  seasonId: string
  teamId: string
  fieldId: string
  startAt: string
  endAt: string
}

export interface PracticeShortfall {
  seasonId: string
  teamId: string
  weekOf: string
  part: 'weekdays' | 'weekend'
  wanted: number
  placed: number
  cause: 'blackout' | 'noFieldTime' | 'teamBusy'
}

export interface PracticeResult {
  practices: PlannedPractice[]
  shortfalls: PracticeShortfall[]
}
