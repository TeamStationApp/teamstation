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
  }>
  fields: Array<{ id: string; name: string; availability: Availability }>
  fieldBusy: Array<Interval & { fieldId: string }>
  gameDays: Record<string, string[]>
  /** Per-zone calendars when the selected seasons use different local dates. */
  gameDaysByTimezone?: Record<string, Record<string, string[]>>
  teamBusy: Array<Interval & { teamIds: string[] }>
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
