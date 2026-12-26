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

/** A stored time range, or why typed text is not one. */
export type TypedTimeRange =
  { start: string; end: string } | 'notTime' | 'order' | 'unclear'

/** A typed side's hour, and its `am` or `pm` when it says one. */
const SIDE = /^(\d{1,2}?)(?::?\d{2})?(am|pm|a|p)?$/

/**
 * A typed range of times ("4:30-7", "4 pm to 7 pm", or a line each) on
 * 30-minute steps. An `am` or `pm` on one side alone is the other's too. With
 * none on either, an hour from 1 to 9 is an afternoon's: practices are; 10 and
 * 11 are morning and 12 is noon. A start whose mark was so given, and which
 * would then not come before the end, is a morning's: "9-11", "10-1 pm". But
 * "7-10" is as likely an evening's: a start before 9 with an end of 10 or 11,
 * neither marked, is 'unclear'.
 */
export function parseTimeRange(text: string): TypedTimeRange {
  const sides = text
    .toLowerCase()
    .split(/\n|-|–|—|to/)
    .map(side => side.replace(/[\s.]/g, ''))
    .filter(side => side !== '')
  if (sides.length !== 2) return 'notTime'
  const read = sides.map(side => SIDE.exec(side))
  const marks = read.map(match => match?.[2])
  /** The mark a side with none of its own is given. */
  const given = (index: 0 | 1): string => {
    const hour = Number(read[index]?.[1])
    if (marks[index] != null || !(hour >= 1 && hour <= 12)) return ''
    return marks[1 - index] ?? (hour <= 9 ? 'pm' : '')
  }
  const until = `${sides[1]}${given(1)}`
  let from = `${sides[0]}${given(0)}`
  if (given(0).startsWith('p') && Number(read[0]?.[1]) !== 12) {
    // To the 5 minutes: two times that only round to one are no morning.
    const first = parseClock(from, { role: 'start', minuteStep: 5 })
    const last = parseClock(until, { role: 'end', minuteStep: 5 })
    if (first != null && last != null && last <= first) {
      const lastHour = Number(read[1]?.[1])
      const unmarked = marks[0] == null && marks[1] == null
      if (unmarked && Number(read[0]?.[1]) < 9 && [10, 11].includes(lastHour))
        return 'unclear'
      from = `${sides[0]}am`
    }
  }
  const start = parseClock(from, { role: 'start', minuteStep: 30 })
  const end = parseClock(until, { role: 'end', minuteStep: 30 })
  if (start == null || end == null) return 'notTime'
  return end > start ? { start, end } : 'order'
}

/** "16:30" to "19:00" as "4:30 PM - 7:00 PM", which `parseTimeRange` reads. */
export function timeRangeText(start: string, end: string): string {
  return `${clockLabel(start)} - ${clockLabel(end)}`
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
