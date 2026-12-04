import type { Interval } from './fieldAvailability'
import { asCalendarDate, isRecord } from './groupCreation'
import { wallMinutes } from './weeklyHours'
import { zoneOffsets } from './zoneOffsets'

/** A partial closure of one local calendar day. The end is exclusive. */
export interface TimedBlackout {
  date: string
  start: string
  end: string
}

export const BLACKOUT_STEP_MINUTES = 30
export const MAX_BLACKOUT_DAYS = 366

function asTime(raw: unknown, allowEnd: boolean): string {
  if (allowEnd && raw === '24:00') return raw
  if (
    typeof raw !== 'string' ||
    !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(raw) ||
    wallMinutes(raw) % BLACKOUT_STEP_MINUTES !== 0
  )
    throw new TypeError('Choose a blackout time in 30-minute steps')
  return raw
}

/** Combine lists without reapplying an individual owner's entry limit. */
export function unionTimedBlackouts(
  ...lists: TimedBlackout[][]
): TimedBlackout[] {
  const spans = new Map<string, TimedBlackout>()
  for (const list of lists)
    for (const span of list)
      spans.set(`${span.date}/${span.start}/${span.end}`, span)
  return [...spans.keys()].sort().map(key => spans.get(key)!)
}

export function asTimedBlackouts(raw: unknown): TimedBlackout[] {
  if (!Array.isArray(raw) || raw.length > MAX_BLACKOUT_DAYS)
    throw new TypeError(`Choose at most ${MAX_BLACKOUT_DAYS} timed blackouts`)
  return unionTimedBlackouts(
    raw.map((entry: unknown) => {
      if (!isRecord(entry)) throw new TypeError('Choose a timed blackout')
      const date = asCalendarDate(entry.date)
      const start = asTime(entry.start, false)
      const end = asTime(entry.end, true)
      if (start >= end) throw new TypeError('End the blackout after it starts')
      return { date, start, end }
    })
  )
}

export function timedBlackoutIntervals(
  list: TimedBlackout[],
  timezone: string,
  date: string
): Interval[] {
  const spans = list.filter(span => span.date === date)
  if (spans.length === 0) return []
  const midnight = Date.parse(date + 'T00:00:00Z')
  const day = 86400000
  // Intersect the requested wall times with each constant-offset period.
  // Overlapping local times on a fall-back day have two real occurrences.
  const offsets = zoneOffsets(timezone, midnight - day, midnight + 2 * day)
  return spans.flatMap(span => {
    const intervals: Interval[] = []
    for (const [index, offset] of offsets.entries()) {
      const origin = midnight - offset.offsetMinutes * 60000
      const start = Math.max(
        offset.fromUtc,
        origin + wallMinutes(span.start) * 60000
      )
      const end = Math.min(
        offsets[index + 1]?.fromUtc ?? midnight + 2 * day,
        origin + wallMinutes(span.end) * 60000
      )
      if (start >= end) continue
      const last = intervals.at(-1)
      if (last?.end === start) last.end = end
      else intervals.push({ start, end })
    }
    return intervals
  })
}

/** Subtract half-open intervals, including overlapping or touching closures. */
export function subtractIntervals(
  open: Interval[],
  closed: Interval[]
): Interval[] {
  const ordered = [...closed].sort((a, b) => a.start - b.start)
  const result: Interval[] = []
  for (const window of open) {
    let start = window.start
    for (const span of ordered) {
      if (span.start >= window.end) break
      if (span.end <= start) continue
      if (span.start > start) result.push({ start, end: span.start })
      start = span.end
    }
    if (start < window.end) result.push({ start, end: window.end })
  }
  return result
}
