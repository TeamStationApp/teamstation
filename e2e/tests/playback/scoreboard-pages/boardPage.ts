import { expect } from 'chai'

import type { HarnessContext, WebSession } from '../../../core/spec'
import { expression, waitForCss } from '../../../core/webReads'
import { pageClockAhead } from '../../../rigs/pageClock'
import { pressControl } from '../../../rigs/scoring/webScorer'
import { tapPoint } from '../../../rigs/tapPoint'
import { until } from '../scoreboard-server/boardSockets'
import type { Grounds } from './pageAlpha'

/**
 * Reads of the scoreboard pages, and the presses the dashboard and the
 * Score screen take: every press is a maestro-d tap on the control a person
 * touches; the page is only read.
 */

/**
 * What reads a page: the browser's own page, or Mason's (`MasonPage`),
 * which every browser serves.
 */
export interface PageReader {
  evaluate: <R>(fn: () => R) => Promise<Awaited<R>>
}

/** What the board on a page shows, read off its data attributes. */
export interface Drawn {
  drawn: boolean
  away: string
  home: string
  awayScore: string
  homeScore: string
  count: string
  outs: number
  bases: boolean[]
}

export async function drawn(page: PageReader): Promise<Drawn | undefined> {
  return await page.evaluate(() => {
    // Written without `?.` and `??`: sucrase turns those into helpers that
    // exist in Node and not in the page this runs in.
    const part = (name: string): string => {
      const node = document.querySelector(`[data-scoreboard="${name}"]`)
      return node === null ? '' : String(node.textContent)
    }
    const board = document.querySelector<HTMLElement>(
      '[data-scoreboard="board"]'
    )
    if (board === null) return undefined
    const lit = (name: string): boolean[] =>
      Array.from(
        document.querySelectorAll<HTMLElement>(`[data-scoreboard="${name}"]`)
      ).map(node => node.dataset.lit === 'true')
    return {
      drawn: board.dataset.drawn === 'true',
      away: part('awayTeam'),
      home: part('homeTeam'),
      awayScore: part('awayScore'),
      homeScore: part('homeScore'),
      count: part('count'),
      outs: lit('out').filter(Boolean).length,
      bases: [lit('base1')[0], lit('base2')[0], lit('base3')[0]]
    }
  })
}

/** Waits for the board to satisfy `check`. */
export async function boardShows(
  page: PageReader,
  what: string,
  check: (board: Drawn) => boolean,
  timeoutMs = 10_000
): Promise<Drawn> {
  return await until(
    what,
    async () => {
      const board = await drawn(page)
      return board != null && check(board) ? board : undefined
    },
    timeoutMs
  )
}

/** The branded 404 is up: its message, its logo and its sign-up link. */
export async function notFoundShown(page: PageReader): Promise<boolean> {
  return await page.evaluate(() => {
    const text = String(document.body.textContent)
    const signUp = Array.from(document.querySelectorAll('a')).some(
      one =>
        one.textContent === 'Sign up for TeamStation' &&
        one.getAttribute('href') === '/sign-in'
    )
    return (
      text.includes("This scoreboard isn't live") &&
      document.querySelector('[aria-label="TeamStation"]') != null &&
      signUp
    )
  })
}

/** A browser of this machine's, signed in as nobody, at `size`. */
export async function anonymousSession(
  ctx: HarnessContext,
  size = { width: 1280, height: 720 },
  observeNetwork = false
): Promise<WebSession> {
  return await ctx.browser(size, { observeNetwork })
}

/** Opens `path` on the stack's web build in `session`, and answers what reads it. */
export async function openPath(
  ctx: HarnessContext,
  session: WebSession,
  path: string
): Promise<WebSession['web']> {
  await session.m.openBrowser({ url: `${ctx.stack.origin}${path}` })
  return session.web
}

/** The screen of `session`, kept in the run directory as `<name>.png`. */
export async function shot(
  ctx: HarnessContext,
  session: WebSession,
  name: string
): Promise<void> {
  await session.m.takeScreenshot({ path: ctx.artifact(`${name}.png`) })
}

