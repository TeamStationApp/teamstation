import { expect } from 'chai'

import { retryWhileBusy } from '../../core/busyRetry'
import type { HarnessContext, WebSession } from '../../core/spec'
import type { Page } from '../../core/web'
import { clearSignInLimits } from '../coach/coachApp'
import { scriptLiteral } from '../pageScript'

/**
 * The web steps the head coach and restored team page specs share, the
 * legacy refinements rig's (`e2e/rigs/refinementsMaestro.ts`) on a page the
 * runner opens: every step on the page goes through maestro-d, and the page
 * itself is only read.
 */

export interface WebPage {
  session: WebSession
  m: any
  page: Page
  origin: string
  /** Opens `path` on the stack's web app. */
  visit: (path: string) => Promise<void>
}

/**
 * A browser of `size` on the stack, signed in as `role` when one is named.
 * The page sees no requests or responses (`waitForResponse`,
 * `waitForNetworkIdle`, `page.on('request')`) unless `emulation` asks for
 * `observeNetwork`.
 */
export async function openWeb(
  ctx: HarnessContext,
  size: { width: number; height: number },
  role?: string,
  emulation?: Parameters<HarnessContext['browser']>[1]
): Promise<WebPage> {
  const origin = ctx.stack.origin.replace(/\/+$/, '')
  if (role != null) await clearSignInLimits(ctx)
  const session = await ctx.browser(size, emulation)
  const { m, page } = session
  const web: WebPage = {
    session,
    m,
    page,
    origin,
    visit: async path => {
      await m.openLink({ link: origin + path })
    }
  }
  if (role != null) {
    await web.visit('/sign-in')
    await ctx.signIn(role, m)
  }
  return web
}

/**
 * Waits for `text` on the page as shown: `innerText`, so a hidden tab pane
 * or a scene behind the top one does not count.
 */
export async function contains(
  page: Page,
  text: string,
  timeout = 30000
): Promise<void> {
  await page
    .waitForFunction(
      (wanted: string) => document.body.innerText.includes(wanted),
      { timeout },
      text
    )
    .catch(async (error: unknown) => {
      console.error(
        'Missing text',
        text,
        await page.evaluate(() => document.body.innerText)
      )
      throw error
    })
}

/** `text` is nowhere in the page's text, shown or not. */
export async function absent(page: Page, text: string): Promise<void> {
  expect(
    await page.evaluate(() => document.body.textContent),
    `"${text}" is on the page`
  ).not.includes(text)
}

/** Waits for the page's finite animations (a sheet, a switch) to finish. */
export async function settled(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await Promise.all(
      document
        .getAnimations()
        .filter(
          animation =>
            animation.playState === 'running' &&
            Number.isFinite(
              animation.effect === null
                ? 0
                : animation.effect.getTiming().iterations
            )
        )
        .map(async animation => await animation.finished.catch(() => undefined))
    )
  })
}

/** The script that marks the page's own control named `label`, not the sidebar's. */
function markPageControl(label: string, kind: string): string {
  return `
    const label = ${scriptLiteral(label)}
    const named = n =>
      n.getAttribute('aria-label') === label ||
      String(n.textContent).trim() === label
    const all = [...document.querySelectorAll('[role="${kind}"]')].filter(named)
    const inSidebar = n => n.closest('[data-testid="navigation-sidebar"]') != null
    const own = all.find(n => !inSidebar(n) && n.getBoundingClientRect().width > 0)
    if (own != null && all.some(inSidebar)) own.setAttribute('data-e2e-tap', 'page')
    return true`
}

const UNMARK = `
  for (const n of document.querySelectorAll('[data-e2e-tap]')) n.removeAttribute('data-e2e-tap')
  return true`

/**
 * Taps the control `text` names. Wide, the navigation sidebar's tabs share
 * their names with a page's own (Home, Videos, Schedule…): where both are on
 * screen, the page's is the one meant.
 */
export async function tap(
  web: WebPage,
  text: string,
  role = 'button'
): Promise<void> {
  await web.m.evalBrowserScript({ script: markPageControl(text, role) })
  const marked = (await web.page.$('[data-e2e-tap="page"]')) != null
  try {
    await web.m.tapOn(
      marked
        ? { css: '[data-e2e-tap="page"]', timeout: 15000 }
        : { text, role, timeout: 15000 }
    )
  } finally {
    if (marked) await web.m.evalBrowserScript({ script: UNMARK })
  }
}

/**
 * Types `value` into the field labelled `label` on the top scene, clearing
 * what it held first with its own Clear button.
 */
export async function fill(
  web: WebPage,
  label: string,
  value: string
): Promise<void> {
  const { m, page } = web
  const bare = `[aria-label="${label}"]:is(input, textarea)`
  const top = `[data-scene-role="top"] ${bare}`
  // A covered screen keeps its fields in the DOM with pointer-events: none;
  // the top scene is the one a tap can reach.
  const onTop = await page
    .waitForSelector(top, { timeout: 10000 })
    .then(() => true)
    .catch(() => false)
  const selector = onTop ? top : bare
  await m.tapOn({ css: selector, timeout: 10000 })
  const current = await page.$eval(
    selector,
    node => (node as HTMLInputElement).value
  )
  if (current !== '') {
    await m.tapOn({ text: `Clear ${label}`, role: 'button', timeout: 10000 })
    await page.waitForFunction(
      (css: string) => {
        const input = document.querySelector<HTMLInputElement>(css)
        return input !== null && input.value === ''
      },
      {},
      selector
    )
    await m.tapOn({ css: selector, timeout: 10000 })
  }
  await m.inputText({ text: value, css: selector })
  await page.waitForFunction(
    (css: string, wanted: string) => {
      const input = document.querySelector<HTMLInputElement>(css)
      return input !== null && input.value === wanted
    },
    { timeout: 10000 },
    selector,
    value
  )
}

/** The JSON of `path` on the stack's API, as `token`'s holder. */
export async function apiAs(
  origin: string,
  token: string,
  method: string,
  path: string,
  body?: unknown
): Promise<{ status: number; text: string; json: () => any }> {
  const response = await fetch(`${origin}/api/v1${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' })
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  })
  const text = await response.text()
  return {
    status: response.status,
    text,
    json: () => (text === '' ? null : JSON.parse(text))
  }
}

/** `account`'s session token on the stack, signed in with its password. */
export async function tokenOf(
  origin: string,
  account: { email: string; password: string }
): Promise<string> {
  const { signInTestAccount } =
    await import('../../../src/test/passwordFixtures')
  // Parallel scenarios can find the stack's password hashing busy.
  return await retryWhileBusy(
    `signing ${account.email} in`,
    async () => await signInTestAccount(`${origin}/api/v1`, account)
  )
}
