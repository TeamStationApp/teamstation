import { deflateSync } from 'node:zlib'

import { clockLabel } from '../../../src/common/clockText'
import { eventually } from '../../core/readback'
import { BlockedError } from '../../core/result'
import type { HarnessContext, WebSession } from '../../core/spec'
import type { HTTPRequest, Page } from '../../core/web'
import { expression, type Web } from '../../core/webReads'
import { inMapFrame, waitInMapFrame } from '../eventWeb'
import { scriptLiteral } from '../pageScript'

/**
 * The Division Auto-Scheduler's screens on the web, driven as the legacy
 * `autoScheduler.e2e.ts` and `schedulerWeekParts.e2e.ts` drove them, for
 * the specs on the `auto-scheduler-division` world: every tap, scroll and
 * upload through maestro-d; the page only read. Where the page has several
 * matches and the legacy module clicked a particular one (the last button
 * of a text, the one not greyed out), a maestro-d script marks it first and
 * maestro-d taps the mark.
 */

export const WORLD = 'auto-scheduler-division'
/** The legacy module's phone. */
export const PHONE = { width: 402, height: 874 }
export const DESKTOP = { width: 1280, height: 800 }
/** How long a step waits for the screen, as the legacy module did. */
export const STEP_MS = 15_000

/** The stages of the world (`src/server/dev/fixtures/autoSchedulerDivision.ts`). */
export type Stage = 'base' | 'park' | 'fields' | 'games' | 'setup' | 'practice'

/**
 * The names a seed of the world gives, from its nonce; the world's own
 * `names`, copied, since a spec loads no server code when it is imported.
 */
export function worldNames(nonce: string): {
  league: (stage: Stage) => string
  neighbour: string
  regular: string
  playoffs: string
  team: (name: string) => string
  park: string
  harbor: string
} {
  return {
    league: stage =>
      `${stage[0].toUpperCase()}${stage.slice(1)} League ${nonce}`,
    neighbour: `Neighbour League ${nonce}`,
    regular: `Regular ${nonce}`,
    playoffs: `Playoffs ${nonce}`,
    team: name => `${name} ${nonce}`,
    park: `Example Park ${nonce}`,
    harbor: `Harbor Field ${nonce}`
  }
}

/** Field 1's weekly hours, as the world writes them. */
export const FIELD_ONE_HOURS = [
  { weekday: 1, start: '17:00', end: '21:00' },
  { weekday: 2, start: '17:00', end: '21:00' },
  { weekday: 3, start: '17:00', end: '21:00' },
  { weekday: 4, start: '17:00', end: '21:00' },
  { weekday: 5, start: '17:00', end: '21:00' },
  { weekday: 6, start: '08:00', end: '18:00' }
]
export const DIVISION_STARTS_ON = '2027-03-01'
export const DIVISION_ENDS_ON = '2027-07-31'
/** The Regular division's windows as the setup stage holds them. */
export const DIVISION_A_WINDOWS = [
  {
    from: DIVISION_STARTS_ON,
    hours: [
      ...[1, 2, 3, 4, 5].map(weekday => ({
        weekday,
        start: '17:30',
        end: '21:00'
      })),
      { weekday: 6, start: '08:00', end: '18:00' }
    ]
  },
  {
    from: '2027-06-01',
    hours: [
      ...[1, 2, 3, 4, 5].map(weekday => ({
        weekday,
        start: '18:00',
        end: '21:00'
      })),
      { weekday: 6, start: '08:00', end: '18:00' }
    ]
  }
]
export const DIVISION_A_SETTINGS = {
  fieldSize: '50/70',
  gameMinutes: 90,
  bufferMinutes: 10,
  regularGames: 4,
  exhibitionGames: 1,
  doubleheaders: 'ifNecessary',
  maxGamesOnWeekdays: 200,
  maxGamesOnWeekend: 200,
  preferGameOn: 'weekend',
  startsOn: DIVISION_STARTS_ON,
  endsOn: DIVISION_ENDS_ON,
  blackouts: [] as string[],
  windows: DIVISION_A_WINDOWS
}

/** `text` as a maestro-d regex that matches it exactly. */
export function literal(text: string): string {
  return text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')
}

/** A checkpoint's selector for an element whose text holds `text`. */
export function containing(
  text: string,
  timeout = STEP_MS
): { text: string; timeout: number } {
  return { text: `.*${literal(text)}.*`, timeout }
}

