/* eslint-disable @typescript-eslint/prefer-nullish-coalescing -- Code that runs in the page is serialized without the test transform's helpers, so it spells out `??` as a ternary. */
import { AssertionError } from 'node:assert'

import { expect } from 'chai'

import type { Emulation } from '../../../core/browserCdp'
import type { FixtureManifest } from '../../../core/fixtures'
import { isWaitTimeout } from '../../../core/masonPage'
import { BlockedError } from '../../../core/result'
import type {
  HarnessContext,
  StackControl,
  WebSession
} from '../../../core/spec'

/**
 * The settings screens of the `settings-league` world, opened in a browser
 * on the stack and signed in as one of its people: what the `account/settings/*`
 * and `schedule/league/teams-card` specs share. Everything that acts goes
 * through Mason's steps; the page is only read (its text, its geometry and
 * its computed styles, which no selector reaches), through the session's
 * `web`, which runs each read as one `evalBrowserScript`, so the helpers work
 * on any Mason browser, a mesh browser with no puppeteer page included. A
 * function sent to the page closes over nothing and uses no `?.` or `??`:
 * sucrase would call a helper the page lacks.
 */

export type Web = Pick<WebSession, 'm' | 'web'>

/**
 * How often a wait reads the page, in ms: a wait costs at most
 * 1 + timeout / 250 Mason calls, and one when its condition already holds.
 */
const POLL_MS = 250

/** The phone-sized window the legacy settings runs used. */
export const PHONE = { width: 402, height: 874 }
export const DESKTOP = { width: 1440, height: 900 }
/** The settings runs' page clock: two hours before the world's game evening. */
export const EVENING_CLOCK = '2027-04-10T17:00:00Z'

/** A tiny WebP, copied from `src/test/accountHarness.ts` (`accountTestPicture`). */
export const TEST_PICTURE_WEBP =
  'UklGRhwAAABXRUJQVlA4TBAAAAAvD8ADAAcQ/etf/wMR0f8A'

/** Matches `text` exactly as a maestro-d regex, metacharacters and all. */
export function literal(text: string): string {
  return text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')
}

/** Matches any text that holds `text`. */
export function containing(text: string): string {
  return `.*${literal(text)}.*`
}

export interface Opened {
  web: WebSession
  world: FixtureManifest
  ids: Record<string, string>
  nonce: string
  origin: string
}

/** The stack's control routes, or blocked: these scenarios seed through them. */
export function control(ctx: HarnessContext): StackControl {
  const found = ctx.stack.control
  if (found == null) throw new BlockedError('this stack has no control routes')
  return found
}

/**
 * Seeds `settings-league` (or uses `world`), opens a browser at `size` and
 * signs `role` in through the real password form.
 */
export async function openSettings(
  ctx: HarnessContext,
  options: {
    size?: { width: number; height: number }
    role?: string
    emulation?: Emulation
    world?: FixtureManifest
  } = {}
): Promise<Opened> {
  const world = options.world ?? (await ctx.fixture('settings-league'))
  const size = options.size ?? PHONE
  const web = await ctx.browser(size, { ...options.emulation })
  const origin = ctx.stack.origin.replace(/\/+$/, '')
  await web.m.openLink({ link: `${origin}/sign-in` })
  await ctx.signIn(options.role ?? 'admin', web.m)
  return { web, world, ids: world.ids, nonce: world.nonce, origin }
}

/** Another browser for `role` on the same world, as a second person's device. */
export async function openAs(
  ctx: HarnessContext,
  opened: Opened,
  role: string,
  size = PHONE
): Promise<WebSession> {
  const web = await ctx.browser(size)
  await web.m.openLink({ link: `${opened.origin}/sign-in` })
  await ctx.signIn(role, web.m)
  return web
}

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
 * Evaluates `source`, a script expression given as a string, in the page and
 * answers its value, null when it has none.
 */
export async function expression<T>(web: Web, source: string): Promise<T> {
  let reply: { data: string }
  try {
    reply = await web.m.evalBrowserScript({
      script: `return JSON.stringify((${source}) ?? null)`
    })
  } catch (error) {
    throw brokenRead('expression', error)
  }
  return JSON.parse(reply.data) as T
}

