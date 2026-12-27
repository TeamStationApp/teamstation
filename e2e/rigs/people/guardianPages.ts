import { appendFileSync } from 'node:fs'

import { expect } from 'chai'

import type { FixtureAccount, FixtureManifest } from '../../core/fixtures'
import { isWaitTimeout } from '../../core/masonPage'
import { BlockedError } from '../../core/result'
import type { HarnessContext, StackControl, WebSession } from '../../core/spec'
import { waitForCss } from '../../core/webReads'
import { teamHeroRests } from '../app/heroPage'
import { centreButtonScript } from './guardianPagesLogic'

/**
 * The drivers the specs on the `guardians` world share (`people/roles/*`,
 * `people/players/team-player`, `people/guardians/requests`,
 * `people/visibility/non-member`, `app-shell/home/cards`): signing a role
 * in on a phone-sized browser, the API as a person, the stack's own SQL for
 * setup and read-back, and the reads and taps the legacy module made.
 *
 * Every act on a page is a Mason step, and every read goes through the
 * session's `web`, which only reads. Code a page runs (inside `waitFor` and
 * `evaluate`) closes over nothing and uses no `??` or `?.`: Sucrase compiles
 * them to helpers the page does not have.
 */

/** The viewport the legacy module took every screenshot at. */
export const PHONE = { width: 390, height: 844 }
/** A narrow phone, where the team card's column must still fit. */
export const NARROW = { width: 320, height: 844 }

/** The stack's origin, without a trailing slash. */
export function originOf(ctx: HarnessContext): string {
  return ctx.stack.origin.replace(/\/+$/, '')
}

/** The stack's control routes, which these scenarios seed and read through. */
export function controlOf(ctx: HarnessContext): StackControl {
  const control = ctx.stack.control
  if (control == null)
    throw new BlockedError(
      'this stack has no control routes to seed the guardians world through'
    )
  return control
}

/** The `guardians` world, seeded for this scenario alone. */
export async function guardiansWorld(
  ctx: HarnessContext
): Promise<FixtureManifest> {
  return await ctx.fixture('guardians')
}

/** Runs a setup or read-back statement on the stack's own database. */
export async function sqlRows(
  ctx: HarnessContext,
  text: string,
  values: unknown[] = []
): Promise<Array<Record<string, unknown>>> {
  return (await controlOf(ctx).sql(text, values)).rows
}

/**
 * Clears the stack's sign-in limits: every scenario here signs several
 * people in from one address.
 */
export async function clearSignInLimits(ctx: HarnessContext): Promise<void> {
  await controlOf(ctx).rateLimits({
    clear: ['password', 'passwordParameters', 'emailCode']
  })
}

/**
 * A signed-out browser at `size`, on the app's Home. With `observeNetwork`
 * its page sees the requests and responses it makes (`page.on('request')`,
 * `page.on('response')`): without it, puppeteer subscribes to none, and a
 * list of them stays empty whatever the page asks.
 */
export async function signedOut(
  ctx: HarnessContext,
  size = PHONE,
  observeNetwork = false
): Promise<WebSession> {
  const session = await ctx.browser(size, { observeNetwork })
  await session.m.openLink({ link: `${originOf(ctx)}/` })
  await settle(session)
  return session
}

/**
 * A browser at `size` signed in as `role` through the password form. With
 * `observeNetwork`, as `signedOut`.
 */
export async function signedIn(
  ctx: HarnessContext,
  role: string,
  size = PHONE,
  observeNetwork = false
): Promise<WebSession> {
  await clearSignInLimits(ctx)
  const session = await ctx.browser(size, { observeNetwork })
  await session.m.openLink({ link: `${originOf(ctx)}/sign-in` })
  await ctx.signIn(role, session.m)
  await settle(session)
  return session
}

/** Opens `path` on the stack in this session, and waits for it to settle. */
export async function visit(
  ctx: HarnessContext,
  session: WebSession,
  path: string
): Promise<void> {
  await session.m.openLink({ link: `${originOf(ctx)}${path}` })
  await settle(session)
}

