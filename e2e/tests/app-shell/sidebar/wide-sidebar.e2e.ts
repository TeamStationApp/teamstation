import { expect } from 'chai'

import type { FixtureAccount } from '../../../core/fixtures'
import { ACCESSIBILITY_GAP, pageFor } from '../../../core/masonGap'
import { isWaitTimeout } from '../../../core/masonPage'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { exists, waitForCss } from '../../../core/webReads'
import { navTabCss } from '../../../rigs/app/navTab'
import { personApi } from '../../../rigs/app-shell/personApi'

/**
 * The wide navigation sidebar on a stack's own web build, from a phone's
 * width (390) to a desktop's (1440): where it takes over from the tab bar and
 * the mark's menu, its rows and where they go, a short window, Tess's column
 * beside it, and the signed-out pages that have none.
 */

const SIDEBAR = '[data-testid="navigation-sidebar"]'
const MARK = '[aria-label="TeamStation menu"]'
const PANEL = '[data-testid="header-menu-panel"]'
const COLUMN = '[data-testid="Tess column"]'
const ASK_TESS = '[role="button"][aria-label="Ask Tess"]'
const DRAFT = 'textarea[aria-label="Ask Tess"]'
const SUMMARY = '*/api/v1/me/notifications/summary'
const WIDE = { width: 1440, height: 900 }

const pause = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

interface Shell {
  session: WebSession
  /** The administrator signed in, when the shell was opened signed in. */
  admin?: FixtureAccount
  m: WebSession['m']
  origin: string
  tap: (css: string) => Promise<void>
  waitGone: (css: string) => Promise<void>
  resize: (width: number, height?: number) => Promise<void>
  pathIs: (path: string) => Promise<void>
}

/** A page of the stack's web build at 1440 by 900, signed in or not. */
async function openShell(
  ctx: HarnessContext,
  signedIn: boolean,
  path = '/'
): Promise<Shell> {
  if (signedIn) await ctx.fixture('tess')
  const session = await ctx.browser(WIDE)
  const { m } = session
  const origin = ctx.stack.origin
  await m.openLink({ link: origin + path })
  let admin: FixtureAccount | undefined
  if (signedIn) {
    admin = await ctx.signIn('admin', m)
    await waitForCss(session, '[aria-label^="Account, "]')
  }
  return {
    session,
    admin,
    m,
    origin,
    tap: async css => {
      await waitForCss(session, css)
      await m.tapOn({ css, timeout: 15000 })
    },
    waitGone: async css => {
      await waitForCss(session, css, { hidden: true })
    },
    resize: async (width, height = 900) => {
      await session.resize({ width, height })
      await pause(200)
    },
    pathIs: async path => {
      try {
        await session.web.waitFor(
          (wanted: string) => location.pathname === wanted,
          undefined,
          path
        )
      } catch (error) {
        // Only the wait running out on a page that answers is a check that failed.
        if (!isWaitTimeout(error) || error.lastError !== undefined) throw error
        expect.fail(
          `the page is at ${await session.web.evaluate(() => location.pathname)}, not ${path}`
        )
      }
    }
  }
}

