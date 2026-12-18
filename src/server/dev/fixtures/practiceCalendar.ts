import { addDays, daysBetween } from '../../../common/calendarDates'

/** Start on a Monday, with the spring clock change on the second Sunday.
 * Leave a week before the first practice for setup and publication. */
export function practiceStartsOn(now: Date): string {
  const today = now.toISOString().slice(0, 10)
  let year = now.getUTCFullYear()
  for (;;) {
    const march = new Date(Date.UTC(year, 2, 1))
    const firstSunday = (7 - march.getUTCDay()) % 7
    const monday = addDays(march.toISOString().slice(0, 10), firstSunday - 6)
    if (daysBetween(today, monday) >= 7) return monday
    year++
  }
}

/** Translate the reference division's calendar dates and ISO timestamps together,
 * keeping weekdays and wall-clock times on the same side of the DST change. */
export function practiceCalendar(startsOn: string): (date: string) => string {
  const offset = daysBetween('2027-03-01', startsOn)
  return date => addDays(date.slice(0, 10), offset) + date.slice(10)
}
