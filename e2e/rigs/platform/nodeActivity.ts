import { expect } from 'chai'

import {
  initialsOf,
  personInitialsOf
} from '../../../src/app/components/initials'
import type {
  FixtureAccount,
  FixtureManifest
} from '../../../src/server/dev/fixtures/accounts'
import { eventually } from '../../core/readback'
import { BlockedError } from '../../core/result'
import type { HarnessContext, WebSession } from '../../core/spec'
import type { GoldenOptions } from '../../core/visual'
import { scriptLiteral } from '../pageScript'
import { SEED_VARYING, seedGolden } from './seedMasks'

/**
 * Node administration's User Management on the web: its navigation, as
 * Mason taps, scrolls and typing, the page read through the session's
 * `web`, and the node's activity read through the API as the people it seeds.
 */

/** A label as a quoted CSS attribute value: backslashes and quotes escaped. */
export const cssString = (label: string): string =>
  `"${label.replace(/[\\"]/g, '\\$&')}"`
export const byLabel = (label: string): string =>
  `[aria-label=${cssString(label)}]`
export const byLabelStart = (label: string): string =>
  `[aria-label^=${cssString(label)}]`

/** A maestro-d text selector that matches `text` and nothing longer. */
export function exactly(text: string): string {
  return text.replace(/[\]\\^]/g, '\\$&').replace(/[.*+?${}()|[]/g, '[$&]')
}

/** A maestro-d text selector for any text that holds `text`. */
export function holding(text: string): string {
  return `.*${exactly(text)}.*`
}

/** Opens a path of the stack's web app. */
export async function openPath(
  ctx: HarnessContext,
  web: WebSession,
  path: string
): Promise<void> {
  await web.m.openLink({ link: `${ctx.stack.origin}${path}` })
}

/** A browser of `size` with `role` signed in through the password form. */
export async function signedInBrowser(
  ctx: HarnessContext,
  role: string,
  size: { width: number; height: number },
  emulation?: Parameters<HarnessContext['browser']>[1]
): Promise<WebSession> {
  const web = await ctx.browser(size, emulation)
  await openPath(ctx, web, '/sign-in')
  await ctx.signIn(role)
  return web
}

/** Where the page is: its path and query. */
export async function location(
  web: WebSession
): Promise<{ pathname: string; search: string }> {
  return await web.web.evaluate(() => ({
    pathname: window.location.pathname,
    search: window.location.search
  }))
}

/** Waits for the page's location to pass `check`. */
export async function waitForLocation(
  web: WebSession,
  check: (at: { pathname: string; search: string }) => boolean,
  what: string,
  timeoutMs = 20_000
): Promise<void> {
  await eventually(async () => {
    const at = await location(web)
    expect(check(at), `${what} (at ${at.pathname}${at.search})`).equals(true)
  }, timeoutMs)
}

/** The text the page shows, as a person reads it. */
export async function bodyText(web: WebSession): Promise<string> {
  return await web.web.evaluate(() => document.body.innerText)
}

/** Waits until the page shows `text`. */
export async function waitForText(
  web: WebSession,
  text: string,
  timeoutMs = 30_000
): Promise<void> {
  await eventually(async () => {
    expect(await bodyText(web)).includes(text)
  }, timeoutMs)
}

/** Waits until an element matching `css` is on the page. */
export async function waitForCss(
  web: WebSession,
  css: string,
  timeoutMs = 30_000
): Promise<void> {
  await eventually(async () => {
    const found = await web.web.evaluate(
      (selector: string) => document.querySelector(selector) != null,
      css
    )
    expect(found, `${css} is on the page`).equals(true)
  }, timeoutMs)
}

/**
 * Taps the element the page script `find` returns (as `found`), once it is
 * in the middle of the window. The script marks it, and maestro-d taps the
 * mark.
 */
