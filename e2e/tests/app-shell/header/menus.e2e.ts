/* eslint-disable @typescript-eslint/prefer-nullish-coalescing, @typescript-eslint/strict-boolean-expressions -- Serialized browser callbacks cannot capture Sucrase's generated helper functions. */
import { expect } from 'chai'

import { readJson } from '../../../core/readback'
import { BlockedError } from '../../../core/result'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { exists, waitForCss, type Web } from '../../../core/webReads'
import { tapPoint } from '../../../rigs/tapPoint'

/**
 * The header's two menus on a stack's own web build, at a phone's width and
 * a desktop's below the sidebar's 1216: the picture's menu and its rows, the
 * mark's menu and Tess's column, the notification dots, and About.
 */

const PHONE = { width: 390, height: 844 }
// The legacy header menu remains below the 1216px sidebar boundary.
const DESKTOP = { width: 1200, height: 900 }
const ZONE = 'America/New_York'
const SUMMARY = '*/api/v1/me/notifications/summary'
const PICTURE = '[role="button"][aria-label^="Account, "]'
const MARK = '[role="button"][aria-label="TeamStation menu"]'
const PANEL = '[data-testid="header-menu-panel"]'
const PICTURE_DOT = '[data-testid="notification-pending-dot"]'
const ROW_DOT = '[data-testid="notification-row-dot"]'
const CLOSE_ABOUT = '[role="button"][aria-label="Close build information"]'

interface Edges {
  left: number
  right: number
  top: number
  bottom: number
}

async function edgesOf(web: Web, selector: string): Promise<Edges> {
  await waitForCss(web, selector)
  return await web.web.evaluate((css: string) => {
    const box = document.querySelector(css)!.getBoundingClientRect()
    return {
      left: box.left,
      right: box.right,
      top: box.top,
      bottom: box.bottom
    }
  }, selector)
}

async function waitGone(web: Web, selector: string): Promise<void> {
  await web.web.waitFor(
    (css: string) => document.querySelector(css) == null,
    { timeout: 15000 },
    selector
  )
}

async function bodyText(web: Web): Promise<string> {
  return await web.web.evaluate(() => document.body.textContent || '')
}

async function waitText(web: Web, text: string): Promise<void> {
  await web.web.waitFor(
    (wanted: string) => (document.body.textContent || '').includes(wanted),
    { timeout: 20000 },
    text
  )
}

/** The open menu's rows, by accessible name. */
async function menuRows(web: Web): Promise<string[]> {
  return await web.web.evaluate(
    (css: string) =>
      Array.from(
        document.querySelector(css)!.querySelectorAll('[role="button"]')
      ).map(row => row.getAttribute('aria-label') || ''),
    PANEL
  )
}

/**
 * Watches the mark for up to 10 s, in the page, for the opacity a press
 * gives it, and answers a wait for that having been seen. Mason runs one
 * step at a time on a device, a read included, so a read sent while a drag
 * holds the mark would run only after it lets go.
 */
async function watchMarkDim(web: Web): Promise<() => Promise<void>> {
  await web.web.evaluate((css: string) => {
    const w = window as unknown as { __markDimmed: boolean }
    w.__markDimmed = false
    const end = performance.now() + 10000
    const look = (): void => {
      const node = document.querySelector(css)
      if (node != null && getComputedStyle(node).opacity === '0.6')
        w.__markDimmed = true
      else if (performance.now() < end) requestAnimationFrame(look)
    }
    look()
  }, MARK)
  return async () => {
    await web.web.waitFor(
      () => (window as unknown as { __markDimmed: boolean }).__markDimmed,
      { timeout: 5000 }
    )
  }
}

interface Header {
  session: WebSession
  m: WebSession['m']
  /** Taps an element the page has drawn. */
  tap: (css: string) => Promise<void>
  /** Taps the button with this accessible name. */
  press: (label: string) => Promise<void>
}

/**
 * One page of one size on the stack, in New York's zone, signed in as the
 * tess world's admin or not at all. The notification summary the header
 * reads is answered with `pending`, so the dots show only when asked for.
 */