/**
 * A read of the page that failed, as a plain `Error` naming the helper and
 * the cause: Mason fails a step whose script throws with `COMMAND_FAILED`,
 * which `isAssertion` would count as a failed check, but a read that breaks
 * is the test breaking, as `web.evaluate` reports it.
 */
function brokenRead(helper: string, error: unknown): Error {
  return new Error(
    `${helper}: ${error instanceof Error ? error.message : String(error)}`
  )
}

/** Whether an element matches `css` now, drawn or not. */
export async function exists(web: Web, css: string): Promise<boolean> {
  return await web.web.evaluate(
    (selector: string) => document.querySelector(selector) !== null,
    css
  )
}

/**
 * Waits for the first element matching `css`: to be in the page; with
 * `visible`, to be drawn as well (a box with an area, and a `visibility`
 * that shows it); with `hidden`, to be missing or not drawn.
 */
export async function waitForCss(
  web: Web,
  css: string,
  options: { visible?: boolean; hidden?: boolean; timeout?: number } = {}
): Promise<void> {
  const state =
    options.hidden === true
      ? 'hidden'
      : options.visible === true
        ? 'visible'
        : 'present'
  await web.web.waitFor(
    (selector: string, wanted: string) => {
      const node = document.querySelector(selector)
      if (wanted === 'present') return node !== null
      let drawn = false
      if (node !== null) {
        const box = node.getBoundingClientRect()
        const { visibility } = getComputedStyle(node)
        drawn =
          box.width > 0 &&
          box.height > 0 &&
          visibility !== 'hidden' &&
          visibility !== 'collapse'
      }
      return drawn === (wanted === 'visible')
    },
    { pollMs: POLL_MS, timeout: options.timeout ?? 30000 },
    css,
    state
  )
}

/** A cookie the browser holds, as CDP's `Network.getCookies` lists it. */
export interface BrowserCookie {
  name: string
  value: string
  domain: string
  path: string
}

/** The page's cookies, HttpOnly ones included, which no script reads. */
export async function cookies(web: Web): Promise<BrowserCookie[]> {
  let reply: { data: string }
  try {
    reply = await web.m.getCookies({})
  } catch (error) {
    throw brokenRead('cookies', error)
  }
  return JSON.parse(reply.data) as BrowserCookie[]
}

/**
 * Waits until the page's visible text holds `text`, as written: a section
 * header reads in capitals (`SectionHeader` draws `title.toUpperCase()`), so
 * Account's emails are `EMAIL ADDRESSES`.
 */
export async function contains(
  web: Web,
  text: string,
  timeout = 20000
): Promise<void> {
  try {
    await web.web.waitFor(
      (wanted: string) => document.body.innerText.includes(wanted),
      { pollMs: POLL_MS, timeout },
      text
    )
  } catch (error) {
    // Only the wait running out on a page that answers is a check that failed:
    // a closed page or a broken predicate is the test breaking, as it came.
    if (!isWaitTimeout(error) || error.lastError !== undefined) throw error
    const shown = await web.web
      .evaluate(() => document.body.innerText)
      .catch(() => '')
    // Text that never showed is a check that failed, not the test breaking.
    throw new AssertionError({
      message: `"${text}" never showed: ${String(error)}\n${shown.slice(0, 2000)}`
    })
  }
}

/** Waits until the page's visible text no longer holds `text`. */
export async function gone(
  web: Web,
  text: string,
  timeout = 15000
): Promise<void> {
  await web.web.waitFor(
    (wanted: string) => !document.body.innerText.includes(wanted),
    { pollMs: POLL_MS, timeout },
    text
  )
}

/** Whether an element with this accessible label is in the page. */
export async function labelled(web: Web, label: string): Promise<boolean> {
  return await web.web.evaluate(
    (wanted: string) =>
      [...document.querySelectorAll('[aria-label]')].some(
        node => node.getAttribute('aria-label') === wanted
      ),
    label
  )
}

/**
 * Whether a button named `label` is drawn: by its `aria-label` when it has
 * one, else by its own text (the shared `Button` sets no `aria-label` unless
 * given one), the way the legacy module's `press` found buttons.
 */
