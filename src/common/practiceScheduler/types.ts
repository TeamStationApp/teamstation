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
  /**
   * What holds each field. A published practice of a season the build places
   * carries that season and its team: it is one team in its slot, which other
   * teams of the season may join. Every other hold closes the field whole.
   */
  fieldBusy: Array<
    Interval & { fieldId: string; seasonId?: string; teamId?: string }
  >
  /**
   * Other leagues' bookings a practice may be placed over where no free or
   * shared slot is left, each with its field and a `ref` that holds only
   * within this build. They never hold a team or a coach. Absent from a
   * build before them.
   */
  softFieldBusy?: Array<Interval & { fieldId: string; ref: string }>
  /** Combined season-local game and practice dates for earlier device builds. */
  gameDays: Record<string, string[]>
  /** Per-zone calendars when the selected seasons use different local dates. */
  gameDaysByTimezone?: Record<string, Record<string, string[]>>
  /** Existing practices hold their team's start date in their original season or event zone. */
  practiceDayHolds?: Array<Interval & { teamId: string }>
  /**
   * What holds each team. A published practice of a season the build places
   * carries its field and season, so its head coach may hold that same slot
   * with another team of the season.
   */
  teamBusy: Array<
    Interval & {
      teamIds: string[]
      game?: boolean
      fieldId?: string
      seasonId?: string
    }
  >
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