async function openHeader(
  ctx: HarnessContext,
  size: { width: number; height: number },
  signedIn: boolean,
  pending = false
): Promise<Header> {
  if (signedIn) await ctx.fixture('tess')
  const session = await ctx.browser(size, { timeZone: ZONE })
  const { m } = session
  await answerSummary(m, pending)
  await m.openLink({ link: ctx.stack.origin + '/' })
  if (signedIn) await ctx.signIn('admin', m)
  const tap = async (css: string): Promise<void> => {
    await waitForCss(session, css)
    await m.tapOn({ css, timeout: 15000 })
  }
  return {
    session,
    m,
    tap,
    press: async label => {
      await tap(`[role="button"][aria-label="${label}"]`)
    }
  }
}

/** Answers the header's notification summary with `pending`. */
async function answerSummary(
  m: WebSession['m'],
  pending: boolean
): Promise<void> {
  await m.clearNetworkMocks()
  await m.mockNetwork({
    url: SUMMARY,
    method: 'GET',
    response: {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ hasPending: pending })
    }
  })
}

/**
 * Runs `check` only on a stack whose server has Tess as `wanted` says, and
 * blocks otherwise: a pool stack always has Tess, so a check of the header
 * without her cannot run there.
 */
async function withTess(
  ctx: HarnessContext,
  wanted: boolean,
  check: () => Promise<void>
): Promise<void> {
  const health = (await readJson(ctx.stack.origin, '/api/v1/health')) as {
    tess?: boolean
  }
  if ((health.tess === true) !== wanted)
    throw new BlockedError(
      wanted
        ? 'needs a server with Tess: this stack has none'
        : 'needs a server without Tess: a pool stack always has Tess'
    )
  await check()
}

/** About's build rows, in the browser's zone, then closes it. */
async function about(
  ctx: HarnessContext,
  header: Header,
  name: string
): Promise<void> {
  const { session } = header
  await waitForCss(session, CLOSE_ABOUT)
  const text = await bodyText(session)
  for (const row of ['Version', 'Build number', 'Branch', 'App server URL'])
    expect(text).contains(row)
  expect(text, 'six characters of the commit').matches(/Commit[0-9a-f]{6}Built/)
  expect(text, "the build time in the browser's zone").matches(
    /Built[A-Z][a-z]{2} \d{1,2}, \d{4}, \d{1,2}:\d{2}\s[AP]M E[SD]T/
  )
  expect(text).contains(new URL(await session.web.url()).origin)
  await ctx.checkpoint(name, { expect: [{ text: 'App server URL' }] })
  await header.press('Close build information')
  await waitGone(session, CLOSE_ABOUT)
}