async function tapFound(
  web: WebSession,
  find: string,
  what: string
): Promise<void> {
  // The mark is set on the element found then; a screen that draws it again
  // drops the mark, so a tap that misses marks it afresh, three times.
  for (let attempt = 1; ; attempt++) {
    const mark = `e2e-${Math.random().toString(36).slice(2, 10)}`
    await eventually(async () => {
      // maestro-d answers with the script's value as a string in `data`:
      // only "true" means the element was there and is marked.
      const reply = (await web.m.evalBrowserScript({
        script: `const found = (() => { ${find} })()
          if (found == null) return false
          found.scrollIntoView({ block: 'center' })
          found.setAttribute('data-e2e-tap', ${scriptLiteral(mark)})
          return true`
      })) as { data?: unknown } | undefined
      expect(String(reply?.data), `${what} is on the page`).equals('true')
    }, 20_000)
    try {
      await web.m.tapOn({ css: `[data-e2e-tap="${mark}"]`, timeout: 5_000 })
      return
    } catch (error) {
      if (attempt >= 3) throw error
    }
  }
}

/**
 * Taps the button named `name` by its label or its text, the page's own
 * before the navigation sidebar's, which shares some names. Given several
 * names, the button may have any one of them, each matched whole: one whose
 * label the app changes with its state.
 */
export async function tapNamed(
  web: WebSession,
  name: string | readonly string[]
): Promise<void> {
  const names = typeof name === 'string' ? [name] : [...name]
  await tapFound(
    web,
    `const names = ${scriptLiteral(names)}
      const all = [...document.querySelectorAll('[role="button"], [role="tab"], button')]
        .filter(n => names.includes(n.getAttribute('aria-label')) ||
          names.includes(String(n.textContent).trim()))
      const own = all.filter(n => n.closest('[data-testid="navigation-sidebar"]') == null)
      return own.length > 0 ? own[own.length - 1] : all[0]`,
    names.join(' or ')
  )
}

/** Taps the button whose text starts with `text`, outside the sidebar. */
export async function tapButtonStarting(
  web: WebSession,
  text: string
): Promise<void> {
  await tapFound(
    web,
    `return [...document.querySelectorAll('[role="button"]')].find(n =>
        n.closest('[data-testid="navigation-sidebar"]') == null &&
        String(n.textContent).startsWith(${scriptLiteral(text)}))`,
    text
  )
}

/** Types `value` into the field labelled `label`, replacing what it held. */
export async function fillField(
  web: WebSession,
  label: string,
  value: string
): Promise<void> {
  const css = `input${byLabel(label)}, textarea${byLabel(label)}`
  await web.m.evalBrowserScript({
    script: `const field = document.querySelector(${scriptLiteral(css)})
      if (field != null) field.scrollIntoView({ block: 'center' })
      return true`
  })
  await web.m.tapOn({ css, timeout: 15_000 })
  const held = await web.web.evaluate(
    // No ?? or ?. in the page: sucrase turns them into helpers it lacks.
    (selector: string) => {
      const field = document.querySelector<HTMLInputElement>(selector)
      return field === null ? 0 : field.value.length
    },
    css
  )
  if (held > 0) await web.m.eraseText({ characters: held + 5 })
  await web.m.inputText({ text: value })
}

/** The labels of the drawn rows whose label starts with `prefix`. */
export async function drawnLabels(
  web: WebSession,
  prefix: string
): Promise<string[]> {
  return await web.web.evaluate(
    (css: string) =>
      [...document.querySelectorAll(css)].map(node =>
        String(node.getAttribute('aria-label'))
      ),
    byLabelStart(prefix)
  )
}

/** Waits for a row labelled `prefix…` and returns the drawn labels. */
export async function waitForRows(
  web: WebSession,
  prefix: string
): Promise<string[]> {
  let rows: string[] = []
  await eventually(async () => {
    rows = await drawnLabels(web, prefix)
    expect(rows.length, `rows labelled ${prefix}`).greaterThan(0)
  }, 30_000)
  return rows
}

/** Scrolls every scrolling element, and the window, to its end. */
export async function scrollToEnd(web: WebSession): Promise<void> {
  await web.m.evalBrowserScript({
    script: `const scrollers = [document.scrollingElement,
        ...document.querySelectorAll('*')].filter(node =>
        node instanceof HTMLElement &&
        node.scrollHeight > node.clientHeight + 4 &&
        getComputedStyle(node).overflowY !== 'visible')
      for (const node of scrollers) node.scrollTop = node.scrollHeight
      window.scrollTo(0, document.body.scrollHeight)
      return true`
  })
}

