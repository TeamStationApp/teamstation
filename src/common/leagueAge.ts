import { asCalendarDate } from './groupCreation'

/** Full civil date shared by the league. PostgreSQL's civil calendar has no year zero. */
export function asLeagueAgeCutoff(value: unknown): string {
  const date = asCalendarDate(value)
  if (date.startsWith('0000'))
    throw new TypeError('Choose a year from 0001 to 9999')
  return date
}

function monthLength(year: number, month: number): number {
  const last = new Date(0)
  last.setUTCFullYear(year, month, 0)
  return last.getUTCDate()
}

/** Completed years on the saved cutoff, only when every possible birthday agrees. */
export function leagueAgeOn(
  cutoff: string | null,
  birthYear: number | null,
  birthMonth: number | null
): number | null {
  if (
    cutoff == null ||
    birthYear == null ||
    !Number.isInteger(birthYear) ||
    birthYear < 1 ||
    birthMonth == null ||
    !Number.isInteger(birthMonth) ||
    birthMonth < 1 ||
    birthMonth > 12
  )
    return null
  const [year, month, day] = cutoff.split('-').map(Number)
  if (
    month === birthMonth &&
    day < Math.min(monthLength(birthYear, month), monthLength(year, month))
  )
    return null
  const age = year - birthYear - (month < birthMonth ? 1 : 0)
  return age >= 0 ? age : null
}