/** `text` inside a CSS attribute selector's double quotes. */
export function cssString(text: string): string {
  return text.replace(/["\\]/g, '\\$&')
}

export const byLabel = (label: string): string =>
  `[aria-label="${cssString(label)}"]`

export const BUTTON_ROLES = '[role="button"], [role="radio"], [role="tab"]'

/** Which element a mark finds, as the legacy module's clicks chose it. */
export interface Target {
  /** The candidates. */
  css: string
  /** Only those whose whole text is this. */
  text?: string
  /** Only those not greyed out (`aria-disabled="true"`). */
  enabled?: boolean
  /** The last candidate (a sheet's, over the row it slid up from), or the first. */
  last?: boolean
}

/**
 * The script that marks the target with `data-e2e-tap` and answers how many
 * candidates there were. Plain JavaScript: maestro-d runs it as written.
 */
export function markScript(target: Target, token: string): string {
  return `
    for (const old of document.querySelectorAll('[data-e2e-tap]')) old.removeAttribute('data-e2e-tap')
    const target = ${scriptLiteral(target)}
    const found = [...document.querySelectorAll(target.css)].filter(node =>
      (target.text == null || node.textContent === target.text) &&
      (target.enabled !== true || node.getAttribute('aria-disabled') !== 'true'))
    const node = target.last === true ? found[found.length - 1] : found[0]
    if (node != null) node.setAttribute('data-e2e-tap', ${scriptLiteral(token)})
    return String(found.length)`
}

interface Driver {
  tapOn: (args: Record<string, unknown>) => Promise<unknown>
  evalBrowserScript: (args: { script: string }) => Promise<{ data?: unknown }>
}

/** Taps the target, waiting for it to be there, through maestro-d. */
export async function tapTarget(
  m: Driver,
  target: Target,
  timeoutMs = STEP_MS,
  pollMs = 250
): Promise<void> {
  const token = `t${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`
  const until = Date.now() + timeoutMs
  for (;;) {
    const { value: result, failed } = await polled(
      async () =>
        await m.evalBrowserScript({ script: markScript(target, token) })
    )
    if (Number(result?.data) > 0) break
    if (Date.now() > until)
      throw new Error(`Nothing to tap: ${JSON.stringify(target)}${failed}`)
    await new Promise(resolve => setTimeout(resolve, pollMs))
  }
  await tapUncovered(m, `[data-e2e-tap="${token}"]`)
}

/** maestro-d's refusal of a tap whose point another element covers. */
export const COVERED = 'blocked by overlay'

/**
 * The script that brings the first element `css` finds to the middle of its
 * scrollers, as a person scrolls a control out from under the floating tab
 * bar. Plain JavaScript: maestro-d runs it as written.
 */
export function centerScript(css: string): string {
  return `
    const node = document.querySelector(${scriptLiteral(css)})
    if (node == null) return 'none'
    node.scrollIntoView({ block: 'center', inline: 'nearest' })
    return 'centered'`
}

/**
 * Taps the element `css` finds through maestro-d. maestro-d scrolls a
 * control only until it is in the window, where the app's floating tab bar
 * can still cover it; a tap it refuses for that is made again once the
 * control is in the middle, as a person would.
 */
export async function tapUncovered(
  m: Driver,
  css: string,
  timeoutMs = STEP_MS,
  settleMs = 500
): Promise<void> {
  try {
    await m.tapOn({ css, timeout: timeoutMs })
  } catch (error) {
    const said = error instanceof Error ? error.message : String(error)
    if (!said.includes(COVERED)) throw error
    await m.evalBrowserScript({ script: centerScript(css) })
    await new Promise(resolve => setTimeout(resolve, settleMs))
    await m.tapOn({ css, timeout: timeoutMs })
  }
}

/** Taps the element with exactly this accessible label. */
export async function tapLabel(m: Driver, label: string): Promise<void> {
  await tapUncovered(m, byLabel(label))
}

/** Taps the last button of exactly this text: the sheet's, over the row's. */
export async function tapLast(m: Driver, text: string): Promise<void> {
  await tapTarget(m, { css: '[role="button"]', text, last: true })
}

/** Taps the last element of these roles and exactly this text, once enabled. */
export async function tapText(
  m: Driver,
  text: string,
  roles = BUTTON_ROLES
): Promise<void> {
  await tapTarget(m, { css: roles, text, enabled: true, last: true })
}

/** Taps the last element with exactly this label. */
export async function tapLastLabel(m: Driver, label: string): Promise<void> {
  await tapTarget(m, { css: byLabel(label), last: true })
}

interface Reader {
  evaluate: (script: string) => Promise<unknown>
  url: () => string | Promise<string>
}

/**
 * A Mason browser's page as a `Reader`. A script is one synchronous
 * expression with no trailing `;`, and one worth `undefined` answers null.
 */
export function readerOf(web: Web): Reader {
  return {
    evaluate: async source => await expression(web, source),
    url: async () => await web.web.url()
  }
}

/**
 * One read of a poll: its answer, or why it failed. A read may fail while the
 * document is replaced, or when one call to a leased browser does; a poll
 * counts that as not yet, and tells it if its time runs out.
 */
export async function polled<T>(
  read: () => Promise<T>
): Promise<{ value?: T; failed: string }> {
  try {
    return { value: await read(), failed: '' }
  } catch (error) {
    return { failed: `; the last read failed: ${String(error)}` }
  }
}

/** Asks the page `expression` until it is true. */
export async function until(
  page: Reader,
  expression: string,
  timeoutMs = STEP_MS,
  what = expression,
  pollMs = 250
): Promise<void> {
  const end = Date.now() + timeoutMs
  for (;;) {
    const { value, failed } = await polled(
      async () => await page.evaluate(expression)
    )
    if (value === true) return
    if (Date.now() > end) throw new Error(`Never true: ${what}${failed}`)
    await new Promise(resolve => setTimeout(resolve, pollMs))
  }
}

/** Waits until the page's text, as shown, holds `text`. */
export async function shown(
  page: Reader,
  text: string,
  timeoutMs = STEP_MS
): Promise<void> {
  await until(
    page,
    `String(document.body.innerText).includes(${scriptLiteral(text)})`,
    timeoutMs,
    `"${text}" on the page`
  )
}

/** Waits until the page's text no longer holds `text`. */
export async function gone(
  page: Reader,
  text: string,
  timeoutMs = STEP_MS
): Promise<void> {
  await until(
    page,
    `!String(document.body.textContent).includes(${scriptLiteral(text)})`,
    timeoutMs,
    `"${text}" gone from the page`
  )
}

/** Whether the page's text holds `text` now. */
export async function holds(page: Reader, text: string): Promise<boolean> {
  return (
    (await page.evaluate(
      `String(document.body.textContent).includes(${scriptLiteral(text)})`
    )) === true
  )
}

/** Waits for an element matching `css`, or for none with `absent`. */
export async function element(
  page: Reader,
  css: string,
  absent = false,
  timeoutMs = STEP_MS
): Promise<void> {
  await until(
    page,
    `document.querySelector(${scriptLiteral(css)}) ${absent ? '===' : '!=='} null`,
    timeoutMs,
    `${css}${absent ? ' gone' : ''}`
  )
}

/**
 * Waits for the element `css` finds to stop moving: a list opens room for
 * what was just added to it, and a tap lands where its target was.
 */
export async function atRest(
  page: Reader,
  css: string,
  timeoutMs = STEP_MS,
  pollMs = 100
): Promise<void> {
  const end = Date.now() + timeoutMs
  let last: unknown = null
  for (;;) {
    const { value: top, failed } = await polled(
      async () =>
        await page.evaluate(`(() => {
      const node = document.querySelector(${scriptLiteral(css)})
      return node == null ? null : node.getBoundingClientRect().top
    })()`)
    )
    if (top != null && top === last) return
    if (Date.now() > end) throw new Error(`Never at rest: ${css}${failed}`)
    last = top
    await new Promise(resolve => setTimeout(resolve, pollMs))
  }
}

/**
 * Waits for the address bar's path to match, and answers it. A read that
 * fails, as one may while the document is replaced, counts as not yet.
 */
export async function at(
  page: Reader,
  path: RegExp,
  timeoutMs = STEP_MS,
  pollMs = 250
): Promise<string> {
  const end = Date.now() + timeoutMs
  for (;;) {
    const { value: now, failed } = await polled(
      async () => new URL(await page.url()).pathname
    )
    if (now != null && path.test(now)) return now
    if (Date.now() > end)
      throw new Error(`Never at ${path}${now == null ? failed : `: at ${now}`}`)
    await new Promise(resolve => setTimeout(resolve, pollMs))
  }
}

/** The last segment of a path, decoded: a venue's, field's or preview's id. */
export function lastSegment(path: string): string {
  return decodeURIComponent(path.slice(path.lastIndexOf('/') + 1))
}

/** The page's text as a reader sees it. */
export async function pageText(page: Reader): Promise<string> {
  return String(await page.evaluate('document.body.innerText'))
}

/** Whether the button of this text, once drawn, is greyed out. */
export async function disabled(page: Reader, text: string): Promise<boolean> {
  const buttons = `[...document.querySelectorAll('[role="button"]')].filter(node => node.textContent === ${scriptLiteral(text)})`
  await until(page, `${buttons}.length > 0`, STEP_MS, `the ${text} button`)
  return (
    (await page.evaluate(
      `${buttons}.some(node => node.getAttribute('aria-disabled') === 'true')`
    )) === true
  )
}

/**
 * The text of each game box of the preview's calendar, which draws the rows
 * near the screen alone: week by week, each brought into view until it is
 * whole, and then the first again. The games shown before them fade out over
 * them, hidden from a screen reader, and are left out.
 */
export async function boxTexts(page: Reader): Promise<string[]> {
  const shownIn = (part: string, css: string): string =>
    `[...${part}.querySelectorAll(${scriptLiteral(css)})]
      .filter(node => node.closest('[aria-hidden="true"]') === null)`
  const weeks = shownIn('document', '[data-testid="preview-week"]')
  const count = Number(await page.evaluate(`${weeks}.length`))
  const texts: string[] = []
  for (let i = 0; i < count; i++) {
    const week = `${weeks}[${i}]`
    await page.evaluate(`${week}.scrollIntoView({ block: 'center' })`)
    await until(
      page,
      `${week}.querySelector('[data-testid^="preview-rows-"]') === null`,
      STEP_MS,
      `week ${i + 1} of the preview whole`
    )
    texts.push(
      ...((await page.evaluate(
        `${shownIn(week, '[data-testid="preview-game"]')}.map(box => box.innerText)`
      )) as string[])
    )
  }
  if (count > 0)
    await page.evaluate(`${weeks}[0].scrollIntoView({ block: 'center' })`)
  return texts
}

/**
 * Waits until the pill of this text is the one chosen in the row `label`
 * names, whose choice draws the games it leaves in the same commit.
 */
export async function pillChosen(
  page: Reader,
  label: string,
  text: string,
  timeoutMs = STEP_MS
): Promise<void> {
  await until(
    page,
    `[...document.querySelectorAll(${scriptLiteral(`[aria-label="${label}"] [role="tab"][aria-selected="true"]`)})].some(tab => tab.innerText === ${scriptLiteral(text)})`,
    timeoutMs,
    `${text} chosen in ${label}`
  )
}

/** The first `Reject …` label on the preview: a box's ✕. */
export async function firstRejectLabel(page: Reader): Promise<string> {
  return String(
    await page.evaluate(`(() => {
      const node = document.querySelector('[aria-label^="Reject "]')
      return node === null ? '' : String(node.getAttribute('aria-label'))
    })()`)
  )
}

interface Scroller {
  evalBrowserScript: (args: { script: string }) => Promise<unknown>
}

/**
 * Scrolls the element whose own text is `text` (or the element `css`) into
 * view, through maestro-d, and lets it settle: to the middle, or to the top
 * under the app's header (`start`, 72px down).
 */
export async function scrollTo(
  m: Scroller,
  target: { text?: string; css?: string },
  block: 'start' | 'center' = 'center',
  settleMs = 500
): Promise<void> {
  await m.evalBrowserScript({
    script: `
      const target = ${scriptLiteral(target)}
      const found = target.css != null
        ? document.querySelector(target.css)
        : [...document.querySelectorAll('div, span')].find(
            node => node.childElementCount === 0 && node.textContent === target.text)
      if (found == null) return 'none'
      found.scrollIntoView({ block: ${scriptLiteral(block)} })
      if (${scriptLiteral(block)} === 'start') {
        let scroller = found.parentElement
        while (scroller !== null && scroller.scrollHeight <= scroller.clientHeight)
          scroller = scroller.parentElement
        if (scroller !== null) scroller.scrollTop -= 72
        else window.scrollBy(0, -72)
      }
      return 'scrolled'`
  })
  await new Promise(resolve => setTimeout(resolve, settleMs))
}

/**
 * What a turn of the wheel under the pointer does, at 70% of the screen's
 * height: scrolls the nearest scroller there (or the page) by `dy` pixels.
 * maestro-d's browser `scroll` turns the wheel a fixed 300 pixels, and
 * `scrollAt` is the desktop's, so the turn is this script, through maestro-d.
 */
export function wheelScript(dy: number): string {
  return `
    let node = document.elementFromPoint(window.innerWidth / 2, window.innerHeight * 0.7)
    while (node !== null && node !== document.body) {
      const style = getComputedStyle(node)
      if (node.scrollHeight > node.clientHeight && /auto|scroll/.test(style.overflowY)) break
      node = node.parentElement
    }
    const scroller = node === null || node === document.body
      ? document.scrollingElement || document.documentElement
      : node
    scroller.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: ${dy} }))
    scroller.scrollBy(0, ${dy})
    return String(scroller.scrollTop)`
}

/** Turns the wheel by `dy` pixels and lets the page settle. */
export async function wheel(
  m: Scroller,
  dy: number,
  settleMs = 900
): Promise<void> {
  await m.evalBrowserScript({ script: wheelScript(dy) })
  await new Promise(resolve => setTimeout(resolve, settleMs))
}

/**
 * Wheels down a list that draws only the rows near the window, such as the
 * notifications' History (oldest first), until the page shows `text` or the
 * turns run out; the caller's `shown` then says whether it does. Notices of
 * one moment come in no fixed order, so any of them may be the undrawn one.
 */
export async function wheelTo(
  m: Scroller,
  page: Reader,
  text: string,
  turns = 33,
  settleMs = 900
): Promise<void> {
  // Less than a window at a turn, so no row passes by undrawn.
  for (let turn = 0; turn < turns; turn++) {
    const seen = await polled(async () => await pageText(page))
    if (seen.value?.includes(text) === true) return
    await wheel(m, 700, settleMs)
  }
}

/**
 * Wheels the page down as far as it goes, then waits for the scroller the
 * wheel turned to hold at its end and for the page to stop moving: a page's
 * foot, its last card and the space below it. A list that measures its rows as
 * they come into sight grows past the end the wheel reached, so it is taken to
 * its new end until it holds.
 */
export async function toPageEnd(web: WebSession): Promise<void> {
  await wheel(web.m, 100_000)
  await web.web.waitFor(
    () => {
      let node = document.elementFromPoint(innerWidth / 2, innerHeight * 0.7)
      while (
        node !== null &&
        node !== document.body &&
        !(
          node.scrollHeight > node.clientHeight &&
          /auto|scroll/.test(getComputedStyle(node).overflowY)
        )
      )
        node = node.parentElement
      const scroller =
        node === null || node === document.body
          ? document.documentElement
          : node
      if (
        scroller.scrollTop + scroller.clientHeight >=
        scroller.scrollHeight - 1
      )
        return true
      scroller.scrollBy(0, scroller.scrollHeight)
      return false
    },
    { timeout: 15000 }
  )
  await web.m.waitForAnimationToEnd()
}

/** An API call as the signed-in page makes it, through maestro-d. */
export interface PageAnswer {
  status: number
  text: string
  /** The parsed answer, or null for an empty or non-JSON one. */
  json: any
}

export function apiScript(
  method: string,
  path: string,
  body?: unknown
): string {
  return `
    const response = await fetch(${scriptLiteral(`/api/v1${path}`)}, {
      method: ${scriptLiteral(method)},
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      ${body === undefined ? '' : `body: ${scriptLiteral(JSON.stringify(body))},`}
    })
    return JSON.stringify({ status: response.status, text: await response.text() })`
}

export function readAnswer(data: unknown): PageAnswer {
  const { status, text } = JSON.parse(String(data)) as {
    status: number
    text: string
  }
  let json: unknown = null
  try {
    json = text === '' ? null : JSON.parse(text)
  } catch {
    json = null
  }
  return { status, text, json }
}

/** Calls the API from the page, signed in as its person. */
export async function pageApi(
  m: Driver,
  method: string,
  path: string,
  body?: unknown
): Promise<PageAnswer> {
  const result = await m
    .evalBrowserScript({ script: apiScript(method, path, body) })
    .catch((error: unknown) => {
      throw new Error(`${method} ${path}: ${String(error)}`, { cause: error })
    })
  return readAnswer(result.data)
}

/** As `pageApi`, failing on anything but a 2xx answer. */
export async function pageApiOk(
  m: Driver,
  method: string,
  path: string,
  body?: unknown
): Promise<any> {
  const answer = await pageApi(m, method, path, body)
  if (answer.status < 200 || answer.status > 299)
    throw new Error(`${method} ${path}: ${answer.status} ${answer.text}`)
  return answer.json
}

interface Keys extends Driver {
  inputText: (args: { text: string }) => Promise<unknown>
  pressKey: (args: { key: string }) => Promise<unknown>
}

/**
 * Sets a number in one of the grid's spreadsheet cells: a tap opens it with
 * its whole number selected, typing replaces it, and Enter saves. `typed` runs
 * before Enter, as what the number changes is scrolled to.
 */
export async function setNumber(
  m: Keys,
  page: Reader,
  cell: string,
  value: string,
  typed?: () => Promise<void>
): Promise<void> {
  const input = `input[aria-label="${cssString(`Edit ${cell.slice(0, cell.lastIndexOf(':'))}`)}"]`
  await tapLabel(m, cell)
  await until(
    page,
    `(() => {
      const node = document.querySelector(${scriptLiteral(input)})
      return node !== null && document.activeElement === node &&
        node.selectionStart === 0 && node.selectionEnd === node.value.length
    })()`,
    STEP_MS,
    `${input} focused and selected`
  )
  await m.inputText({ text: value })
  await typed?.()
  await m.pressKey({ key: 'Enter' })
  await element(page, input, true)
}

/** Picks a wall time, "HH:MM", in the open time picker. */
export async function pickTime(m: Driver, time: string): Promise<void> {
  const hour = Number(time.slice(0, 2))
  await tapLabel(
    m,
    `Hour ${String(hour % 12 === 0 ? 12 : hour % 12).padStart(2, '0')}`
  )
  await tapLabel(m, `Minute ${time.slice(3)}`)
  await tapLabel(m, `Period ${hour < 12 ? 'AM' : 'PM'}`)
  await tapText(m, 'Use time')
}

/** A week of schedule blocks' root while an edit of it is unsaved. */
export const WEEK_BUSY =
  '[data-testid="week-schedule-blocks"][aria-busy="true"]'

/**
 * Waits until no week of schedule blocks on the page is saving. A week's
 * root reads `aria-busy` from the edit that starts a burst until the host's
 * save of it answers, so what the week shows is no sign the save is done.
 * Call it after the step's own check of what the page shows, so the edit
 * has rendered and its week already reads busy.
 */
export async function weekSaved(
  page: Reader,
  timeoutMs = STEP_MS
): Promise<void> {
  await until(
    page,
    `document.querySelector(${scriptLiteral(WEEK_BUSY)}) === null`,
    timeoutMs,
    'every week of schedule blocks saved'
  )
}

/** A day's short key in the week's test ids: `Monday` is `mon`. */
export function weekKey(day: string): string {
  return day.slice(0, 3).toLowerCase()
}

/** "HH:MM" from a time as the app writes it, `5:30 PM`. */
function storedClock(hour: string, minute: string, period: string): string {
  const h = (Number(hour) % 12) + (period === 'PM' ? 12 : 0)
  return `${String(h).padStart(2, '0')}:${minute}`
}

/**
 * A day's times from its block's accessible name, `<label>: Monday, 9:00 AM
 * to 5:00 PM`, as stored "HH:MM": 12:00 AM is "00:00" as the start and
 * "24:00" as the end. Null for any other name.
 */
export function blockTimes(
  name: string
): { start: string; end: string } | null {
  const match =
    /, (\d{1,2}):(\d{2}) (AM|PM) to (\d{1,2}):(\d{2}) (AM|PM)$/.exec(name)
  if (match == null) return null
  const end = storedClock(match[4], match[5], match[6])
  return {
    start: storedClock(match[1], match[2], match[3]),
    end: end === '00:00' ? '24:00' : end
  }
}

/** Minutes since midnight of an "HH:MM". */
function minutesOf(time: string): number {
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5))
}