export default defineHarness({
  id: 'app-shell/sidebar/wide-sidebar',
  title:
    'The wide sidebar replaces the tab bar at 1216 wide, opens every row, and leaves room for Tess',
  kind: 'e2e',
  covers: [
    'src/app/components/AppSidebar.tsx',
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
  faults: ['api-500', 'hidden-element', 'blank-screen'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    breakpoint: async ctx => {
      const s = await openShell(ctx, true)
      try {
        const { session } = s
        for (const [name, width, height] of [
          ['home-phone', 390, 844],
          ['home-below', 1215, 900]
        ] as const) {
          await s.resize(width, height)
          expect(await exists(session, SIDEBAR), `${width}: no sidebar`).equals(
            false
          )
          await waitForCss(session, navTabCss('home'))
          await s.tap(MARK)
          await waitForCss(session, PANEL)
          await s.tap('[aria-label="Close menu"]')
          await ctx.checkpoint(name, {
            expect: [{ id: 'navigation-sidebar', absent: true }]
          })
        }
        // An open mark menu must disappear when the sidebar takes over.
        await s.tap(MARK)
        await s.resize(1216)
        await waitForCss(session, SIDEBAR)
        await s.waitGone(PANEL)
        for (const [name, width] of [
          ['home-boundary', 1216],
          ['home-wide', 1440]
        ] as const) {
          await s.resize(width)
          const result = await session.web.evaluate((css: string) => {
            const node = document.querySelector(css)!
            return {
              width: node.getBoundingClientRect().width,
              rows: [
                ...node.querySelectorAll('[role="button"], [role="tab"]')
              ].map(row => row.getAttribute('aria-label')),
              top: node.getBoundingClientRect().top
            }
          }, SIDEBAR)
          expect(result.width).equals(256)
          expect(result.rows.slice(0, -1)).deep.equals([
            'Home',
            'Videos',
            'Schedule',
            'Search',
            'Messages',
            'About TeamStation',
            'Notifications'
          ])
          expect(result.rows.at(-1)?.startsWith('Account, ')).equals(true)
          const footer = await session.web.evaluate(() => {
            const node = document.querySelector(
              '[data-testid="sidebar-account-footer"]'
            )!
            const account = node.querySelector('[aria-label^="Account, "]')!
            const notification = node.querySelector(
              '[aria-label="Notifications"]'
            )!
            const a = account.getBoundingClientRect()
            const n = notification.getBoundingClientRect()
            return {
              bottom: a.bottom,
              left: a.left,
              width: a.width,
              notificationBottom: n.bottom,
              top: a.top
            }
          })
          expect(footer.bottom).greaterThan(870)
          expect(footer.bottom).lessThanOrEqual(900)
          expect(footer.left).lessThan(20)
          expect(footer.width).greaterThan(220)
          expect(footer.notificationBottom).lessThanOrEqual(footer.top)
          expect(
            await session.web.evaluate(
              () =>
                document.querySelectorAll('[aria-label^="Account, "]').length
            )
          ).equals(1)
          const headerMark = await session.web.evaluate(() => {
            const rect = document
              .querySelector('[data-testid="sidebar-header-mark"]')!
              .getBoundingClientRect()
            return { x: rect.x, bottom: rect.bottom }
          })
          expect(headerMark.x).lessThan(256)
          expect(result.top).greaterThanOrEqual(headerMark.bottom)
          const ask = await session.web.evaluate(
            (css: string) =>
              document.querySelector(css)!.getBoundingClientRect().x,
            ASK_TESS
          )
          expect(ask).greaterThan(width / 2)
          expect(await exists(session, MARK)).equals(false)
          expect(
            await session.web.evaluate(
              () => document.querySelectorAll('[role="tab"]').length
            )
          ).equals(5)
          await s.tap('[data-testid="sidebar-header-mark"]')
          await pause(400)
          expect(await exists(session, PANEL)).equals(false)
          expect(
            await exists(session, '[aria-label="Close build information"]')
          ).equals(false)
          await ctx.checkpoint(name, {
            expect: [
              { id: 'navigation-sidebar' },
              { id: 'sidebar-account-footer' },
              { id: 'header-menu-panel', absent: true }
            ]
          })
        }
        // The route stays where it was across the boundary, both ways.
        await s.tap(`${SIDEBAR} ${navTabCss('videos')}`)
        await s.pathIs('/videos')
        await s.resize(1215)
        await s.pathIs('/videos')
        await s.resize(1216)
        await s.pathIs('/videos')
      } finally {
        await s.session.close()
      }
    },
    'rows-and-routes': async ctx => {
      const s = await openShell(ctx, true)
      try {
        const { m, session } = s
        // Chat asks a person's age once, in a sheet whose scrim declines it
        // and goes back a tab: a sidebar row tapped while it slides up lands
        // on the scrim. The administrator has answered, as a returning
        // person has, and the page reads it again.
        const api = await personApi(s.origin, s.admin!)
        const aged = await api.put('/me/account/age', { adult: true })
        expect(
          aged.status === 200 || aged.text.includes('ageSet'),
          `the age answered: ${aged.status} ${aged.text}`
        ).equals(true)
        await m.openLink({ link: s.origin + '/' })
        await waitForCss(session, '[aria-label^="Account, "]')
        await s.tap(`${SIDEBAR} [aria-label="About TeamStation"]`)
        await s.tap('[aria-label="Close build information"]')
        // A sidebar row tapped while the sheet still fades out lands on it.
        await s.waitGone('[aria-label="Close build information"]')
        for (const [id, path] of [
          ['videos', '/videos'],
          ['schedule', '/schedule'],
          ['search', '/discover'],
          ['chat', '/chat'],
          ['home', '/']
        ] as const) {
          await s.tap(`${SIDEBAR} ${navTabCss(id)}`)
          await s.pathIs(path)
        }
        // Pinned Notifications and the full account row open directly.
        await s.tap(`${SIDEBAR} [aria-label="Notifications"]`)
        await s.pathIs('/notifications')
        await s.tap(`${SIDEBAR} [aria-label="Notifications"]`)
        await s.pathIs('/notifications')
        await s.tap('[aria-label^="Account, "]')
        await s.pathIs('/account')
        await s.tap('[aria-label^="Account, "]')
        await s.pathIs('/account')
        await ctx.checkpoint('account-footer', {
          expect: [{ id: 'sidebar-account-footer' }]
        })
        // The narrow header keeps its account menu.
        await s.resize(390, 844)
        await s.tap('[aria-label^="Account, "]')
        await waitForCss(session, PANEL)
        await s.tap('[aria-label="Account"]')
        await s.waitGone(PANEL)
        await s.resize(1440)

        // The accessibility tree announces waiting notifications only when
        // some are pending, as the summary the page reads says.
        const cdp = await pageFor(session, ACCESSIBILITY_GAP).createCDPSession()
        try {
          for (const pending of [true, false]) {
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
            await m.openLink({ link: s.origin + '/' })
            const label = pending ? 'Notifications waiting' : 'Notifications'
            await waitForCss(session, `${SIDEBAR} [aria-label="${label}"]`)
            const { nodes } = await cdp.send('Accessibility.getFullAXTree')
            expect(
              nodes.some(
                node =>
                  node.role?.value === 'button' && node.name?.value === label
              ),
              `a button named "${label}"`
            ).equals(true)
            expect(
              await exists(
                session,
                `${SIDEBAR} [data-testid="notification-pending-dot"]`
              )
            ).equals(pending)
          }
        } finally {
          await cdp.detach().catch(() => undefined)
          await m.clearNetworkMocks().catch(() => undefined)
        }
      } finally {
        await s.session.close()
      }
    },
    'short-window': async ctx => {
      const s = await openShell(ctx, true)
      try {
        const { session } = s
        await s.resize(1440, 420)
        const shortFooter = await session.web.evaluate(() => {
          const box = document
            .querySelector('[data-testid="sidebar-account-footer"]')!
            .getBoundingClientRect()
          return { top: box.top, bottom: box.bottom }
        })
        expect(shortFooter.top).greaterThan(48)
        expect(shortFooter.bottom).lessThanOrEqual(420)
        await s.tap(`${SIDEBAR} [aria-label^="Account, "]`)
        await s.pathIs('/account')
        await ctx.checkpoint('short-sidebar', {
          expect: [{ id: 'sidebar-account-footer' }]
        })
        await s.tap(`${SIDEBAR} ${navTabCss('home')}`)
        await s.pathIs('/')
      } finally {
        await s.session.close()
      }
    },
    'tess-boundary': async ctx => {
      const s = await openShell(ctx, true)
      try {
        const { m, session } = s
        await s.resize(1216)
        await s.tap(`${SIDEBAR} ${navTabCss('home')}`)
        await s.tap(ASK_TESS)
        await waitForCss(session, COLUMN)
        const frame = async (): Promise<{
          x: number
          width: number
          paneX: number
          paneWidth: number
        }> =>
          await session.web.evaluate((css: string) => {
            const rect = document.querySelector(css)!.getBoundingClientRect()
            const pane = document
              .querySelector('[data-testid="navigation-scenes"]')!
              .getBoundingClientRect()
            return {
              x: rect.x,
              width: rect.width,
              paneX: pane.x,
              paneWidth: pane.width
            }
          }, COLUMN)
        const draft = async (): Promise<string> =>
          await session.web.evaluate(
            (css: string) =>
              document.querySelector<HTMLTextAreaElement>(css)!.value,
            DRAFT
          )
        expect(await frame()).deep.equals({
          x: 816,
          width: 400,
          paneX: 256,
          paneWidth: 560
        })
        await s.resize(1440)
        const rightPanel = await session.web.evaluate((css: string) => {
          const r = document.querySelector(css)!.getBoundingClientRect()
          const mark = document.querySelector(
            '[data-testid="sidebar-header-mark"]'
          )!
          const header =
            mark.parentElement!.parentElement!.getBoundingClientRect()
          return {
            top: r.top,
            bottom: r.bottom,
            right: r.right,
            left: r.left,
            headerLeft: header.left,
            headerRight: header.right
          }
        }, COLUMN)
        expect(rightPanel).deep.equals({
          top: 0,
          bottom: 900,
          right: 1440,
          left: 1040,
          headerLeft: 0,
          headerRight: 1040
        })
        await ctx.checkpoint('tess-wide', { expect: [{ id: 'Tess column' }] })
        await s.tap(DRAFT)
        await m.inputText({ text: 'Keep this draft', css: DRAFT })
        await s.resize(1215)
        await s.resize(1216)
        expect(await draft()).equals('Keep this draft')
        // The divider takes the keyboard: Left widens her column by 16.
        await m.evalBrowserScript({
          script:
            'document.querySelector(\'[data-testid="Tess divider"]\').focus()'
        })
        await m.pressKey({ key: 'left' })
        await session.web.waitFor(
          () =>
            document
              .querySelector('[data-testid="Tess column"]')!
              .getBoundingClientRect().width === 416
        )
        expect((await frame()).width).equals(416)
        await m.pressKey({ key: 'right' })
        await session.web.waitFor(
          () =>
            document
              .querySelector('[data-testid="Tess column"]')!
              .getBoundingClientRect().width === 400
        )
        expect((await frame()).width).equals(400)
        expect((await frame()).paneWidth).greaterThanOrEqual(520)
        await s.resize(390, 844)
        await waitForCss(session, '[data-testid="Tess layer"]')
        const layer = await session.web.evaluate(() => {
          const r = document
            .querySelector('[data-testid="Tess layer"]')!
            .getBoundingClientRect()
          return { x: r.x, y: r.y, width: r.width, height: r.height }
        })
        expect(layer).deep.equals({ x: 0, y: 0, width: 390, height: 844 })
        await ctx.checkpoint('tess-phone', { expect: [{ id: 'Tess layer' }] })
        await s.resize(1024)
        await waitForCss(session, '[data-testid="Tess layer"]')
        await s.resize(1025)
        await waitForCss(session, COLUMN)
        expect(await draft()).equals('Keep this draft')
        await s.tap('[aria-label="Close Tess"]')
        await s.waitGone(COLUMN)
      } finally {
        await s.session.close()
      }
    },
    'signed-out': async ctx => {
      const s = await openShell(ctx, false, '/sign-in')
      try {
        const { m, session } = s
        await waitForCss(session, '[aria-label="E-mail address"]')
        await s.waitGone(SIDEBAR)
        await s.waitGone(ASK_TESS)
        await ctx.checkpoint('signed-out', {
          expect: [{ id: 'navigation-sidebar', absent: true }]
        })
        await s.tap('[aria-label="About TeamStation"]')
        await s.tap('[aria-label="Close build information"]')
        await m.openLink({ link: s.origin + '/discover' })
        await waitForCss(session, '[data-testid="navigation-scenes"]')
        await s.waitGone(SIDEBAR)
      } finally {
        await s.session.close()
      }
    }
  }
})