export interface Answer {
  status: number
  body: any
}

export type Call = (
  method: string,
  path: string,
  body?: unknown
) => Promise<Answer>

/**
 * The stack's API as `account` (or nobody, for `null`), signed in with its
 * password as the app does. Every call is a line of `api.log` in the run
 * directory: the method, path, who and the status, never a token.
 */
export async function apiAs(
  ctx: HarnessContext,
  account: FixtureAccount | null
): Promise<Call> {
  const api = `${originOf(ctx)}/api/v1`
  let token: string | null = null
  if (account != null) {
    await clearSignInLimits(ctx)
    const { signInTestAccount } =
      await import('../../../src/test/passwordFixtures')
    token = await signInTestAccount(api, account)
  }
  const who = account == null ? 'nobody signed in' : account.displayName
  return async (method, path, body) => {
    const response = await fetch(`${api}${path}`, {
      method,
      headers: {
        ...(token == null ? {} : { authorization: `Bearer ${token}` }),
        ...(body === undefined ? {} : { 'content-type': 'application/json' })
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    }).catch((error: unknown) =>
      expect.fail(`${method} ${path} as ${who} got no answer: ${String(error)}`)
    )
    const type = response.headers.get('content-type') ?? ''
    let parsed: unknown
    if (type.includes('json')) {
      const text = await response.text()
      try {
        parsed = text === '' ? undefined : JSON.parse(text)
      } catch {
        expect.fail(
          `${method} ${path} as ${who} answered no JSON: ${text.slice(0, 80)}`
        )
      }
    } else {
      // A still, after its redirect: its bytes are not the answer.
      await response.arrayBuffer()
    }
    appendFileSync(
      ctx.artifact('api.log'),
      `$ ${method} /api/v1${path} as ${who} → ${response.status}\n`
    )
    return { status: response.status, body: parsed }
  }
}

/** Waits for `text` as the page shows it (`innerText`: not a hidden pane). */
export async function shown(
  session: WebSession,
  text: string,
  timeout = 20000
): Promise<void> {
  await session.web.waitFor(
    (words: string) => document.body.innerText.includes(words),
    { timeout },
    text
  )
}

/** The whole page's text, hidden panes and covered screens included. */
export async function bodyText(session: WebSession): Promise<string> {
  return (await session.web.evaluate(() => document.body.textContent)) ?? ''
}

/** The text of the screen on top: a covered one keeps its text in the DOM. */
export async function topText(session: WebSession): Promise<string> {
  return (
    (await session.web.evaluate(() => {
      const top = document.querySelector('[data-scene-role="top"]')
      // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- Sucrase would compile `??` to a helper the page does not have.
      return (top === null ? document.body : top).textContent
    })) ?? ''
  )
}

/** The page's path and query, as the address bar has them. */
export async function where(session: WebSession): Promise<URL> {
  return new URL(await session.web.url())
}

/**
 * Whether `wait` came true: false once it runs out on a page that answers.
 * One whose last read threw is the test breaking, and is thrown.
 */
async function cameTrue(wait: Promise<unknown>): Promise<boolean> {
  try {
    await wait
    return true
  } catch (error) {
    if (isWaitTimeout(error) && error.lastError === undefined) return false
    throw error
  }
}

/** The rig's own pause, which a test replaces. */
export const timing = {
  sleep: async (ms: number): Promise<void> => {
    await new Promise<void>(resolve => setTimeout(resolve, ms))
  }
}

/**
 * Waits until nothing says Loading, for 20 s at most, then gives the page
 * 750 ms to draw what its last answers brought.
 */
export async function settle(session: WebSession): Promise<void> {
  await cameTrue(
    session.web.waitFor(
      () => {
        const text = document.body.textContent
        // eslint-disable-next-line @typescript-eslint/prefer-optional-chain -- Sucrase would compile `?.` to a helper the page does not have.
        return text === null || !text.includes('Loading')
      },
      { timeout: 20000 }
    )
  )
  await timing.sleep(750)
}

/** Waits for the address bar's path to be `path`. */
export async function atPath(
  session: WebSession,
  path: string,
  timeout = 20000
): Promise<void> {
  await session.web.waitFor(
    (wanted: string) => location.pathname === wanted,
    { timeout },
    path
  )
}

/**
 * Taps the control whose accessible name is exactly `text`. With a role,
 * maestro-d matches the name exactly and never as a pattern, so the text
 * goes as it is.
 */
export async function tap(
  session: WebSession,
  text: string,
  role = 'button'
): Promise<void> {
  await session.m.tapOn({ text, role, timeout: 15000 })
}

/**
 * Taps a tab of the screen on top: a covered screen keeps its own tabs, and
 * the bottom bar's tabs (Home, Videos, Schedule, ...) share their names.
 * maestro-d's web driver has no `childOf` (it warns and drops it) and a
 * `css` selector outranks `text`, so the tab is picked here, by its index
 * among the top scene's tabs, once a screen just pushed has become the top
 * one (while it slides in its scene is "incoming").
 */
export async function topTab(session: WebSession, name: string): Promise<void> {
  const css = '[data-scene-role="top"] [role="tab"]'
  const { index } = (await session.web.waitFor(
    (selector: string, wanted: string) => {
      const index = [...document.querySelectorAll(selector)].findIndex(
        node =>
          node.getAttribute('aria-label') === wanted ||
          String(node.textContent).trim() === wanted
      )
      return index < 0 ? false : { index }
    },
    { timeout: 15000 },
    css,
    name
  )) as { index: number }
  await session.m.tapOn({ css, index, timeout: 15000 })
  await settle(session)
}

/** Scrolls the element `css` names to the middle of the screen. */
export async function scrollTo(
  session: WebSession,
  css: string
): Promise<void> {
  await session.m.scrollUntilVisible({
    element: { css },
    centerElement: true,
    timeout: 15000
  })
  await settle(session)
}

/**
 * Taps a button by its text once it is scrolled to the middle of the
 * window, clear of the floating bottom bar, which otherwise covers the last
 * button of a long form. maestro-d's web driver ignores
 * `scrollUntilVisible`'s `centerElement` (it stops once the button is
 * anywhere in the window, under the bar too), so the page scrolls it to the
 * middle itself, as the legacy `scrollIntoView({ block: 'center' })` did.
 */
export async function scrollTap(
  session: WebSession,
  text: string
): Promise<void> {
  await session.m.scrollUntilVisible({
    element: { text, role: 'button' },
    timeout: 15000
  })
  await session.m.evalBrowserScript({ script: centreButtonScript(text) })
  await session.m.waitForAnimationToEnd()
  await tap(session, text)
}

/**
 * Types `value` into the field labelled `label` on the top screen,
 * clearing what it held first with the field's own clear button.
 */
export async function fill(
  session: WebSession,
  label: string,
  value: string
): Promise<void> {
  const bare = `[aria-label="${label}"]:is(input, textarea)`
  const top = `[data-scene-role="top"] ${bare}`
  const onTop = await cameTrue(waitForCss(session, top, { timeout: 10000 }))
  const css = onTop ? top : bare
  await session.m.tapOn({ css, timeout: 10000 })
  const held = await session.web.evaluate((selector: string) => {
    const input = document.querySelector<HTMLInputElement>(selector)
    if (input === null) throw new Error(`No field at ${selector}`)
    return input.value
  }, css)
  if (held !== '') {
    await tap(session, `Clear ${label}`)
    await session.m.tapOn({ css, timeout: 10000 })
  }
  await session.m.inputText({ text: value, css })
  await session.web.waitFor(
    (selector: string, wanted: string) => {
      const input = document.querySelector<HTMLInputElement>(selector)
      return input !== null && input.value === wanted
    },
    { timeout: 10000 },
    css,
    value
  )
}

/** The Player screen's tab labels, in order. */
export async function tabNames(session: WebSession): Promise<string[]> {
  return (
    await session.web.evaluate(() =>
      [
        ...document.querySelectorAll(
          '[aria-label="Player sections"] [role="tab"]'
        )
      ].map(node => node.textContent)
    )
  ).map(name => name ?? '')
}

/** Every button's text on the screen on top, top to bottom. */
export async function topButtons(session: WebSession): Promise<string[]> {
  return (
    await session.web.evaluate(() => {
      const top = document.querySelector('[data-scene-role="top"]')
      // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- Sucrase would compile `??` to a helper the page does not have.
      const root = top === null ? document : top
      return [...root.querySelectorAll('[role="button"]')].map(
        node => node.textContent
      )
    })
  ).map(text => text ?? '')
}

/**
 * What each row of a person's roles at `level` offers: its toggle (`On`,
 * `Off`) or, with none, its status (`Yes`, `—`, `Following`).
 */
export async function heldRows(
  session: WebSession,
  level: string
): Promise<Record<string, string>> {
  return await session.web.evaluate((at: string) => {
    const rows = [...document.querySelectorAll(`[data-testid^="role-${at}-"]`)]
    return Object.fromEntries(
      rows.map(row => {
        const id = row.getAttribute('data-testid')
        const toggle = row.querySelector('[role="switch"]')
        const label = row.children.length > 1 ? row.children[1] : null
        const shownAs =
          toggle !== null
            ? toggle.getAttribute('aria-checked') === 'true'
              ? 'On'
              : 'Off'
            : label === null
              ? ''
              : label.textContent
        /* eslint-disable @typescript-eslint/prefer-nullish-coalescing -- Sucrase would compile `??` to a helper the page does not have. */
        return [
          (id === null ? '' : id).slice(`role-${at}-`.length),
          shownAs === null ? '' : shownAs
        ]
        /* eslint-enable @typescript-eslint/prefer-nullish-coalescing */
      })
    )
  }, level)
}

/** Waits until the switch in the role row `testId` reads on. */
export async function switchedOn(
  session: WebSession,
  testId: string
): Promise<void> {
  await session.web.waitFor(
    (id: string) => {
      const row = document.querySelector(`[data-testid="${id}"]`)
      return (
        row !== null &&
        row.querySelector('[role="switch"][aria-checked="true"]') !== null
      )
    },
    { timeout: 15000 },
    testId
  )
}

/**
 * Presses the switch of one role's row, scrolled clear of the bottom bar.
 * Taking a role away asks first, and this confirms it.
 */
export async function pressRole(
  session: WebSession,
  level: string,
  role: string
): Promise<void> {
  const css = `[data-testid="role-${level}-${role}"] [role="switch"]`
  await scrollTo(session, css)
  const removing = await session.web.evaluate((selector: string) => {
    const toggle = document.querySelector(selector)
    if (toggle === null) throw new Error(`No switch at ${selector}`)
    return toggle.getAttribute('aria-checked') === 'true'
  }, css)
  await session.m.tapOn({ css, timeout: 15000 })
  if (removing)
    await session.m.tapOn({
      css: '[aria-label="Confirm removal"]',
      timeout: 15000
    })
}

export interface CardColumn {
  parts: string[]
  overlaps: string[]
  brokenWords: string[]
}

/**
 * The team card's controls at `size`: what they hold, in the page's order;
 * which of those, and the team's name, overlap; and which words of the name
 * are broken across lines. The session is left at `size`, and is resized only
 * when its page is another size.
 */
export async function cardColumn(
  session: WebSession,
  size: { width: number; height: number },
  teamName: string
): Promise<CardColumn> {
  const drawn = await session.web.evaluate(() => ({
    width: innerWidth,
    height: innerHeight
  }))
  if (drawn.width !== size.width || drawn.height !== size.height)
    await session.resize(size)
  await settle(session)
  await teamHeroRests(session)
  return await session.web.evaluate((team: string) => {
    // The card on top: a covered screen keeps its own card in the DOM. The
    // name sits beside the column, or below it on a narrow card.
    const top = document.querySelector('[data-scene-role="top"]')
    // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- Sucrase would compile `??` to a helper the page does not have.
    const scene = top === null ? document : top
    const end = scene.querySelector('[data-testid="team-card-end"]')
    if (end === null) throw new Error('No team card column')
    const words = scene.querySelector('[data-testid="team-hero-words"]')
    const name = [
      // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- Sucrase would compile `??` to a helper the page does not have.
      ...(words === null ? scene : words).querySelectorAll('div')
    ].find(node => node.children.length === 0 && node.textContent === team)
    if (name === undefined) throw new Error('No team name')
    // Each pill's own box, and the gear's disc: the box around a pill may be
    // empty or reach over the name, and the gear's target lies over a pill.
    const pieces = [
      ...end.querySelectorAll(
        '[data-testid="settings-pill-badge"], [role="button"]'
      )
    ]
    const boxes = [
      { label: 'name', rect: name.getBoundingClientRect() },
      ...pieces.map(piece => {
        const gear = piece.closest('[data-testid="team-card-gear"]') !== null
        return {
          label: String(piece.textContent),
          rect: (gear ? piece.children[0] : piece).getBoundingClientRect()
        }
      })
    ]
    const overlaps: string[] = []
    boxes.forEach((a, i) => {
      for (const b of boxes.slice(i + 1)) {
        const x =
          Math.min(a.rect.right, b.rect.right) -
          Math.max(a.rect.left, b.rect.left)
        const y =
          Math.min(a.rect.bottom, b.rect.bottom) -
          Math.max(a.rect.top, b.rect.top)
        if (x > 0 && y > 0) overlaps.push(`${a.label} / ${b.label}`)
      }
    })
    const text = name.firstChild
    const brokenWords: string[] = []
    if (text !== null) {
      let at = 0
      for (const word of team.split(' ')) {
        const range = document.createRange()
        range.setStart(text, at)
        range.setEnd(text, at + word.length)
        if (range.getClientRects().length > 1) brokenWords.push(word)
        at += word.length + 1
      }
    }
    return {
      parts: boxes.slice(1).map(box => box.label),
      overlaps,
      brokenWords
    }
  }, teamName)
}

/**
 * Taps the first element `css` names whose centre a tap really reaches: a
 * pane mounted hidden beside it holds the same element, with no pointer
 * events. Which one is read off the page; maestro-d taps it.
 */
export async function tapReachable(
  session: WebSession,
  css: string
): Promise<void> {
  await scrollTo(session, css)
  const index = await session.web.evaluate((selector: string) => {
    const nodes = [...document.querySelectorAll(selector)]
    return nodes.findIndex(node => {
      const rect = node.getBoundingClientRect()
      const hit = document.elementFromPoint(
        rect.left + rect.width / 2,
        rect.top + rect.height / 2
      )
      return hit !== null && node.contains(hit)
    })
  }, css)
  if (index < 0) expect.fail(`Nothing a tap reaches at ${css}`)
  await session.m.tapOn({ css, index, timeout: 15000 })
}

/** Stills drawn on the screen on top that have loaded, by their paths. */
export async function loadedStills(session: WebSession): Promise<string[]> {
  return await session.web.evaluate(() =>
    [
      ...document.querySelectorAll<HTMLImageElement>(
        '[data-scene-role="top"] img'
      )
    ]
      .filter(
        image =>
          image.src.includes('/stills/') &&
          image.complete &&
          image.naturalWidth > 0
      )
      .map(image => new URL(image.src).pathname)
  )
}

/** Waits until at least `count` stills anywhere on the page have loaded. */
export async function stillsLoaded(
  session: WebSession,
  count: number
): Promise<void> {
  await session.web.waitFor(
    (least: number) =>
      [...document.querySelectorAll('img')].filter(
        image =>
          image.src.includes('/stills/') &&
          image.complete &&
          image.naturalWidth > 0
      ).length >= least,
    { timeout: 20000 },
    count
  )
}

/** Blocks a scenario whose stills the world could not keep on this stack. */
export function needStills(world: FixtureManifest): void {
  if (world.ids.stillsKept === '0')
    throw new BlockedError(
      'this stack has no Space the guardians world could keep its stills in'
    )
}