/** `css` inside `scope` (a week's host, where weeks share a label), outside a hidden scene. */
function weekCss(scope: string, css: string): string {
  return `${scope === '' ? '' : `${scope} `}${css}:not([aria-hidden="true"] *)`
}

/**
 * The script that answers whether the field `css` finds has the focus with
 * all of its text selected, so what is typed replaces it.
 */
export function selectedScript(css: string): string {
  return `(() => {
    const node = document.querySelector(${scriptLiteral(css)})
    return node !== null && document.activeElement === node &&
      node.selectionStart === 0 && node.selectionEnd === node.value.length
  })()`
}

/**
 * Types `text` into one of a week's time fields, `field` its accessible
 * name (`<label>: Monday starts` or `ends`), reaching it by a tap or by Tab
 * from the field before it. The week selects a field's text once the focus
 * lands, so what is typed replaces it; the week reads it when the focus
 * leaves the field.
 */
export async function typeTime(
  m: Keys,
  page: Reader,
  field: string,
  text: string,
  by: 'tap' | 'tab' = 'tap',
  scope = '',
  timeoutMs = STEP_MS
): Promise<void> {
  const css = weekCss(scope, `input${byLabel(field)}`)
  if (by === 'tab') await m.pressKey({ key: 'Tab' })
  else await tapUncovered(m, css, timeoutMs)
  await until(page, selectedScript(css), timeoutMs, `${field} focused`)
  await m.inputText({ text })
}

