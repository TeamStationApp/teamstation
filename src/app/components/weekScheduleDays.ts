/** A day's column in the week of schedule blocks. */
export interface WeekColumnDay {
  /** The stored weekday: 0 is Sunday. */
  weekday: number
  /** Lower-case short name, as test ids carry it: `week-day-mon`. */
  key: 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun'
  /** The day button's label. */
  short: string
  /** The day as accessible names read it: `Hours: Monday starts`. */
  name: string
}

/** The week's columns, Monday on the left and Sunday on the right. */
export const WEEK_COLUMNS: readonly WeekColumnDay[] = [
  { weekday: 1, key: 'mon', short: 'Mon', name: 'Monday' },
  { weekday: 2, key: 'tue', short: 'Tue', name: 'Tuesday' },
  { weekday: 3, key: 'wed', short: 'Wed', name: 'Wednesday' },
  { weekday: 4, key: 'thu', short: 'Thu', name: 'Thursday' },
  { weekday: 5, key: 'fri', short: 'Fri', name: 'Friday' },
  { weekday: 6, key: 'sat', short: 'Sat', name: 'Saturday' },
  { weekday: 0, key: 'sun', short: 'Sun', name: 'Sunday' }
]

/** A column's width, as the frame lays it out. */
export interface WeekColumnSize {
  /** The column's width in rem, 4.5 to 8. */
  widthRem: number
  /** Under 6 rem: the time fields show the compact form (`9a`) until focused. */
  compact: boolean
}