export async function hasButton(
  web: Web,
  label: string,
  timeout = 10000
): Promise<boolean> {
  return await web.web
    .waitFor(
      (wanted: string) =>
        [
          ...document.querySelectorAll<HTMLElement>(
            '[role="button"]:not([aria-hidden="true"] *)'
          )
        ].some(
          node =>
            (node.hasAttribute('aria-label')
              ? node.getAttribute('aria-label')
              : node.textContent) === wanted
        ),
      { pollMs: POLL_MS, timeout },
      label
    )
    .then(
      () => true,
      () => false
    )
}

/** Opens a path of the app and waits for its text. */
export async function go(
  opened: Pick<Opened, 'origin'>,
  web: Web,
  path: string,
  text: string
): Promise<void> {
  await web.m.openLink({ link: `${opened.origin}${path}` })
  await contains(web, text)
}

/**
 * Brings the first drawn match of a label (or a leaf's own text) to the
 * middle of its scroller, as a person scrolls to it: a script Mason runs in
 * the page.
 */
export function bringToMiddle(label: string): string {
  return `const wanted = ${JSON.stringify(label)};
    const nodes = [...document.querySelectorAll('*')].filter(node =>
      node.getAttribute('aria-label') === wanted ||
      (node.childElementCount === 0 && (node.textContent || '').trim() === wanted))
    for (const node of nodes) {
      const box = node.getBoundingClientRect()
      if (box.width === 0 || box.height === 0) continue
      node.scrollIntoView({ block: 'center', inline: 'center' })
      return 'moved'
    }
    return 'missing'`
}

/**
 * Taps the control named `label`. A control the floating bar or a sticky
 * header covers is brought to the middle of its scroller first and tapped
 * again, as a person would.
 */
export async function tap(
  web: Web,
  label: string,
  role = 'button',
  timeout = 15000
): Promise<void> {
  // With a role, Mason matches the whole accessible name exactly (an
  // accessibility-tree query), never as a pattern: the label goes as it is.
  const selector = { text: label, role, timeout }
  try {
    await web.m.tapOn(selector)
  } catch (error) {
    await web.m.evalBrowserScript({ script: bringToMiddle(label) })
    await web.m.waitForAnimationToEnd().catch(() => undefined)
    await web.m.tapOn(selector).catch(() => {
      throw error
    })
  }
}

/** Scrolls until `label` is on screen. */
export async function near(web: Web, label: string): Promise<void> {
  await web.m.evalBrowserScript({ script: bringToMiddle(label) })
  await web.m.waitForAnimationToEnd().catch(() => undefined)
}

/**
 * Types `value` into the field labelled `label` on the top scene, clearing
 * what it held with the field's own Clear button first.
 */
export async function fill(
  web: Web,
  label: string,
  value: string
): Promise<void> {
  const bare = `[aria-label="${label}"]:is(input, textarea)`
  const top = `[data-scene-role="top"] ${bare}`
  const onTop = await waitForCss(web, top, { timeout: 10000 }).then(
    () => true,
    () => false
  )
  const css = onTop ? top : bare
  await web.m.tapOn({ css, timeout: 10000 })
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
    await web.web.waitFor(
      (selector: string) => {
        const input = document.querySelector<HTMLInputElement>(selector)
        return input !== null && input.value === ''
      },
      { pollMs: POLL_MS, timeout: 10000 },
      css
    )
    await web.m.tapOn({ css, timeout: 10000 })
  }
  await web.m.inputText({ text: value, css })
  await web.web.waitFor(
    (selector: string, wanted: string) => {
      const input = document.querySelector<HTMLInputElement>(selector)
      return input !== null && input.value === wanted
    },
    { pollMs: POLL_MS, timeout: 10000 },
    css,
    value
  )
}

/** `#rrggbb` as the `rgb(r, g, b)` a computed style reports. */
export function rgbOf(hex: string): string {
  return `rgb(${[1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16)).join(', ')})`
}