/** The script that takes the focus off the page's focused field. */
export const LEAVE_FIELD_SCRIPT = `
  const node = document.activeElement
  if (node === null || node === document.body || typeof node.blur !== 'function') return 'none'
  node.blur()
  return 'left'`

/**
 * Takes the focus out of the week, as a tap beside it does, so the week
 * reads the field it was in and sends its burst.
 */
export async function leaveWeek(m: Driver): Promise<void> {
  await m.evalBrowserScript({ script: LEAVE_FIELD_SCRIPT })
}

/**
 * Sets a day of the week of schedule blocks labelled `list` open from
 * `start` to `end` ("HH:MM", typed as they are): turns the day on with its
 * day button when it is off, types the start, Tab, the end, leaves the
 * week so it sends its burst, and waits for the save to land. A start that
 * is not before the day's end is refused, so where the new start is at or
 * after the day's end the end is typed first. `scope` holds every selector
 * to one week's host where several weeks share a label.
 */
export async function setDay(
  m: Keys,
  page: Reader,
  list: string,
  day: string,
  start: string,
  end: string,
  scope = '',
  timeoutMs = STEP_MS
): Promise<void> {
  const name = `${list}: ${day}`
  const button = weekCss(scope, byLabel(name))
  await element(page, button, false, timeoutMs)
  const on =
    (await page.evaluate(
      `(() => {
        const node = document.querySelector(${scriptLiteral(button)})
        return node !== null && node.getAttribute('aria-checked') === 'true'
      })()`
    )) === true
  if (!on) {
    // A day low on the page can sit under the floating tab bar.
    await tapUncovered(m, button, timeoutMs)
    await element(page, `${button}[aria-checked="true"]`, false, timeoutMs)
  }
  const block = weekCss(
    scope,
    `[data-testid="week-block-${weekKey(day)}"][aria-label^="${cssString(`${name}, `)}"]`
  )
  await element(page, block, false, timeoutMs)
  const now = blockTimes(
    String(
      await page.evaluate(
        `(() => {
          const node = document.querySelector(${scriptLiteral(block)})
          return node === null ? '' : node.getAttribute('aria-label')
        })()`
      )
    )
  )
  if (now == null || minutesOf(start) < minutesOf(now.end)) {
    await typeTime(m, page, `${name} starts`, start, 'tap', scope, timeoutMs)
    await typeTime(m, page, `${name} ends`, end, 'tab', scope, timeoutMs)
  } else {
    await typeTime(m, page, `${name} ends`, end, 'tap', scope, timeoutMs)
    await typeTime(m, page, `${name} starts`, start, 'tap', scope, timeoutMs)
  }
  await leaveWeek(m)
  await element(
    page,
    weekCss(
      scope,
      `[data-testid="week-block-${weekKey(day)}"]${byLabel(`${name}, ${clockLabel(start)} to ${clockLabel(end)}`)}`
    ),
    false,
    timeoutMs
  )
  await weekSaved(page, timeoutMs)
}

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December'
]

