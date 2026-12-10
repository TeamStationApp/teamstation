import { addDays } from './calendarDates'
import type { Interval } from './fieldAvailability'
import { gameCalendarDay } from './gameTime'
import { wallInstant, wallMinutes } from './weeklyHours'

/** From `fromUtc` on, the zone is `offsetMinutes` east of UTC. */
export interface ZoneOffset {
  fromUtc: number
  offsetMinutes: number
}

const MINUTE = 60_000

const formatters = new Map<string, Intl.DateTimeFormat>()

/** Minutes east of UTC in a zone at an instant, read as gameTime reads it. */
export function offsetAt(instant: number, timezone: string): number {
  let formatter = formatters.get(timezone)
  if (formatter == null) {
    formatter = new Intl.DateTimeFormat('en', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23'
    })
    formatters.set(timezone, formatter)
  }
  const at = Math.floor(instant / MINUTE) * MINUTE
  const parts = Object.fromEntries(
    formatter.formatToParts(new Date(at)).map(part => [part.type, part.value])
  )
  const wall = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute)
  )
  return Math.round((wall - at) / MINUTE)
}

/**
 * A zone's offsets from `from` to `to`: the offset at the window's start,
 * then each change, found by reading the offset at every local midnight and
 * bisecting, between two midnights that differ, to the minute it changes.
 */
export function zoneOffsets(
  timezone: string,
  from: number,
  to: number
): ZoneOffset[] {
  const out: ZoneOffset[] = [
    { fromUtc: from, offsetMinutes: offsetAt(from, timezone) }
  ]
  const last = gameCalendarDay(new Date(to).toISOString(), timezone)
  let previous = from
  let offset = out[0].offsetMinutes
  for (
    let date = gameCalendarDay(new Date(from).toISOString(), timezone);
    date <= last;
    date = addDays(date, 1)
  ) {
    const midnight = wallInstant(addDays(date, 1), '00:00', timezone)
    const next = offsetAt(midnight, timezone)
    if (next !== offset) {
      // Bisect on whole minutes, the grain `offsetAt` reads: `previous` may
      // be `from`, which need not fall on one, and a step under a minute
      // would never move `low`.
      let low = Math.floor(previous / MINUTE) * MINUTE
      let high = Math.floor(midnight / MINUTE) * MINUTE
      while (high - low > MINUTE) {
        const middle = low + Math.floor((high - low) / 2 / MINUTE) * MINUTE
        if (offsetAt(middle, timezone) === offset) low = middle
        else high = middle
      }
      out.push({ fromUtc: high, offsetMinutes: next })
      offset = next
    }
    previous = midnight
  }
  return out
}

/** The real occurrences of a half-open range of local wall times on one date. */
export function wallTimeIntervals(
  date: string,
  startTime: string,
  endTime: string,
  timezone: string
): Interval[] {
  const midnight = Date.parse(date + 'T00:00:00Z')
  const day = 86400000
  const from = midnight - day
  const until = midnight + 2 * day
  const first = offsetAt(from, timezone)
  const offsets =
    first === offsetAt(until, timezone)
      ? [{ fromUtc: from, offsetMinutes: first }]
      : zoneOffsets(timezone, from, until)
  const intervals: Interval[] = []
  for (const [index, offset] of offsets.entries()) {
    const origin = midnight - offset.offsetMinutes * MINUTE
    const start = Math.max(
      offset.fromUtc,
      origin + wallMinutes(startTime) * MINUTE
    )
    const end = Math.min(
      offsets[index + 1]?.fromUtc ?? until,
      origin + wallMinutes(endTime) * MINUTE
    )
    if (start >= end) continue
    const last = intervals.at(-1)
    if (last?.end === start) last.end = end
    else intervals.push({ start, end })
  }
  return intervals
}
