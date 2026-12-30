import { gameCalendarDay } from './gameTime'

export const DEFAULT_EVENT_DURATION_MS = 3 * 60 * 60 * 1000

export function viewerTimezone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC'
}

/** What of an instant is written, each in one way. */
const PARTS = {
  zone: { timeZoneName: 'short' },
  wall: { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' },
  clock: { hour: 'numeric', minute: '2-digit' },
  weekday: { weekday: 'short' },
  day: { weekday: 'long', month: 'long', day: 'numeric' },
  dayClock: {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  }
} satisfies Record<string, Intl.DateTimeFormatOptions>

// A formatter costs far more to make than to use, and a schedule writes the
// times of hundreds of games in the same few zones.
const formatters = new Map<string, Intl.DateTimeFormat>()

function formatterOf(
  part: keyof typeof PARTS,
  timezone: string
): Intl.DateTimeFormat {
  const key = `${part} ${timezone}`
  let formatter = formatters.get(key)
  if (formatter == null) {
    formatter = new Intl.DateTimeFormat(part === 'zone' ? 'en-US' : 'en', {
      timeZone: timezone,
      ...PARTS[part]
    })
    formatters.set(key, formatter)
  }
  return formatter
}

/** An instant's time of day in a zone, "5:30 PM". */
export function eventClock(instant: string, timezone: string): string {
  return formatterOf('clock', timezone).format(new Date(instant))
}

/** An instant's day of the week in a zone, "Fri". */
export function eventWeekday(instant: string, timezone: string): string {
  return formatterOf('weekday', timezone).format(new Date(instant))
}

/** A zone's short name at an instant, such as "EDT". */
export function zoneName(instant: string, timezone: string): string {
  return (
    formatterOf('zone', timezone)
      .formatToParts(new Date(instant))
      .find(part => part.type === 'timeZoneName')?.value ?? timezone
  )
}

/**
 * A zone's short name when it is not the viewer's own zone, so a time read
 * in another zone says so; '' otherwise.
 */
export function foreignZoneName(
  instant: string,
  timezone: string,
  viewer = viewerTimezone()
): string {
  return timezone === viewer ? '' : zoneName(instant, timezone)
}

export function effectiveEventEnd(
  startAt: string,
  endAt?: string | null
): string {
  return (
    endAt ??
    new Date(Date.parse(startAt) + DEFAULT_EVENT_DURATION_MS).toISOString()
  )
}

export function eventWallTime(instant: string, timezone: string): string {
  return formatterOf('wall', timezone).format(new Date(instant))
}

export function eventLocalFields(
  instant: string,
  timezone: string
): { date: string; time: string } {
  return {
    date: gameCalendarDay(instant, timezone),
    time: eventWallTime(instant, timezone)
  }
}

/** Rounding is for a deliberate picker selection, never a loaded timestamp. */
export function nearestFiveMinutes(time: string): string {
  const [hour, minute] = time.split(':').map(Number)
  const total = (Math.round((hour * 60 + minute) / 5) * 5) % (24 * 60)
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`
}

export function eventLocalRange(
  startAt: string,
  endAt?: string | null,
  timezone = viewerTimezone()
): string {
  const start = new Date(startAt)
  const end = new Date(effectiveEventEnd(startAt, endAt))
  const day = formatterOf('day', timezone)
  const time = formatterOf('clock', timezone)
  const sameDay =
    gameCalendarDay(startAt, timezone) ===
    gameCalendarDay(end.toISOString(), timezone)
  return `${day.format(start)}, ${time.format(start)} – ${sameDay ? '' : `${day.format(end)}, `}${time.format(end)}`
}

export function eventArrivalTime(
  startAt: string,
  delta?: number | null,
  timezone = viewerTimezone()
): string | null {
  if (delta == null) return null
  const instant = new Date(Date.parse(startAt) - delta * 60000)
  const sameDay =
    gameCalendarDay(startAt, timezone) ===
    gameCalendarDay(instant.toISOString(), timezone)
  return formatterOf(sameDay ? 'clock' : 'dayClock', timezone).format(instant)
}

export function eventHeroTime(
  startAt: string,
  endAt?: string | null,
  delta?: number | null,
  timezone = viewerTimezone()
): string {
  const arrival = eventArrivalTime(startAt, delta, timezone)
  return `${eventLocalRange(startAt, endAt, timezone)}${arrival == null ? '' : ` · Arrival ${arrival}`}`
}

/** Two logical lines, preserving overnight end dates and viewer-local arrival. */
export function eventHeroLines(
  startAt: string,
  endAt?: string | null,
  delta?: number | null,
  timezone = viewerTimezone()
): [string, string] {
  const date = formatterOf('day', timezone).format(new Date(startAt))
  const time = eventHeroTime(startAt, endAt, delta, timezone).slice(
    date.length + 2
  )
  return [date, time]
}