interface Typing extends Driver {
  inputText: (args: { text: string; css?: string }) => Promise<unknown>
}

/**
 * Types `value` into the field labelled `label` (on the top scene when a
 * pushed screen is over another), clearing it first with its Clear button,
 * which a search field calls "Clear search".
 */
export async function fill(
  m: Typing,
  page: Reader,
  label: string,
  value: string
): Promise<void> {
  const bare = `[aria-label="${cssString(label)}"]:is(input, textarea)`
  const top = `[data-scene-role="top"] ${bare}`
  const onTop =
    (await page.evaluate(
      `document.querySelector(${scriptLiteral(top)}) !== null`
    )) === true
  const selector = onTop ? top : bare
  await m.tapOn({ css: selector, timeout: STEP_MS })
  const valueIs = (wanted: string): string =>
    `(() => { const input = document.querySelector(${scriptLiteral(selector)}); return input !== null && input.value === ${scriptLiteral(wanted)} })()`
  if ((await page.evaluate(valueIs(''))) !== true) {
    const named =
      (await page.evaluate(
        `document.querySelector(${scriptLiteral(`[aria-label="${cssString(`Clear ${label}`)}"]`)}) !== null`
      )) === true
    await m.tapOn({
      text: named ? `Clear ${label}` : 'Clear search',
      role: 'button',
      timeout: STEP_MS
    })
    await until(page, valueIs(''), STEP_MS, `${label} cleared`)
    await m.tapOn({ css: selector, timeout: STEP_MS })
  }
  await m.inputText({ text: value, css: selector })
  await until(page, valueIs(value), STEP_MS, `${label} reads ${value}`)
}

