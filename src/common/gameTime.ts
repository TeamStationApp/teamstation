import { asCalendarDate } from './groupCreation'

// A formatter costs far more to make than to use, and the scheduler asks
// for the same few zones on every day of a division.
const wallFormatters = new Map<string, Intl.DateTimeFormat>()

function wallFormatter(timezone: string): Intl.DateTimeFormat {
  let formatter = wallFormatters.get(timezone)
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
    wallFormatters.set(timezone, formatter)
  }
  return formatter
}

const dayFormatters = new Map<string, Intl.DateTimeFormat>()

function dayFormatter(timezone: string): Intl.DateTimeFormat {
  let formatter = dayFormatters.get(timezone)
  if (formatter == null) {
    formatter = new Intl.DateTimeFormat('en', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    })
    dayFormatters.set(timezone, formatter)
  }
  return formatter
}

/**
 * Each wall time's instant, or the message of the error it threw, once
 * worked out: a publication checks every game against each field's hours on
 * its day, so the same few times come up again and again. Cleared when it
 * grows large.
 */
const instants = new Map<string, { instant: string } | { refused: string }>()
const INSTANTS_KEPT = 100_000

/** Interpret a calendar date and wall time in an explicit IANA zone, never server-local time. */
export function gameTime(date: string, time: string, timezone: string): string {
  const key = `${date} ${time} ${timezone}`
  let known = instants.get(key)
  if (known == null) {
    try {
      known = { instant: wallInstant(date, time, timezone) }
    } catch (error) {
      if (!(error instanceof TypeError)) throw error
      known = { refused: error.message }
    }
    if (instants.size >= INSTANTS_KEPT) instants.clear()
    instants.set(key, known)
  }
  // A fresh error for each caller: none shares another's stack or changes.
  if ('refused' in known) throw new TypeError(known.refused)
  return known.instant
}

function wallInstant(date: string, time: string, timezone: string): string {
  asCalendarDate(date)
  if (
    !/^\d{2}:\d{2}$/.test(time) ||
    Number(time.slice(0, 2)) > 23 ||
    Number(time.slice(3)) > 59
  )
    throw new TypeError('Choose a valid time')
  const [year, month, day] = date.split('-').map(Number)
  const [hour, minute] = time.split(':').map(Number)
  const wanted = Date.UTC(year, month - 1, day, hour, minute)
  const formatter = wallFormatter(timezone)
  const parts = (instant: number): number => {
    const values = Object.fromEntries(
      formatter
        .formatToParts(new Date(instant))
        .map(part => [part.type, part.value])
    )
    return Date.UTC(
      Number(values.year),
      Number(values.month) - 1,
      Number(values.day),
      Number(values.hour),
      Number(values.minute)
    )
  }
  let instant = wanted
  for (let pass = 0; pass < 3; pass++) instant += wanted - parts(instant)
  if (parts(instant) !== wanted)
    throw new TypeError(
      'That time does not exist in this time zone. Choose another time.'
    )
  return new Date(instant).toISOString()
}
export function gameCalendarDay(startAt: string, timezone: string): string {
  const parts = Object.fromEntries(
    dayFormatter(timezone)
      .formatToParts(new Date(startAt))
      .map(part => [part.type, part.value])
  )
  return `${parts.year}-${parts.month}-${parts.day}`
}
