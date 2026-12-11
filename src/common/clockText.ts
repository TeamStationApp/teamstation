/**
 * Times of day as people type and read them: `parseClock` turns what is typed
 * into a stored "HH:MM", and `clockLabel` writes a stored time back out.
 */

/** Whether a typed time starts a day's hours or ends them. */
export type ClockRole = 'start' | 'end'

const MINUTES_PER_DAY = 24 * 60

/**
 * A typed time as a stored "HH:MM", or null when it is not a time.
 *
 * Case, spaces and dots are ignored, so `4 P.M.` reads as `4pm`. The number
 * is hours, or hours and minutes with or without a colon (`430` is 4:30,
 * `1630` is 16:30). With no `am`/`pm` (`a`/`p`) after it, hours 0–11 are
 * morning and 12–23 a 24-hour clock; with one, hours are 1–12. Midnight is
 * "00:00" as a start and "24:00" as an end, and `24` is midnight for an end
 * only. A minute between steps rounds to the nearest `minuteStep`; a start
 * that would round up to midnight keeps the day's last step instead.
 */
export function parseClock(
  text: string,
  { role, minuteStep }: { role: ClockRole; minuteStep: 5 | 30 }
): string | null {
  const typed = text.toLowerCase().replace(/[\s.]/g, '')
  const match =
    /^(\d{1,2})(?::(\d{2}))?(am|pm|a|p)?$/.exec(typed) ??
    /^(\d{1,2})(\d{2})(am|pm|a|p)?$/.exec(typed)
  if (match == null) return null
  let hour = Number(match[1])
  const minute = match[2] == null ? 0 : Number(match[2])
  const suffix = match[3]
  if (minute > 59) return null
  if (suffix != null) {
    if (hour < 1 || hour > 12) return null
    hour = (hour % 12) + (suffix.startsWith('p') ? 12 : 0)
  } else if (hour === 24) {
    if (role === 'start' || minute !== 0) return null
    return '24:00'
  } else if (hour > 23) return null
  let minutes = Math.round((hour * 60 + minute) / minuteStep) * minuteStep
  if (role === 'end') {
    if (minutes === 0 || minutes === MINUTES_PER_DAY) return '24:00'
  } else if (minutes === MINUTES_PER_DAY) minutes -= minuteStep
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
}

/** "17:00" as "5:00 PM"; "00:00" and "24:00" are both "12:00 AM". */
export function clockLabel(time: string): string {
  const [hour, minute] = time.split(':').map(Number)
  const h = hour % 24
  return `${h % 12 === 0 ? 12 : h % 12}:${String(minute).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`
}

/**
 * A time where room is short: "09:00" as "9a", "17:30" as "5:30p", noon as
 * "12p"; "00:00" and "24:00" are both "12a".
 */
export function compactClockLabel(time: string): string {
  const [hour, minute] = time.split(':').map(Number)
  const h = hour % 24
  const minutes = minute === 0 ? '' : `:${String(minute).padStart(2, '0')}`
  return `${h % 12 === 0 ? 12 : h % 12}${minutes}${h < 12 ? 'a' : 'p'}`
}