/** Chooses a date in the open calendar picker. */
export async function chooseDate(
  m: Typing,
  page: Reader,
  date: string
): Promise<void> {
  await fill(m, page, 'Year', date.slice(0, 4))
  await m.tapOn({ css: '[aria-label^="Choose month:"]', timeout: STEP_MS })
  await tapLabel(m, MONTHS[Number(date.slice(5, 7)) - 1])
  await tapLabel(m, `Choose ${date}`)
  await tapText(m, 'Use date')
}

/**
 * Moves a range calendar to the month holding `date` (its day's label is
 * `YYYY-MM-DD`), a month at a time, forwards or back.
 */
export async function calendarTo(
  m: Driver,
  page: Reader,
  date: string,
  back: boolean,
  maxMonths = 24
): Promise<void> {
  for (let month = 0; month < maxMonths; month++) {
    if (
      (await page.evaluate(
        `document.querySelector(${scriptLiteral(byLabel(date))}) !== null`
      )) === true
    )
      return
    await tapLabel(m, back ? 'Previous month' : 'Next month')
  }
  throw new Error(`The calendar never showed ${date}`)
}

/** The first day the open range calendar shows, or null with none open. */
const FIRST_DAY = `(() => {
  const days = [...document.querySelectorAll('[aria-label]')]
    .map(node => String(node.getAttribute('aria-label')))
    .filter(label => /^\\d{4}-\\d{2}-\\d{2}$/.test(label))
  return days.length === 0 ? null : days[0]
})()`

/**
 * Waits for an open calendar with none still closing: a closed dialog stays in
 * the page, `inert`, until it has faded, and its buttons would be found first.
 */
export async function calendarOpen(page: Reader): Promise<void> {
  await until(
    page,
    `(() => {
      const next = [...document.querySelectorAll('[aria-label="Next month"]')]
      return next.length > 0 && next.every(node => node.closest('[inert]') === null)
    })()`,
    STEP_MS,
    'an open calendar, with none closing'
  )
}

