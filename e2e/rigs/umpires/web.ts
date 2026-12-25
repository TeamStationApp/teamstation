import type { WebSession } from '../../core/spec'
import { scriptLiteral } from '../pageScript'
import { HERO_SLUG } from '../platform/seedMasks'
import { EMBLEMS } from '../tessWeb'

/**
 * The umpire screens on the web, for the umpire specs: taps, fields, the
 * page's own API calls and what the page shows. Everything that acts goes
 * through Mason's steps (`tapOn`, `inputText`, `pressKey`,
 * `evalBrowserScript`); the page is read through the session's `web`, which
 * runs each read as one `evalBrowserScript`, so the rig works on any Mason
 * browser, a mesh browser with no puppeteer page included. A function sent
 * to the page closes over nothing and uses no `?.` or `??`: sucrase would
 * call a helper the page lacks.
 */

export type Web = Pick<WebSession, 'm' | 'web'>

/**
 * How the rig waits: one `evalBrowserScript` every 250 ms (masonPage's own
 * poll), for at most 20 s, so a wait costs at most 1 + 20000 / 250 = 81
 * Mason calls, and one when what it waits for already holds.
 */
const POLL = { pollMs: 250, timeout: 20000 }

/**
 * Runs `fn` in the page with `args` and answers its value: the one way a
 * spec reads the page beyond the helpers below. `fn` closes over nothing and
 * takes and answers JSON values.
 */
export async function evaluate<A extends unknown[], R>(
  web: Web,
  fn: (...args: A) => R,
  ...args: A
): Promise<Awaited<R>> {
  return await web.web.evaluate(fn, ...args)
}

/**
 * A golden of an umpire screen. The app tints every team, division and league
 * tile and every person's face by its id (`teamTile.ts`), and the fixture's
 * ids are new each run, so each drawn one is masked, as the Tess goldens
 * mask them (`EMBLEMS`), and so is a hero card's slug. A screen with none
 * drawn masks nothing.
 */
export function umpireGolden(...mask: Array<Record<string, unknown>>): {
  mask: Array<Record<string, unknown>>
} {
  return {
    mask: [
      ...mask,
      ...EMBLEMS,
      { css: `[data-testid="${HERO_SLUG}"]`, every: true }
    ]
  }
}

/** `value` as a literal in a script maestro-d runs on the page. */
export function literal(value: unknown): string {
  return scriptLiteral(value)
}

/** Runs `body` on the page through maestro-d; its `return` comes back as text. */
export async function script(web: Web, body: string): Promise<string> {
  const result = (await web.m.evalBrowserScript({ script: body })) as
    { data?: unknown } | undefined
  const data = result?.data
  if (data == null) return ''
  return typeof data === 'string' ? data : JSON.stringify(data)
}

/** Waits until the page's text holds `text`. */
export async function contains(
  web: Web,
  text: string,
  timeout = 20000
): Promise<void> {
  await web.web.waitFor(
    (wanted: string) => document.body.innerText.includes(wanted),
    { pollMs: POLL.pollMs, timeout },
    text
  )
}

/** Waits until `check` is true on the page. */
export async function until<A extends unknown[]>(
  web: Web,
  check: (...args: A) => boolean,
  ...args: A
): Promise<void> {
  await web.web.waitFor(check, POLL, ...args)
}

/** Waits for an element, or for it to be gone with `gone`. */
export async function element(
  web: Web,
  css: string,
  gone = false
): Promise<void> {
  await until(
    web,
    (selector: string, hidden: boolean) =>
      (document.querySelector(selector) === null) === hidden,
    css,
    gone
  )
}

/** Whether an element is on the page now. */
export async function present(web: Web, css: string): Promise<boolean> {
  return await web.web.evaluate(
    (selector: string) => document.querySelector(selector) !== null,
    css
  )
}

/** An element's attribute, or null. */
export async function attribute(
  web: Web,
  css: string,
  name: string
): Promise<string | null> {
  return await web.web.evaluate(
    (selector: string, attr: string) => {
      const node = document.querySelector(selector)
      return node === null ? null : node.getAttribute(attr)
    },
    css,
    name
  )
}

/** An element's text, or null. */
export async function textOf(web: Web, css: string): Promise<string | null> {
  return await web.web.evaluate((selector: string) => {
    const node = document.querySelector(selector)
    return node === null ? null : String(node.textContent)
  }, css)
}

/** The page's whole text. */
export async function bodyText(web: Web): Promise<string> {
  return await web.web.evaluate(() => document.body.innerText)
}

/** The page's whole text content, hidden text and all. */
export async function allText(web: Web): Promise<string> {
  return await web.web.evaluate(() => String(document.body.textContent))
}

/** The page's address now. */
export async function address(web: Web): Promise<URL> {
  return new URL(await web.web.url())
}

/**
 * Taps the control named `text` in `role`. Wide, the navigation sidebar's
 * tabs share their names with a page's own (Home, Schedule…): where both
 * are on screen, the page's is the one meant, marked and tapped by css.
 */
