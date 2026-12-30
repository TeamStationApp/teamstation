import { eventWallTime } from './eventTime'
import { gameCalendarDay } from './gameTime'

/** "17:00" as `5` and `PM`, "17:30" as `5:30` and `PM`. */
function clockParts(wall: string): { clock: string; half: 'AM' | 'PM' } {
  const [hour, minute] = wall.split(':')
  const h = Number(hour)
  return {
    clock: `${h % 12 === 0 ? 12 : h % 12}${minute === '00' ? '' : `:${minute}`}`,
    half: h < 12 ? 'AM' : 'PM'
  }
}

/**
 * An event's start and end in a zone, where room is short: "9 - 11 AM",
 * "12:30 - 1:30 PM", "11 AM - 12:30 PM". The start leaves out its AM or PM
 * only when the end is in the same half of the same day there. With no end,
 * the start alone.
 */
export function timeRange(
  startAt: string,
  endAt: string | null,
  timezone: string
): string {
  const start = clockParts(eventWallTime(startAt, timezone))
  const from = `${start.clock} ${start.half}`
  if (endAt == null) return from
  const end = clockParts(eventWallTime(endAt, timezone))
  const shared =
    start.half === end.half &&
    gameCalendarDay(startAt, timezone) === gameCalendarDay(endAt, timezone)
  return `${shared ? start.clock : from} - ${end.clock} ${end.half}`
}
