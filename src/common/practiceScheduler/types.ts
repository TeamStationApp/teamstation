import type { Availability, Interval } from '../fieldAvailability'
import type { PracticeSettings } from '../practiceSettings'

export interface PracticeInput {
  divisions: Array<{
    id: string
    timezone: string
    settings: PracticeSettings
    /**
     * The division's priority on each field it practices on, in whole tenths.
     * A preparation from before them has none.
     */
    fieldRanks?: Record<string, number>
    teamIds: string[]
    /** Already scheduled practice dates for each team in this division's time zone. */
    practiceDates?: Record<string, string[]>
    /** Published scheduler placements in chronological order, using this division's local date and minute. */
    publishedSlots?: Array<{
      teamId: string
      fieldId: string
      date: string
      minute: number
    }>
    /** Practices in any division that already occupy a local day for these teams. */
    occupiedPracticeDates?: Record<string, string[]>
  }>
  fields: Array<{ id: string; name: string; availability: Availability }>
  /**
   * What holds each field. A published practice of a division the build places
   * carries that division and its team: it is one team in its slot, which other
   * teams of the division may join. Every other hold closes the field whole.
   */
  fieldBusy: Array<
    Interval & { fieldId: string; divisionId?: string; teamId?: string }
  >
  /**
   * Other leagues' bookings a practice may be placed over where no free or
   * shared slot is left, each with its field and a `ref` that holds only
   * within this build. They never hold a team or a coach. Absent from a
   * build before them.
   */
  softFieldBusy?: Array<Interval & { fieldId: string; ref: string }>
  /** Combined division-local game and practice dates for earlier device builds. */
  gameDays: Record<string, string[]>
  /** Per-zone calendars when the selected divisions use different local dates. */
  gameDaysByTimezone?: Record<string, Record<string, string[]>>
  /** Existing practices hold their team's start date in their original division or event zone. */
  practiceDayHolds?: Array<Interval & { teamId: string }>
  /**
   * What holds each team. A published practice of a division the build places
   * carries its field and division, so its head coach may hold that same slot
   * with another team of the division.
   */
  teamBusy: Array<
    Interval & {
      teamIds: string[]
      game?: boolean
      fieldId?: string
      divisionId?: string
    }
  >
  headCoaches: Record<string, string>
  notBefore: number
  /**
   * How long the device may place practices before it asks whether to go on.
   * On the device's input alone.
   */
  solverLimitMs?: number
  /**
   * What is left of a limit that several runs share, which this run starts
   * with; left out, the whole of `solverLimitMs`, which a continue gives
   * again. At 0 the run places nothing and says so of every practice wanted.
   */
  solverLeftMs?: number
}

export interface PlannedPractice {
  key: string
  divisionId: string
  teamId: string
  fieldId: string
  startAt: string
  endAt: string
}

export interface PracticeShortfall {
  divisionId: string
  teamId: string
  weekOf: string
  part: 'weekdays' | 'weekend'
  wanted: number
  placed: number
  cause: 'blackout' | 'noFieldTime' | 'teamBusy'
  /**
   * The build stopped at its time limit before it could place these. The cause
   * is then `noFieldTime`, which an app from before this reads.
   */
  timeLimit?: true
}

export interface PracticeResult {
  practices: PlannedPractice[]
  shortfalls: PracticeShortfall[]
}