/**
 * Chooses the open range calendar's first and last day, whichever month it
 * opened on, and `Use this range`. With no last day it leaves the first
 * tapped, for a choice such as `No end date`.
 */
export async function chooseRange(
  m: Driver,
  page: Reader,
  from: string,
  last?: string
): Promise<void> {
  await calendarOpen(page)
  for (const day of last == null ? [from] : [from, last]) {
    const first = await page.evaluate(FIRST_DAY)
    await calendarTo(m, page, day, typeof first === 'string' && day < first)
    await tapLabel(m, day)
  }
  if (last != null) await tapText(m, 'Use this range')
}

/** The CSS of a date window's Dates row, whose label ends with its dates. */
export function datesRow(window: string): string {
  return `[aria-label^="${cssString(`Dates of ${window}: `)}"]`
}

/** Whether `opening` (year × 12 + month) is after October 2026. */
export function monthsToOctober2026(now: Date): number {
  return 2026 * 12 + 9 - (now.getFullYear() * 12 + now.getMonth())
}

/**
 * What `read`, a function's source, answers in the page on every animation
 * frame while `act` runs, but for its nulls. It is all that runs in the frame,
 * so a slow page is sampled more often than by `checkMotion`, which measures
 * every element.
 */
export async function eachFrame<T>(
  page: Reader,
  read: string,
  act: () => Promise<void>
): Promise<T[]> {
  await page.evaluate(`(() => {
    const read = ${read}
    const seen = []
    let on = true
    const loop = () => {
      if (!on) return
      const now = read()
      if (now !== null) seen.push(now)
      requestAnimationFrame(loop)
    }
    window.__eachFrame = () => { on = false; return seen }
    requestAnimationFrame(loop)
  })()`)
  const stop = async (): Promise<T[]> =>
    (await page.evaluate('window.__eachFrame()')) as T[]
  try {
    await act()
  } catch (error) {
    // The page may have gone with it: what failed first is what is said.
    await stop().catch(() => undefined)
    throw error
  }
  return await stop()
}

/**
 * The source of a function that answers how opaque an element is drawn, with
 * all that holds it.
 */
export const OPACITY = `(node => {
  let faint = 1
  for (let at = node; at !== null; at = at.parentElement)
    faint *= Number(getComputedStyle(at).opacity)
  return faint
})`

/**
 * A plain PNG of one colour, `width` × `height`: a photo to upload. Built
 * here, so no tool is needed on the machine running the scenario.
 */
export function solidPng(
  width: number,
  height: number,
  rgb: [number, number, number]
): Buffer {
  const row = Buffer.alloc(1 + width * 3)
  for (let x = 0; x < width; x++) row.set(rgb, 1 + x * 3)
  const raw = Buffer.concat(Array.from({ length: height }, () => row))
  const chunk = (type: string, data: Buffer): Buffer => {
    const length = Buffer.alloc(4)
    length.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(body))
    return Buffer.concat([length, body, crc])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 2, 0, 0, 0], 8)
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ])
}

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++)
      crc = (crc & 1) === 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1
  }
  return (crc ^ 0xffffffff) >>> 0
}

/** The web photo picker's input, which the page adds when Add photo is tapped. */
export const PHOTO_INPUT =
  'input[type="file"][aria-label="Choose profile picture"]'

/** The stack's own database, for the reads and setup the legacy module made on it. */
export type Sql = (
  text: string,
  values?: unknown[]
) => Promise<{ rows: Array<Record<string, any>>; rowCount: number }>

export function sqlOf(ctx: Pick<HarnessContext, 'stack'>): Sql {
  const control = ctx.stack.control
  if (control == null)
    throw new BlockedError(
      'this stack has no control routes, so its database cannot be read'
    )
  return async (text, values) => await control.sql(text, values)
}

/** A browser at `size`, signed in as the world's `role`. */
export async function signedIn(
  ctx: Pick<HarnessContext, 'browser' | 'signIn' | 'stack'>,
  role: string,
  size: { width: number; height: number } = PHONE,
  emulation: Parameters<HarnessContext['browser']>[1] = {}
): Promise<WebSession> {
  const web = await ctx.browser(size, emulation)
  await web.m.openLink({ link: ctx.stack.origin })
  await ctx.signIn(role, web.m)
  return web
}

/** Opens a path of the stack's app. */
export async function visit(
  ctx: Pick<HarnessContext, 'stack'>,
  web: WebSession,
  path: string
): Promise<void> {
  await web.m.openLink({ link: `${ctx.stack.origin}${path}` })
}

/** One option of a stored preview, as the legacy module read it. */
export interface StoredOption {
  games: Array<{
    key: string
    divisionId: string
    homeTeamId: string
    awayTeamId: string
    startAt: string
    endAt: string
    fieldId: string
    size: string
  }>
  fairness: Array<{
    teamId: string
    /** Its games in the option, fixed ones included. */
    regularGames: number
  }>
  reasons: string[]
  unmet: Array<{ message: string; cause: string }>
}

/** A preview as the database holds it. */
export async function storedPreview(
  sql: Sql,
  previewId: string
): Promise<{
  options: StoredOption[]
  blocking: string | null
  status: string
}> {
  const { rows } = await sql(
    'select options, blocking, status from schedule_previews where id = $1',
    [previewId]
  )
  if (rows.length === 0) throw new Error(`No preview ${previewId}`)
  const row = rows[0]
  return {
    options: (typeof row.options === 'string'
      ? JSON.parse(row.options)
      : row.options) as StoredOption[],
    blocking: row.blocking ?? null,
    status: String(row.status)
  }
}