export async function tap(
  web: Web,
  text: string,
  role = 'button'
): Promise<void> {
  const marked = await script(
    web,
    `const label = ${literal(text)}
    const named = n => n.getAttribute('aria-label') === label || String(n.textContent).trim() === label
    const all = [...document.querySelectorAll(${literal(`[role="${role}"]`)})].filter(named)
    const inSidebar = n => n.closest('[data-testid="navigation-sidebar"]') !== null
    const own = all.find(n => !inSidebar(n) && n.getBoundingClientRect().width > 0)
    if (own === undefined || !all.some(inSidebar)) return 'none'
    own.setAttribute('data-e2e-tap', 'page')
    return 'page'`
  )
  if (marked !== 'page') {
    await web.m.tapOn({ text, role, timeout: 15000 })
    return
  }
  try {
    await web.m.tapOn({ css: '[data-e2e-tap="page"]', timeout: 15000 })
  } finally {
    await script(
      web,
      `for (const n of document.querySelectorAll('[data-e2e-tap]')) n.removeAttribute('data-e2e-tap')`
    )
  }
}

/** Taps an element by css. */
export async function tapCss(web: Web, css: string): Promise<void> {
  await web.m.tapOn({ css, timeout: 15000 })
}

/** Gives `css` the keyboard's focus, as a Tab to it would. */
export async function focus(web: Web, css: string): Promise<void> {
  await script(web, `document.querySelector(${literal(css)}).focus()`)
}

/** Scrolls `css` to the middle of its scroller. */
export async function reveal(web: Web, css: string): Promise<void> {
  await script(
    web,
    `document.querySelector(${literal(css)}).scrollIntoView({ block: 'center', inline: 'center' })`
  )
}

/**
 * Types `value` into the field labelled `label`, first emptying it with its
 * own Clear button. A covered screen keeps its fields with no pointer
 * events, so the top scene's is the one meant when there is one.
 */
export async function fill(
  web: Web,
  label: string,
  value: string
): Promise<void> {
  const bare = `[aria-label="${label}"]:is(input, textarea)`
  const top = `[data-scene-role="top"] ${bare}`
  const css = (await present(web, top)) ? top : bare
  await tapCss(web, css)
  const current = await web.web.evaluate(
    (selector: string) =>
      document.querySelector<HTMLInputElement>(selector)!.value,
    css
  )
  if (current !== '') {
    await web.m.tapOn({
      text: `Clear ${label}`,
      role: 'button',
      timeout: 10000
    })
    await until(
      web,
      (selector: string) =>
        document.querySelector<HTMLInputElement>(selector)!.value === '',
      css
    )
    await tapCss(web, css)
  }
  await web.m.inputText({ text: value, css })
  await until(
    web,
    (selector: string, wanted: string) =>
      document.querySelector<HTMLInputElement>(selector)!.value === wanted,
    css,
    value
  )
}

/**
 * Calls the API as the signed-in page, through maestro-d, and returns the
 * answer's status and JSON (null when it has none).
 */
export async function api(
  web: Web,
  method: string,
  path: string,
  body?: unknown
): Promise<{ status: number; body: any }> {
  const answer = await script(
    web,
    `const response = await fetch('/api/v1' + ${literal(path)}, {
      method: ${literal(method)},
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: ${body === undefined ? 'undefined' : literal(JSON.stringify(body))}
    })
    const text = await response.text()
    return JSON.stringify({ status: response.status, text })`
  )
  const { status, text } = JSON.parse(answer) as {
    status: number
    text: string
  }
  let json: unknown = null
  try {
    json = text === '' ? null : JSON.parse(text)
  } catch {
    json = text
  }
  return { status, body: json }
}

/** The labels of the checked checkboxes, in page order. */
export async function checkedBoxes(web: Web): Promise<string[]> {
  return await web.web.evaluate(() =>
    [
      ...document.querySelectorAll('[role="checkbox"][aria-checked="true"]')
    ].map(n => String(n.getAttribute('aria-label')))
  )
}

/** Waits for Save to have finished: disabled, and no longer busy. */
export async function saveSettled(web: Web): Promise<void> {
  await until(web, () => {
    const save = document.querySelector('[aria-label="Save"]')
    return (
      save !== null &&
      save.getAttribute('aria-disabled') === 'true' &&
      save.getAttribute('aria-busy') !== 'true'
    )
  })
}

/** Whether `shown` runs in the order of `all`, each once. */
export function inOrderOf(shown: string[], all: string[]): boolean {
  const places = shown.map(id => all.indexOf(id))
  return places.every(
    (place, i) => place >= 0 && (i === 0 || place > places[i - 1])
  )
}

/** Whether the page is no wider than its window. */
export async function fitsWidth(web: Web): Promise<boolean> {
  return await web.web.evaluate(
    () => document.documentElement.scrollWidth <= innerWidth
  )
}

/** Picks `time` (`HH:mm`, 24-hour) in the time picker `label` opens. */
export async function chooseTime(
  web: Web,
  label: string,
  time: string
): Promise<void> {
  const [hour, minute] = time.split(':').map(Number)
  await tap(web, label)
  await tap(
    web,
    `Hour ${String(hour % 12 === 0 ? 12 : hour % 12).padStart(2, '0')}`
  )
  await tap(web, `Minute ${String(minute).padStart(2, '0')}`)
  await tap(web, `Period ${hour < 12 ? 'AM' : 'PM'}`)
  await tap(web, 'Use time')
}
