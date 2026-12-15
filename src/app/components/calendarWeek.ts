/** A month calendar's weekday header: every calendar's weeks start on Monday. */
export const WEEKDAY_LETTERS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su']

/**
 * The empty cells before a month's first day, so it falls under its weekday.
 * `weekday` is the first day's as `Date` counts it, Sunday being 0.
 */
export function blanksBefore(weekday: number): number {
  return (weekday + 6) % 7
}