/** No two scheduled games on a field overlap. */
export async function overlapsOn(sql: Sql, fieldId: string): Promise<string[]> {
  const { rows } = await sql(
    `select id, start_at, end_at from games
     where field_id = $1 and status = 'scheduled' order by start_at`,
    [fieldId]
  )
  const overlaps: string[] = []
  for (let i = 1; i < rows.length; i++)
    if (Date.parse(rows[i].start_at) < Date.parse(rows[i - 1].end_at))
      overlaps.push(`${rows[i - 1].id} and ${rows[i].id}`)
  return overlaps
}

/**
 * The scheduler engine a device runs between preparing a build and sending
 * its result: the legacy module's API builds ran it in Node, as here.
 */
export interface Engine {
  buildSchedule: (request: { input: any; limitMs?: number }) => Promise<any>
  engineResult: (build: any) => unknown
  /** Loads the addon, throwing how to build it when it is missing. */
  loadAddon: () => unknown
}

/**
 * The engine's Node addon, which `node scripts/schedulerBuild.mjs node`
 * builds in this checkout; without it the scenario is blocked, naming it.
 */
export async function loadEngine(
  load: () => Promise<Engine> = async () =>
    await import('../../../src/common/scheduler/engine')
): Promise<Engine> {
  try {
    const engine = await load()
    engine.loadAddon()
    return engine
  } catch (error) {
    throw new BlockedError(
      `the scheduler engine's Node addon is not built on this runner (node scripts/schedulerBuild.mjs node): ${error instanceof Error ? error.message : String(error)}`
    )
  }
}

/**
 * Prepares a build as the page's person and completes it with the engine,
 * as a device does: the completed preview's answer (status 201), or the
 * preparation's own when it was refused.
 */
export async function prepareAndBuild(
  m: Driver,
  engine: Engine,
  leagueId: string,
  body: unknown
): Promise<PageAnswer> {
  const prepared = await pageApi(
    m,
    'POST',
    `/leagues/${leagueId}/schedule-previews/preparations`,
    // The current app's flag: a build from an older one is refused.
    { ...(body as object), supportsRunInput: true }
  )
  if (prepared.status < 200 || prepared.status > 299) return prepared
  const { id, input, solverLimitMs } = prepared.json as {
    id: string
    input: unknown
    solverLimitMs?: number
  }
  const completed = await pageApi(
    m,
    'PUT',
    `/schedule-previews/${id}/result`,
    engine.engineResult(
      await engine.buildSchedule({ input, limitMs: solverLimitMs })
    )
  )
  return completed.status >= 200 && completed.status <= 299
    ? { ...completed, status: 201 }
    : completed
}

/**
 * Marks, in each `/mapFrame.html` document, when Google's pin map has drawn
 * its tiles and gone idle. `pinMapDocument` hears `tilesloaded` only for
 * itself, so this hooks its `window.pinMap` from the frame's first script,
 * before the map exists, and listens to the same map. A browser takes it as
 * its `beforeLoad`; it does nothing in any other document.
 */
export const PIN_MAP_WATCH = `(() => {
  if (!location.pathname.endsWith('/mapFrame.html')) return
  const watch = { tiles: false, idle: false }
  let map
  window.e2ePinMapWatch = watch
  Object.defineProperty(window, 'pinMap', {
    configurable: true,
    get: () => map,
    set: value => {
      map = value
      value.addListener('tilesloaded', () => { watch.tiles = true })
      value.addListener('idle', () => { watch.idle = true })
    }
  })
})()`

/** Whether a request comes from a map frame, or a frame inside one. */
function fromMapFrame(request: HTTPRequest): boolean {
  for (let frame = request.frame(); frame != null; frame = frame.parentFrame())
    if (frame.url().endsWith('/mapFrame.html')) return true
  return false
}

/**
 * Follows the page's map frames' requests (the page must observe its
 * network), and answers the ones still open, from frames still attached.
 */
export function openMapRequests(page: Page): () => string[] {
  const open = new Set<HTTPRequest>()
  page.on('request', request => {
    if (/^https?:/.test(request.url()) && fromMapFrame(request))
      open.add(request)
  })
  const closed = (request: HTTPRequest): void => {
    open.delete(request)
  }
  page.on('requestfinished', closed)
  page.on('requestfailed', closed)
  return () =>
    [...open]
      .filter(request => request.frame()?.detached !== true)
      .map(request => request.url())
}

/**
 * Waits until Google's pin map in the shown map frame has drawn its tiles,
 * gone idle, and has no request open, as its own events and the browser's
 * network report them. Leaving the page before then cuts off Google's
 * loader, which throws (`Could not load "onion"`, `Unable to fetch
 * configuration for mapId`) into the console.
 */
export async function pinMapSettled(
  page: Page,
  openRequests: () => string[],
  timeoutMs = 30000
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  try {
    await waitInMapFrame(
      page,
      'window.e2ePinMapWatch != null && window.e2ePinMapWatch.tiles && window.e2ePinMapWatch.idle',
      timeoutMs
    )
  } catch (error) {
    const watch = await inMapFrame<unknown>(
      page,
      'window.e2ePinMapWatch'
    ).catch(() => null)
    throw new Error(
      `Google's pin map never reported tilesloaded and idle within ${timeoutMs} ms (${
        watch == null
          ? 'no PIN_MAP_WATCH in the map frame: give it as the browser’s beforeLoad'
          : `seen: ${JSON.stringify(watch)}`
      }): ${(error as Error).message}`
    )
  }
  await eventually(
    async () => {
      const open = openRequests()
      if (open.length > 0)
        throw new Error(
          `Google's pin map was idle but its frame still had ${open.length} request(s) open after ${timeoutMs} ms: ${open.join(', ')}`
        )
    },
    Math.max(0, deadline - Date.now())
  )
}
