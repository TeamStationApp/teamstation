/**
 * The values the creation web rig (`creationWeb.ts`) works out: selectors,
 * picker steps, ids from addresses and codes from mail. Nothing here touches
 * a page, a device or a stack.
 */

/** A CSS attribute value, quoted, with its backslashes and quotes escaped. */
export function cssString(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

/**
 * The CSS for the control with this whole accessible name and role, on the
 * top screen when `onTop` (a covered screen may still hold its own).
 */
export function controlCss(
  label: string,
  role: string,
  onTop: boolean
): string {
  const own = `[role=${cssString(role)}][aria-label=${cssString(label)}]`
  return onTop ? `[data-scene-role="top"] ${own}` : own
}

/** The CSS for a text field by its label. */
export function fieldCss(label: string): string {
  return `:is(input, textarea)[aria-label=${cssString(label)}]`
}

/** The last part of an address's path: the id a request's screen ends in. */
export function lastPathPart(url: string): string {
  const part = url
    .replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, '')
    .replace(/[?#].*$/, '')
    .split('/')
    .filter(piece => piece !== '')
    .at(-1)
  if (part == null) throw new Error(`${url} has no path to read an id from`)
  return part
}

/** The months to step from the shown `YYYY-MM-DD` to `date`'s: forward when positive. */
export function monthSteps(shown: string, date: string): number {
  const months = (value: string): number => {
    const found = /^(\d{4})-(\d{2})/.exec(value)
    if (found == null) throw new Error(`${value} is not a YYYY-MM-DD date`)
    return Number(found[1]) * 12 + Number(found[2])
  }
  return months(date) - months(shown)
}

/** What the time wheels are set to for `time` (24-hour `HH:MM`), and what the row then reads. */
export function wheelSteps(time: string): {
  hour: string
  minute: string
  period: string
  shown: string
} {
  const found = /^(\d{1,2}):(\d{2})$/.exec(time)
  if (found == null) throw new Error(`${time} is not an HH:MM time`)
  const hour = Number(found[1])
  const minute = Number(found[2])
  if (hour > 23 || minute > 59 || minute % 5 !== 0)
    throw new Error(`${time} is not a time the wheels hold`)
  const twelve = hour % 12 === 0 ? 12 : hour % 12
  const minutes = String(minute).padStart(2, '0')
  const period = hour < 12 ? 'AM' : 'PM'
  return {
    hour: `Hour ${String(twelve).padStart(2, '0')}`,
    minute: `Minute ${minutes}`,
    period: `Period ${period}`,
    shown: `${twelve}:${minutes} ${period}`
  }
}

/** One message the stack's mail capture holds. */
export interface CapturedMail {
  from?: string
  subject: string
  body?: string
  at?: string | number
}

/** The newest sign-in code among `messages`, from its subject. */
export function signInCode(messages: CapturedMail[]): string | undefined {
  for (const message of [...messages].reverse()) {
    const found = /^(\d{6}) is your TeamStation sign-in code$/.exec(
      message.subject
    )
    if (found != null) return found[1]
  }
  return undefined
}

/** Whether `text`, read off a page, holds `wanted` in any case. */
export function holdsText(text: string | null, wanted: string): boolean {
  return text?.toLowerCase().includes(wanted.toLowerCase()) === true
}

/**
 * A maestro-d `text` that finds an element whose name holds `text`: a regex
 * (so maestro-d matches it anywhere in the name) with its metacharacters in
 * one-character classes, which maestro-d's web driver finds where a
 * backslash escape would read as not visible.
 */
export function containing(text: string): string {
  const literal = text
    .replace(/[\]\\^]/g, '\\$&')
    .replace(/[.*+?${}()|[]/g, '[$&]')
  return `.*${literal}.*`
}