/**
 * The page captured over a black and over a white ground, each set on `html`
 * in place of its own background: check that background first. The ground is
 * read back, and `html`'s own is put back at the end.
 */
export async function onGrounds(session: WebSession): Promise<Grounds> {
  const own = await session.web.evaluate(
    () => document.documentElement.style.backgroundColor
  )
  const over = async (ground: string): Promise<Uint8Array> => {
    const shown = await session.web.evaluate(async (colour: string) => {
      document.documentElement.style.backgroundColor = colour
      for (let frame = 0; frame < 2; frame++)
        await new Promise(resolve => requestAnimationFrame(resolve))
      return getComputedStyle(document.documentElement).backgroundColor
    }, ground)
    expect(shown, 'the ground under the page').equals(ground)
    return await session.m.screenshot()
  }
  try {
    const black = await over('rgb(0, 0, 0)')
    const white = await over('rgb(255, 255, 255)')
    return { black, white }
  } finally {
    await session.web.evaluate((colour: string) => {
      document.documentElement.style.backgroundColor = colour
    }, own)
  }
}

/** Presses the visible control labelled `label`. */
export async function tap(session: WebSession, label: string): Promise<void> {
  const selector = `[aria-label="${label}"]`
  await waitForCss(session, selector, { visible: true })
  // Into view within its own scrolling box first: the score picker lists
  // 0–5, and a pick below them is inside the window but clipped by the list,
  // so the point a tap would land on belongs to the panel under it.
  await session.web.evaluate((css: string) => {
    const node = document.querySelector(css)
    if (node !== null) node.scrollIntoView({ block: 'nearest' })
  }, selector)
  await pressControl(
    session.m,
    // pressControl reads by script: Mason's own read takes one.
    {
      evaluate: async (script: string) => await expression(session, script)
    } as unknown as Parameters<typeof pressControl>[1],
    selector,
    label
  )
}

/**
 * Presses the control labelled `label`, and says when the press reached the
 * page, by this machine's clock.
 */
export async function pressTimed(
  session: WebSession,
  label: string
): Promise<number> {
  const page = session.web
  // Asked before the press: a limit counted from it must not pay for this.
  const ahead = await pageClockAhead({
    evaluate: async script => await expression(session, script)
  })
  // The first of the press's events, since a tap through maestro-d need not
  // end in a click. The setup answers null, not the promise: evaluate awaits
  // a promise it is handed, and this one settles only on the tap below.
  await page.evaluate(() => {
    const w = window as unknown as { __pressedAt: Promise<number> }
    w.__pressedAt = new Promise(resolve => {
      for (const type of ['pointerdown', 'touchstart', 'mousedown', 'click'])
        document.addEventListener(
          type,
          () => {
            resolve(Date.now())
          },
          { capture: true, once: true }
        )
    })
    return null
  })
  await tap(session, label)
  const at = await page.evaluate(
    async () =>
      await Promise.race([
        (window as unknown as { __pressedAt: Promise<number> }).__pressedAt,
        new Promise<null>(resolve =>
          setTimeout(() => {
            resolve(null)
          }, 20000)
        )
      ])
  )
  expect(at, `the press on ${label} reached the page`).a('number')
  return at! - ahead
}

/** Holds a finger on `label` long enough to be a long press. */
export async function longPress(
  session: WebSession,
  label: string
): Promise<void> {
  const selector = `[aria-label="${label}"]`
  await waitForCss(session, selector, { visible: true })
  const box = await session.web.evaluate((css: string) => {
    const node = document.querySelector(css)
    if (node === null) return null
    const rect = node.getBoundingClientRect()
    return { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
  }, selector)
  if (box == null) throw new Error(`${label} has no box`)
  await session.m.tapOnPoint({
    ...tapPoint({ x: box.x + box.width / 3, y: box.y + box.height / 2 }),
    longPress: true,
    duration: 800
  })
}
