import { badRequest } from './errors'
import { asCalendarDate } from './groupCreation'

/** Full civil date shared by the league. PostgreSQL's civil calendar has no year zero. */
export function asLeagueAgeCutoff(value: unknown): string {
  const date = asCalendarDate(value)
  if (date.startsWith('0000'))
    throw new TypeError('Choose a year from 0001 to 9999')
  return date
}

export interface LeaguePlayerRegistration {
  birthDate: string | null
  version: number
}

/** The furthest any time zone is ahead of UTC (Kiribati's Line Islands). */
const LATEST_OFFSET_MS = 14 * 60 * 60 * 1000

/**
 * The latest calendar date it is anywhere at `now`: a birth date someone
 * enters as today, wherever they are, is never later than this.
 */
export function latestCalendarDate(now: Date = new Date()): string {
  return new Date(now.getTime() + LATEST_OFFSET_MS).toISOString().slice(0, 10)
}

/** The device's own calendar date at `now`, as YYYY-MM-DD. */
export function localCalendarDate(now: Date = new Date()): string {
  return [
    String(now.getFullYear()).padStart(4, '0'),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0')
  ].join('-')
}

/**
 * A supplied registration date is exact, civil and cannot be in the future.
 * The server cannot know the person's time zone, so "today" is the latest
 * date anywhere: a date that is today where they are is always accepted.
 */
export function asRegistrationBirthDate(
  value: unknown,
  now: Date = new Date()
): string | null {
  if (value === null) return null
  try {
    const date = asLeagueAgeCutoff(value)
    if (date <= latestCalendarDate(now)) return date
  } catch {
    // Invalid formats and future days receive the same actionable response.
  }
  throw badRequest('Enter a valid birth date on or before today (YYYY-MM-DD).')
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
  birthMonth: number | null,
  exactBirthDate?: string | null
): number | null {
  if (cutoff == null) return null
  if (exactBirthDate != null) {
    if (exactBirthDate > cutoff) return null
    const [year, month, day] = cutoff.split('-').map(Number)
    const [born, birthMonth, birthDay] = exactBirthDate.split('-').map(Number)
    const anniversary = Math.min(birthDay, monthLength(year, birthMonth))
    return (
      year -
      born -
      Number(month < birthMonth || (month === birthMonth && day < anniversary))
    )
  }
  if (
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