export default defineHarness({
  id: 'app-shell/header/menus',
  title:
    "The header's picture and mark menus open, line up, close every way, and show waiting notifications",
  kind: 'e2e',
  covers: [
    'src/app/components/AppHeader.tsx',
    'src/app/components/HeaderMenu.tsx',
    'src/app/tess/TessOverlay.tsx',
    'src/app/App.tsx'
  ],
  stack: 'isolated',
  fixtures: ['tess'],
  exclusive: false,
  surfaces: { 'web-chromium': { devices: [] } },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  faults: ['api-500', 'hidden-element', 'wrong-data', 'blank-screen'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'account-menu-phone': async ctx => {
      // Phone: anchoring, the look, the rows, and each way of closing.
      const header = await openHeader(ctx, PHONE, true)
      try {
        const { m, session, tap, press } = header
        await waitForCss(session, PICTURE)
        expect(
          await exists(session, '[role="button"][aria-label="Tess"]')
        ).equals(false)
        expect(
          await exists(session, '[role="button"][aria-label="Notifications"]')
        ).equals(false)
        await ctx.checkpoint('web-phone-header', {
          expect: [{ text: 'Account, .*' }]
        })

        await tap(PICTURE)
        const anchor = await edgesOf(session, PICTURE)
        const opened = await edgesOf(session, PANEL)
        expect(
          Math.abs(opened.right - anchor.right),
          'right edge on the picture'
        ).lessThan(1.5)
        expect(opened.top).greaterThan(anchor.bottom - 1)
        const look = await session.web.evaluate((css: string) => {
          const node = document.querySelector(css)!
          const glass = node.querySelector('[data-testid="header-menu-glass"]')!
          const glassStyle = getComputedStyle(glass)
          return {
            shadow: getComputedStyle(node).boxShadow,
            behind: getComputedStyle(node).backgroundColor,
            blur:
              glassStyle.backdropFilter === ''
                ? glassStyle.getPropertyValue('-webkit-backdrop-filter')
                : glassStyle.backdropFilter
          }
        }, PANEL)
        expect(look.shadow).not.equals('none')
        expect(look.blur).contains('blur(')
        // Nothing solid behind the glass, or there is nothing for it to blur.
        expect(look.behind).equals('rgba(0, 0, 0, 0)')
        const rows = await menuRows(session)
        expect(rows).deep.equals(['Account', 'Notifications'])
        await ctx.checkpoint('web-user-menu-no-dot', {
          expect: [
            { id: 'header-menu-panel' },
            { id: 'notification-row-dot', absent: true }
          ]
        })

        // An outside tap closes it.
        await m.tapOnPoint(
          tapPoint({ x: PHONE.width / 2, y: PHONE.height - 60 })
        )
        await waitGone(session, PANEL)

        // Escape closes it and gives focus back to the picture.
        await tap(PICTURE)
        await waitForCss(session, PANEL)
        await m.pressKey({ key: 'escape' })
        await waitGone(session, PANEL)
        const focused = await session.web.evaluate(() => {
          const active = document.activeElement
          return (active == null ? '' : active.getAttribute('aria-label')) || ''
        })
        expect(focused).contains('Account, ')

        // A window resize closes it.
        await tap(PICTURE)
        await waitForCss(session, PANEL)
        await header.session.resize({
          width: PHONE.width + 60,
          height: PHONE.height
        })
        await waitGone(session, PANEL)
        await header.session.resize(PHONE)

        // The Notifications row closes it and opens Notifications.
        await tap(PICTURE)
        await press('Notifications')
        await waitGone(session, PANEL)
        await session.web.waitFor(() => location.pathname === '/notifications')
        await ctx.checkpoint('web-pushed-screen-no-menu', {
          expect: [{ id: 'header-menu-panel', absent: true }]
        })

        // A pushed screen draws no mark and no Tess control; the picture's
        // menu works.
        expect(await exists(session, MARK)).equals(false)
        await tap(PICTURE)
        await waitForCss(session, PANEL)
        await ctx.checkpoint('web-pushed-screen-menu', {
          expect: [{ id: 'header-menu-panel' }]
        })

        // The Account row closes it and opens Account.
        await press('Account')
        await waitGone(session, PANEL)
        await session.web.waitFor(() => location.pathname === '/account')

        // The picture stays on Account, and its Account row only closes the
        // menu.
        await tap(PICTURE)
        await waitForCss(session, PANEL)
        await ctx.checkpoint('web-account-screen-menu', {
          expect: [{ id: 'header-menu-panel' }]
        })
        await press('Account')
        await waitGone(session, PANEL)
        expect(await session.web.evaluate(() => location.pathname)).equals(
          '/account'
        )

        // About is on the mark's menu, and only a tab root has the mark.
        for (let backs = 0; !(await exists(session, MARK)); backs++) {
          expect(backs, 'Back reaches a tab root').lessThan(4)
          await press('Back')
          await new Promise(resolve => setTimeout(resolve, 600))
        }
        await tap(MARK)
        await press('About TeamStation')
        await waitGone(session, PANEL)
        await about(ctx, header, 'about')
      } finally {
        await header.session.close()
      }
    },
    'mark-menu-desktop': async ctx => {
      // Desktop: the mark's menu on the left, and Tess in her column.
      const header = await openHeader(ctx, DESKTOP, true)
      try {
        const { m, session, tap, press } = header
        await waitForCss(session, MARK)
        await ctx.checkpoint('web-desktop-header', {
          expect: [{ text: 'TeamStation menu' }]
        })
        // A press shows, as the picture's does: held on the mark, it dims,
        // and moved off before letting go, it opens nothing.
        const pressedAt = await edgesOf(session, MARK)
        // maestro-d reads a point in pixels as whole numbers only.
        const from = {
          x: Math.round(pressedAt.left + 10),
          y: Math.round(pressedAt.top + 20)
        }
        const dimmed = await watchMarkDim(session)
        await m.dragAndDrop({
          from: { point: `${from.x}, ${from.y}` },
          to: { point: `${from.x + 400}, ${from.y + 400}` },
          holdDuration: 2000,
          duration: 300
        })
        await dimmed()
        await waitGone(session, PANEL)
        await tap(MARK)
        const anchor = await edgesOf(session, MARK)
        const opened = await edgesOf(session, PANEL)
        expect(
          Math.abs(opened.left - anchor.left),
          'left edge on the mark'
        ).lessThan(1.5)
        expect(opened.top).greaterThan(anchor.bottom - 1)
        // The two menus drop to one height, and the mark is as easy to hit.
        const pictureBox = await edgesOf(session, PICTURE)
        expect(anchor.bottom).equals(pictureBox.bottom)
        expect(anchor.bottom - anchor.top).greaterThanOrEqual(44)
        await waitText(session, 'Your AI chatbot')
        const markRows = await menuRows(session)
        expect(markRows).deep.equals(['About TeamStation', 'Ask Tess'])
        await ctx.checkpoint('web-teamstation-menu', {
          expect: [{ id: 'header-menu-panel' }, { text: 'Your AI chatbot' }]
        })
        await press('Ask Tess')
        await waitGone(session, PANEL)
        const column = '[data-testid="Tess column"]'
        await waitForCss(session, column)
        const box = await edgesOf(session, column)
        expect(box.right).equals(DESKTOP.width)
        expect(box.left).equals(DESKTOP.width - 400)
        await ctx.checkpoint('web-tess-desktop', {
          expect: [{ id: 'Tess column' }]
        })

        // With her column open the mark stays at the left, and its menu
        // holds only About, which opens beside her.
        const moved = await edgesOf(session, MARK)
        await tap(MARK)
        const besideHer = await edgesOf(session, PANEL)
        expect(
          Math.abs(besideHer.left - moved.left),
          'left edge on the moved mark'
        ).lessThan(1.5)
        const onlyAbout = await menuRows(session)
        expect(onlyAbout).deep.equals(['About TeamStation'])
        await press('About TeamStation')
        await waitForCss(session, CLOSE_ABOUT)
        await press('Close build information')
        await waitGone(session, CLOSE_ABOUT)
        await waitForCss(session, column)

        await press('Close Tess')
        await waitGone(session, column)
      } finally {
        await header.session.close()
      }
    },
    'pending-dots': async ctx => {
      // Both dots with a notification waiting, and neither without one.
      const header = await openHeader(ctx, PHONE, true, true)
      try {
        const { m, session, tap } = header
        await waitForCss(session, PICTURE_DOT)
        await waitForCss(session, '[aria-label$=", notifications waiting"]')
        await tap(PICTURE)
        await waitForCss(session, ROW_DOT)
        const pictureBox = await edgesOf(session, PICTURE)
        const dot = await edgesOf(session, PICTURE_DOT)
        expect(dot.left).greaterThan((pictureBox.left + pictureBox.right) / 2)
        expect(dot.bottom).lessThan((pictureBox.top + pictureBox.bottom) / 2)
        await ctx.checkpoint('web-user-menu-dot', {
          expect: [
            { id: 'notification-pending-dot' },
            { id: 'notification-row-dot' }
          ]
        })

        await answerSummary(m, false)
        await m.openLink({ link: ctx.stack.origin + '/' })
        await waitForCss(session, PICTURE)
        await waitGone(session, PICTURE_DOT)
        expect(await exists(session, PICTURE_DOT)).equals(false)
        await tap(PICTURE)
        await waitForCss(session, PANEL)
        expect(await exists(session, ROW_DOT)).equals(false)
        await ctx.checkpoint('web-user-menu-quiet', {
          expect: [
            { id: 'header-menu-panel' },
            { id: 'notification-row-dot', absent: true }
          ]
        })
      } finally {
        await header.session.close()
      }
    },
    'signed-out-about': async ctx => {
      // Signed out, the mark is About.
      const header = await openHeader(ctx, PHONE, false)
      try {
        await header.press('About TeamStation')
        await waitForCss(header.session, CLOSE_ABOUT)
        await ctx.checkpoint('web-signed-out-about', {
          expect: [{ text: 'App server URL' }]
        })
      } finally {
        await header.session.close()
      }
    },
    'no-tess-about': async ctx => {
      // Without Tess, the mark's menu holds only About.
      await withTess(ctx, false, async () => {
        const header = await openHeader(ctx, PHONE, true)
        try {
          const { session, tap, press } = header
          await waitForCss(session, PICTURE)
          await new Promise(resolve => setTimeout(resolve, 2000))
          await tap(MARK)
          await waitForCss(session, PANEL)
          expect(
            await exists(session, '[role="button"][aria-label="Ask Tess"]')
          ).equals(false)
          await ctx.checkpoint('web-tess-unavailable', {
            expect: [{ id: 'header-menu-panel' }]
          })
          await press('About TeamStation')
          await about(ctx, header, 'web-tess-unavailable-about')
        } finally {
          await header.session.close()
        }
      })
    }
  }
})