/** Scrolls to the end until `done` holds, at most `tries` times. */
export async function scrollUntil(
  web: WebSession,
  done: () => Promise<boolean>,
  what: string,
  tries = 80
): Promise<void> {
  for (let i = 0; i < tries; i++) {
    if (await done()) return
    await scrollToEnd(web)
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  if (await done()) return
  throw new Error(`The list never reached ${what}`)
}

/**
 * Whether the screen's title has handed up into the header: drawn, shown,
 * and at the top of the window.
 */
export async function titleInHeader(
  web: WebSession,
  title: string
): Promise<boolean> {
  return await web.web.evaluate((text: string) => {
    return [...document.querySelectorAll<HTMLElement>('div')].some(node => {
      if (node.textContent !== text) return false
      const box = node.getBoundingClientRect()
      let shown: HTMLElement | null = node
      while (shown != null) {
        if (Number(getComputedStyle(shown).opacity) < 0.5) return false
        shown = shown.parentElement
      }
      return box.top >= 0 && box.bottom < 90 && box.height > 0
    })
  }, title)
}

/**
 * The ids of every login the page has read from the API, in order, from its
 * browser's network log: open it with `observeNetwork: 'bodies'`. A page of
 * logins still on its way is not in it.
 */
export async function loginsRead({
  network
}: Pick<WebSession, 'network'>): Promise<string[]> {
  const sent = await network.exchanges(
    { url: '/api/v1/node/logins' },
    { need: 'body' }
  )
  return sent
    .filter(
      ({ response }) =>
        response?.status === 200 &&
        (response.body ?? response.bodyError) != null
    )
    .flatMap(page =>
      (
        (network.json(page) as { items?: Array<{ id: string }> }).items ?? []
      ).map(({ id }) => id)
    )
}

/**
 * Signs `account` in through the API and returns its token. With
 * `userAgent`, the sign-in says it comes from that browser, which names the
 * session's device.
 */
export async function apiSignIn(
  ctx: HarnessContext,
  account: FixtureAccount,
  userAgent?: string
): Promise<string> {
  const { TeamStationClient } = await import('../../../src/common/api')
  const { testPasswordKdf } = await import('../../../src/test/passwordFixtures')
  const client = new TeamStationClient({
    baseUrl: `${ctx.stack.origin}/api/v1`,
    passwordKdf: testPasswordKdf,
    ...(userAgent == null
      ? {}
      : {
          fetch: async (input, init) => {
            const headers = new Headers(init?.headers)
            headers.set('user-agent', userAgent)
            return await fetch(input, { ...init, headers })
          }
        })
  })
  return (await client.signInWithPassword(account.email, account.password))
    .token
}

/** A GET of the stack's API with `token`: its status and its body. */
export async function apiGet(
  ctx: HarnessContext,
  token: string,
  path: string
): Promise<{ status: number; body: unknown }> {
  const response = await fetch(`${ctx.stack.origin}/api/v1${path}`, {
    headers: { authorization: `Bearer ${token}` }
  })
  const body: unknown = await response.json().catch(() => null)
  return { status: response.status, body }
}

/** One activity row as the API answers it. */
export interface ActivityItem {
  id: string
  at: string
  device: string
  lastActiveAt: string | null
}

export interface ActivityPageBody {
  items: ActivityItem[]
  nextCursor?: string | null
  recordedSince?: string | null
}

/** A statement on the stack's own database, for setup and read-back. */
export async function stackSql(
  ctx: HarnessContext,
  text: string,
  values: unknown[] = []
): Promise<Array<Record<string, unknown>>> {
  const control = ctx.stack.control
  if (control == null)
    throw new BlockedError(
      'this stack has no control routes to reach its database'
    )
  return (await control.sql(text, values)).rows
}

/** The tree's groups, whose initials tiles are tinted from their ids. */
const GROUP_NAMES = [
  'Demo League A',
  'Demo League B',
  'Demo Regular',
  'Demo Playoffs',
  'Demo Tournament',
  'Demo Hawks',
  'Demo Eagles',
  'Demo Standalone',
  'Demo Visitors'
]

/**
 * A golden for the page as it is now, leaving out what differs from one
 * seed of `world` to the next (`seedGolden`): every text or field naming
 * its nonce, and the initials tiles of its people and groups, tinted from
 * their ids. `also` names other people drawn, such as a new name; `ids`,
 * the test ids of elements whose drawing other worlds on the stack decide.
 */
export async function worldGolden(
  web: WebSession,
  world: FixtureManifest,
  also: string[] = [],
  ids: string[] = []
): Promise<GoldenOptions> {
  const people = [
    ...Object.values(world.accounts).map(account => account.displayName),
    ...also
  ]
  const texts = [
    ...new Set([
      ...people.map(personInitialsOf),
      ...GROUP_NAMES.map(initialsOf)
    ])
  ]
  return await seedGolden(web.m, { nonce: world.nonce, texts, ids }, web)
}

/** The id of the overlay `maskNodeWide` lays over node-wide content. */
export const NODE_WIDE = 'e2e-node-wide-mask'

/**
 * Lays a transparent, untappable box over what the whole node's other
 * worlds change, marked for `worldGolden`'s mask, and returns what takes it
 * away again: `main`, the content beside a wide window's sidebar (Home's
 * recent games are every world's), or `scrollbar`, the page's scrollbar,
 * whose thumb is as long as that content, classic or overlay (a strip
 * inside the scroller's right edge). It draws nothing and moves
 * nothing, so the rest of the frame is compared as it is.
 */
export async function maskNodeWide(
  web: WebSession,
  region: 'main' | 'scrollbar'
): Promise<() => Promise<void>> {
  await web.m.evalBrowserScript({
    script: `{ const region = ${scriptLiteral(region)}
    let box = null
    if (region === 'main') {
      const sidebar = document.querySelector('[data-testid="navigation-sidebar"]')
      if (sidebar !== null) {
        const r = sidebar.getBoundingClientRect()
        box = { left: r.right, top: r.top,
          width: window.innerWidth - r.right, height: window.innerHeight - r.top }
      }
    } else {
      // The largest scroller: the page's own, or an element's, where the
      // screen scrolls inside one (the document itself then does not scroll).
      // A classic bar takes its own width beside the content; an overlay
      // bar (macOS) takes none and is drawn over the scroller's right edge,
      // so its strip is taken from inside that edge.
      const OVERLAY_BAR = 16
      const root = document.documentElement
      const scrolls = (node, style) => /^(auto|scroll|overlay)$/.test(style.overflowY) &&
        node.scrollHeight > node.clientHeight + 4
      let area = 0
      let bar = window.innerWidth - root.clientWidth
      let left = root.clientWidth
      if (bar > 4 || (root.scrollHeight > window.innerHeight + 4 &&
          !/^(hidden|clip)$/.test(getComputedStyle(root).overflowY)))
        area = window.innerWidth * window.innerHeight
      for (const node of document.querySelectorAll('body *')) {
        const r = node.getBoundingClientRect()
        if (r.width * r.height <= area || !scrolls(node, getComputedStyle(node))) continue
        area = r.width * r.height
        bar = r.width - node.clientLeft - node.clientWidth
        left = r.left + node.clientLeft + node.clientWidth
      }
      if (area > 0 && bar <= 4) {
        left = left - OVERLAY_BAR
        bar = OVERLAY_BAR
      }
      if (area > 0) box = { left: left, top: 0, width: bar, height: window.innerHeight }
    }
    if (box !== null) {
      const cover = document.createElement('div')
      cover.id = '${NODE_WIDE}'
      cover.setAttribute('${SEED_VARYING}', '')
      cover.style.cssText = 'position:fixed;pointer-events:none;background:transparent;z-index:2147483647;' +
        'left:' + box.left + 'px;top:' + box.top + 'px;width:' + box.width + 'px;height:' + box.height + 'px'
      document.body.appendChild(cover)
    } }
    return true`
  })
  return async () => {
    await web.m.evalBrowserScript({
      script: `{ const cover = document.getElementById('${NODE_WIDE}')
        if (cover !== null) cover.remove() }
        return true`
    })
  }
}