/** WCAG's contrast ratio between two computed `rgb(…)` colours. */
export function contrast(foreground: string, background: string): number {
  const luminance = (color: string): number => {
    const rgb = (color.match(/\d+(\.\d+)?/g) ?? []).slice(0, 3).map(value => {
      const channel = Number(value) / 255
      return channel <= 0.04045
        ? channel / 12.92
        : ((channel + 0.055) / 1.055) ** 2.4
    })
    return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722
  }
  const a = luminance(foreground)
  const b = luminance(background)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

/** The last drawn Cancel's place in its row, its text colour and its height. */
export async function cancelGeometry(web: Web): Promise<{
  delta: number
  color: string
  height: number
}> {
  return await web.web.evaluate(() => {
    const candidates = [
      ...document.querySelectorAll<HTMLElement>('[role="button"]')
    ].filter(
      node =>
        node.textContent === 'Cancel' && node.getBoundingClientRect().width > 0
    )
    const button = candidates[candidates.length - 1]
    if (button == null) throw new Error('No Cancel on screen')
    // No `??` in the page: the test transform's helper for it is not there.
    const text = (
      button.firstElementChild === null ? button : button.firstElementChild
    ) as HTMLElement
    const rect = button.getBoundingClientRect()
    const parent = (
      button.parentElement === null ? button : button.parentElement
    ).getBoundingClientRect()
    return {
      delta: Math.abs(rect.x + rect.width / 2 - parent.x - parent.width / 2),
      color: getComputedStyle(text).color,
      height: rect.height
    }
  })
}

/** The secondary Cancel's blue, and the red of one beside a destructive action. */
export const CANCEL_BLUE = 'rgb(21, 101, 192)'
export const CANCEL_RED = 'rgb(186, 26, 26)'

/**
 * The Cancel footer every settings dialog shares: centred in its row, a full
 * touch target, blue beside a destructive action and red otherwise
 * (`settingsCleanup3`'s `cancelCheck`).
 */
export async function expectCancel(
  web: Web,
  destructive: boolean
): Promise<void> {
  const result = await cancelGeometry(web)
  expect(result.delta, `Cancel centred: ${JSON.stringify(result)}`).at.most(2)
  expect(result.height, 'Cancel full touch target').at.least(48)
  expect(result.color).equals(destructive ? CANCEL_BLUE : CANCEL_RED)
}

/** Runs a statement on the stack's database (setup and read-back only). */
export async function sql(
  ctx: HarnessContext,
  text: string,
  values: unknown[] = []
): Promise<Array<Record<string, unknown>>> {
  return (await control(ctx).sql(text, values)).rows
}

/** Calls the API as the signed-in page: its status and its JSON. */
export async function api(
  web: Web,
  method: string,
  path: string,
  body?: unknown
): Promise<{ status: number; body: any }> {
  return await web.web.evaluate(
    async (verb: string, route: string, sent: string | null) => {
      const response = await fetch(`/api/v1${route}`, {
        method: verb,
        credentials: 'include',
        headers: sent === null ? {} : { 'content-type': 'application/json' },
        body: sent === null ? undefined : sent
      })
      const text = await response.text()
      return {
        status: response.status,
        body: text === '' ? null : JSON.parse(text)
      }
    },
    method,
    path,
    body === undefined ? null : JSON.stringify(body)
  )
}

/**
 * The six-digit code the app last mailed to `address` since `since`
 * (`<code> is your TeamStation sign-in code`), read from the stack's mail
 * capture. `ctx.mail` answers the first message since the attempt began, and
 * these scenarios mail one address several codes.
 */
export async function mailedCode(
  ctx: HarnessContext,
  address: string,
  since: number,
  timeoutMs = 60000
): Promise<string> {
  const until = Date.now() + timeoutMs
  for (;;) {
    const reply = (await control(ctx).mail(address, since)) as {
      messages?: Array<{ subject: string; body: string }>
    }
    const codes = (reply.messages ?? [])
      .map(message => /\b(\d{6})\b/.exec(message.subject)?.[1])
      .filter((code): code is string => code != null)
    const last = codes.at(-1)
    if (last != null) return last
    if (Date.now() > until)
      throw new Error(`No code was mailed to ${address} in ${timeoutMs} ms`)
    await new Promise(resolve => setTimeout(resolve, 1000))
  }
}

/** Clears the sign-in limits a scenario's own retries spend. */
export async function clearLimits(ctx: HarnessContext): Promise<void> {
  await control(ctx).rateLimits({
    clear: ['password', 'passwordParameters', 'emailCode']
  })
}
