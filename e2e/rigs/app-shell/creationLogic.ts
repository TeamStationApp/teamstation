/**
 * What the creation and sign-up scenarios (`app-shell/creation/*`,
 * `app-shell/onboarding/sign-up`, `app-shell/crash-reporting/*`) work out
 * from values: sign-in codes from subjects, the navigation's geometry, the
 * calendar's colours, a public group's locality and maestro-d regexes.
 * Nothing here touches a page, a device or a stack.
 */

/** The city the stack's Places stand-in suggests for any search (`e2e/fixtures/placesAnswers.json`). */
export const STAND_IN_CITY = 'Springfield'

/** The six-digit code of a sign-in mail, from its subject, or undefined. */
export function signInCodeOf(subject: string): string | undefined {
  return /^(\d{6}) is your TeamStation sign-in code$/.exec(subject)?.[1]
}

/** `text` with its regex metacharacters escaped. */
export function escaped(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** `text` as a maestro-d regex that matches it whole, metacharacters and all. */
export function exactly(text: string): string {
  return `^${escaped(text)}$`
}

/** `text` as a maestro-d regex that matches a name starting with it. */
export function startingWith(text: string): string {
  return `^${escaped(text)}.*`
}

/** `text` as a maestro-d regex that matches a name holding it anywhere. */
export function containing(text: string): string {
  return `.*${escaped(text)}.*`
}

/** A box on the page, as `getBoundingClientRect` gives it. */
export interface Rect {
  left: number
  right: number
  top: number
  bottom: number
}

/** The navigation's four controls in order: Home, Videos, Schedule and the account. */
export const NAVIGATION = [
  '[role="tab"][aria-label="Home"]',
  '[role="tab"][aria-label="Videos"]',
  '[role="tab"][aria-label="Schedule"]',
  '[aria-label^="Account,"]'
]

/** What is wrong with a control's box in a window of `width` by `height`. */
export function outOfView(
  name: string,
  rect: Rect | null,
  width: number,
  height: number
): string | undefined {
  if (rect == null) return `${name} is missing`
  if (
    rect.right - rect.left <= 0 ||
    rect.bottom - rect.top <= 0 ||
    rect.left < 0 ||
    rect.right > width ||
    rect.top < -1 ||
    rect.bottom > height
  )
    return `${name} is outside the window: ${JSON.stringify(rect)}`
  return undefined
}

/** The widest the desktop sidebar's controls reach from the left. */
export const SIDEBAR_RIGHT = 256

/**
 * Wide, the navigation is the sidebar: its tabs down the left in order and
 * the account at its foot below them, all within its width.
 */
export function sidebarProblems(rects: Rect[]): string[] {
  const problems: string[] = []
  for (let index = 1; index < rects.length; index++) {
    if (rects[index - 1].bottom > rects[index].top)
      problems.push(`control ${index} is not below control ${index - 1}`)
    if (rects[index].right > SIDEBAR_RIGHT)
      problems.push(`control ${index} reaches past the sidebar`)
  }
  return problems
}

/** Narrow, the account sits in the header and the three tabs at the foot. */
export function narrowProblems(rects: Rect[]): string[] {
  const problems: string[] = []
  const [home, videos, schedule, account] = rects
  if (account == null || account.top >= 60)
    problems.push('the account is not in the header')
  for (const [name, tab] of [
    ['Home', home],
    ['Videos', videos],
    ['Schedule', schedule]
  ] as const)
    if (tab == null || tab.top <= 700)
      problems.push(`${name} is not at the foot`)
  return problems
}

/** The colours and corners of a chosen range of days in the creation calendar. */
export interface RangeStyle {
  /** The first day's background. */
  blue: string
  /** The first day's leading corner. */
  left: string
  /** The last day of a week row's trailing corner. */
  cutoff: string
  /** The first day of the next week row's leading corner. */
  continuation: string
  /** A day inside the range's number. */
  white: string
}

/** The range is blue, rounded at its start only, wraps square, with white dates. */
export function rangeProblems(style: RangeStyle): string[] {
  const problems: string[] = []
  if (style.blue !== 'rgb(23, 105, 210)')
    problems.push(`the range is ${style.blue}, not blue`)
  if (style.left === '0px') problems.push('the range starts square')
  if (style.cutoff !== '0px')
    problems.push('the range is rounded where the week wraps')
  if (style.continuation !== '0px')
    problems.push('the range is rounded where it continues')
  if (style.white !== 'rgb(255, 255, 255)')
    problems.push(`the dates in the range are ${style.white}, not white`)
  return problems
}

/** What a public group listing must say of a group the scenario created. */
export interface PublicExpectation {
  name: string
  city: string
  hasImage: boolean
}

/**
 * What is wrong with a public listing (`GET /<kind>s?view=public&query=`)
 * for the group named `expected.name`: missing, in another city, with or
 * without a picture against `hasImage`, or carrying coordinates anywhere.
 */
export function publicLocalityProblems(
  raw: unknown,
  expected: PublicExpectation
): string[] {
  if (!Array.isArray(raw)) return ['the public listing is not a list']
  const group = raw.find(
    (row: unknown): row is Record<string, unknown> =>
      typeof row === 'object' &&
      row !== null &&
      (row as Record<string, unknown>).name === expected.name
  )
  const problems: string[] = []
  if (group == null) return [`${expected.name} is not listed publicly`]
  const locality = group.locality as Record<string, unknown> | null | undefined
  if (locality?.city !== expected.city)
    problems.push(
      `${expected.name} is in ${String(locality?.city)}, not ${expected.city}`
    )
  const image = group.imageUrl != null && group.imageUrl !== ''
  if (image !== expected.hasImage)
    problems.push(
      expected.hasImage
        ? `${expected.name} has no picture`
        : `${expected.name} has a picture`
    )
  if (/"(?:latitude|longitude)"/.test(JSON.stringify(raw)))
    problems.push('the public listing carries coordinates')
  return problems
}

/** The words of an operating system's location prompt, on either platform. */
export const LOCATION_PROMPT =
  '.*(Allow While Using App|Allow Once|While using the app|Only this time|access this device.s location|use your location).*'

/** A device location, as maestro-d's `setLocation` takes it. */
export interface DeviceLocation {
  latitude: string
  longitude: string
}

/** Lower Manhattan: far from the stand-in's city, so a city taken from the device would show. */
export const FAR_FROM_STAND_IN: DeviceLocation = {
  latitude: '40.7075',
  longitude: '-74.0113'
}

/** The crash reports a scenario expects the stack's capture to have received. */
export interface CrashReport {
  /** The event's kind: a JavaScript error, or a native crash. */
  kind: 'javascript' | 'native'
  message: string
  at: number
}

/** The reports of `kind` captured at or after `since`. */
export function reportsSince(
  reports: CrashReport[],
  kind: CrashReport['kind'],
  since: number
): CrashReport[] {
  return reports.filter(report => report.kind === kind && report.at >= since)
}
