import { readFileSync, writeFileSync } from 'node:fs'

import { expect } from 'chai'

import type { Notification } from '../../../../src/common/notifications'
import { NETWORK_LOG_GAP, pageFor } from '../../../core/masonGap'
import { eventually, readJson } from '../../../core/readback'
import { defineE2e, type E2eContext, type WebSession } from '../../../core/spec'
import { recordScreen } from '../../../core/video'
import { exists } from '../../../core/webReads'
import {
  type CardBox,
  pixelsBelow,
  shadowDepths,
  widestApart
} from '../../../rigs/app-shell/cardShadowLogic'
import { clearSignInLimits, PHONE_WINDOW } from '../../../rigs/coach/coachApp'

const PENDING = '/api/v1/me/notifications'

/**
 * The open header menu's row `label`. maestro-d's browser driver ignores
 * `childOf`, so a text tap took the first "Notifications" on the page: on
 * Account, pushed over Notifications, that is the covered screen's title,
 * which takes no pointer events.
 */
const menuRow = (label: string): { css: string } => ({
  css: `[data-testid="header-menu-panel"] [role="button"][aria-label="${label}"]`
})

/** What the page says of its title: on the page, and in the header. */
interface Titles {
  /** How much of the page's own title shows below the header, 0 to 1. */
  page: number
  /** How strongly the header draws its copy, 0 to 1. */
  header: number
  /** Whether the header has a title of its own beside the copy. */
  own: boolean
  /** Where the page's title and its mode pills end, from the window's top. */
  titleBottom: number
  pillsBottom: number
}

async function titlesOf(session: WebSession): Promise<Titles> {
  return await session.web.evaluate(() => {
    const said = [...document.querySelectorAll<HTMLElement>('body *')].filter(
      node =>
        node.childElementCount === 0 &&
        node.textContent === 'Notifications' &&
        node.getBoundingClientRect().width > 0 &&
        getComputedStyle(node).visibility !== 'hidden'
    )
    const copy = document.querySelector('#headerHandoff')
    const isCopy = (node: Element): boolean =>
      node.closest('#headerHandoff') !== null
    const page = said.find(node => node.getAttribute('role') === 'heading')
    const pill = [
      ...document.querySelectorAll<HTMLElement>('[role="button"]')
    ].find(node => node.textContent === 'History')
    const box = page === undefined ? null : page.getBoundingClientRect()
    // The header is 48 px of glass over the top of the page.
    const shown =
      box === null ? 0 : (box.bottom - Math.max(box.top, 48)) / box.height
    return {
      page: Math.max(0, shown),
      header: said.some(isCopy) ? Number(getComputedStyle(copy!).opacity) : 0,
      own: said.some(node => node !== page && !isCopy(node)),
      titleBottom: box === null ? 0 : box.bottom,
      pillsBottom: pill === undefined ? 0 : pill.getBoundingClientRect().bottom
    }
  })
}

/** The words in view drawn in a font that is not the app's, icons aside. */
async function otherFonts(session: WebSession): Promise<string[]> {
  return await session.web.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('body *')]
      .filter(
        node =>
          [...node.childNodes].some(
            child => child.nodeType === 3 && child.textContent!.trim() !== ''
          ) &&
          node.getBoundingClientRect().width > 0 &&
          getComputedStyle(node).visibility !== 'hidden'
      )
      .map(node => ({
        font: getComputedStyle(node).fontFamily.replace(/["']/g, ''),
        words: node.textContent
      }))
      .filter(({ font }) => !/^(Space Grotesk|Material Symbols)/.test(font))
      .map(({ font, words }) => `${words}: ${font}`)
  )
}

/** Moves the page's scroller by `px` over a few frames, as a finger does. */
async function scrollPage(session: WebSession, px: number): Promise<void> {
  await session.web.evaluate((far: number) => {
    let scroller: HTMLElement | null =
      document.querySelector('[role="heading"]')
    while (
      scroller !== null &&
      !/auto|scroll/.test(getComputedStyle(scroller).overflowY)
    )
      scroller = scroller.parentElement
    scroller!.scrollBy({ top: far, behavior: 'smooth' })
  }, px)
  await session.m.waitForAnimationToEnd()
}

/**
 * Notifications' title: once on the page at its top, handed to the header as
 * the page scrolls up, and handed back when a mode with less in it clamps the
 * page to its top. A single notice's header says Notifications. The list and
 * the notice draw every word in the app's font.
 */
async function titleHandoff(ctx: E2eContext): Promise<void> {
  await ctx.fixture('pending-history')
  await clearSignInLimits(ctx)
  const session = await ctx.browser(PHONE_WINDOW)
  const { m } = session
  await m.openLink({ link: `${ctx.stack.origin}/` })
  await ctx.signIn('empty', m)
  await m.openLink({ link: `${ctx.stack.origin}/notifications` })
  await m.assertVisible({ text: 'No approvals are waiting for you.' })
  const says = async (page: number, header: number): Promise<void> => {
    await eventually(async () => {
      const titles = await titlesOf(session)
      expect(titles.page, 'the title on the page').closeTo(page, 0.02)
      expect(titles.header, 'its copy in the header').closeTo(header, 0.02)
      expect(titles.own, 'another title in the header').equals(false)
    })
  }
  await recordScreen(m, ctx.runDir, 'notifications-title', async () => {
    await m.tapOn({ text: '^History$' })
    await eventually(async () => {
      expect(
        await exists(session, '[data-testid^="notification-row-"]')
      ).equals(true)
    })
    await m.waitForAnimationToEnd()
    await ctx.checkpoint(
      'title-on-page',
      {
        expect: [{ text: '^Notifications$' }],
        readBack: async () => {
          await says(1, 0)
          expect(await otherFonts(session)).deep.equals([])
        }
      },
      m
    )
    // Just past the hand-off, which ends 24 px after the title has gone: the
    // pills are still partly in view.
    const { titleBottom } = await titlesOf(session)
    await scrollPage(session, titleBottom - 48 + 26)
    await ctx.checkpoint(
      'title-in-header',
      {
        expect: [{ text: '^Notifications$' }],
        readBack: async () => {
          await says(0, 1)
          expect((await titlesOf(session)).pillsBottom).above(60)
        }
      },
      m
    )
    await m.tapOn({ text: '^Pending$' })
    await m.assertVisible({ text: 'No approvals are waiting for you.' })
    await m.waitForAnimationToEnd()
    await ctx.checkpoint(
      'title-handed-back',
      {
        expect: [{ text: 'No approvals are waiting for you.' }],
        readBack: async () => {
          await says(1, 0)
        }
      },
      m
    )
    await m.tapOn({ text: '^History$' })
    await m.waitForAnimationToEnd()
    await m.tapOn({
      css: '[data-testid^="notification-row-"] [role="button"]',
      timeout: 30000
    })
    await eventually(async () => {
      expect(await session.web.url()).match(/\/notifications\/.+/)
    })
    await m.waitForAnimationToEnd()
    await ctx.checkpoint(
      'one-notice',
      {
        expect: [{ text: '^Notifications$' }],
        readBack: async () => {
          expect((await titlesOf(session)).own).equals(true)
          expect(await otherFonts(session)).deep.equals([])
        }
      },
      m
    )
  })
  await session.close()
}

/** The end of the page: its cards from the top down, and what is below them. */
interface PageEnd {
  cards: CardBox[]
  /** Where the tab bar starts and the page's content ends, from the window's top. */
  bar: number
  end: number
}

/** Scrolls the page to its end, and reads what is there. */
async function toPageEnd(session: WebSession): Promise<PageEnd> {
  return await session.web.evaluate(() => {
    let scroller: HTMLElement | null =
      document.querySelector('[role="heading"]')
    while (
      scroller !== null &&
      !/auto|scroll/.test(getComputedStyle(scroller).overflowY)
    )
      scroller = scroller.parentElement
    const page = scroller!
    page.scrollTop = page.scrollHeight
    const top = page.getBoundingClientRect().top - page.scrollTop
    const rows = [
      ...document.querySelectorAll('[data-testid^="notification-row-"]')
    ]
    return {
      cards: rows
        .map(row => {
          const box = row.getBoundingClientRect()
          return { left: box.left, right: box.right, bottom: box.bottom }
        })
        .filter(box => box.right > box.left)
        .sort((a, b) => a.bottom - b.bottom),
      bar: document
        .querySelector('[data-testid="tab-bar-capsule"]')!
        .getBoundingClientRect().top,
      end: top + page.scrollHeight
    }
  })
}

/**
 * The last card of the list shows the bottom shadow the card above it shows,
 * in the pixels the browser drew, and the page ends one card margin over the
 * tab bar. A row draws nothing outside its own box, so the shadow is there
 * only while the last row holds the space below its card.
 */
async function lastCardShadow(ctx: E2eContext): Promise<void> {
  await ctx.fixture('pending-history')
  await clearSignInLimits(ctx)
  const session = await ctx.browser(PHONE_WINDOW)
  const { m } = session
  await m.openLink({ link: `${ctx.stack.origin}/` })
  await ctx.signIn('small', m)
  await m.openLink({ link: `${ctx.stack.origin}/notifications` })
  await eventually(async () => {
    expect((await toPageEnd(session)).cards).has.length(3)
  }, 30000)
  await m.waitForAnimationToEnd()
  // The list measures its rows as they show, which can move the page's end.
  let found = await toPageEnd(session)
  await eventually(async () => {
    const was = found
    found = await toPageEnd(session)
    expect(found, 'the page’s end holds still').deep.equals(was)
  })
  const path = ctx.artifact('last-card.png')
  await m.takeScreenshot({ path })
  expect(await toPageEnd(session), 'as it was drawn').deep.equals(found)
  const shot = readFileSync(path)
  const [above, last] = found.cards
    .slice(-2)
    .map(card => pixelsBelow(shot, PHONE_WINDOW.width, card))
  writeFileSync(
    ctx.artifact('last-card.json'),
    JSON.stringify({ ...found, above, last }, null, 2)
  )
  const { bottom } = found.cards[2]
  expect(found.bar - bottom, 'the last card to the tab bar').closeTo(16, 1)
  expect(found.end - bottom, 'the last card to the page’s end').closeTo(
    PHONE_WINDOW.height - found.bar + 16,
    1
  )
  for (const depth of shadowDepths(above))
    expect(depth, 'the shadow of the card above').least(8)
  for (const depth of shadowDepths(last))
    expect(depth, 'the last card’s shadow').least(8)
  expect(
    widestApart(last, above),
    'the last card’s shadow against the one above'
  ).most(3)
  await session.close()
}

export default defineE2e({
  id: 'app-shell/notifications/pending-history',
  title: 'Resolved history leaves Pending and the bell responsive',
  kind: 'e2e',
  covers: [
    'src/server/notifications/inbox.ts',
    'src/server/notifications/pendingRequests.ts',
    'src/server/notifications/inboxPage.ts',
    'src/server/notifications/inboxProjection.ts',
    'src/app/screens/NotificationsScreen.tsx'
  ],
  stack: 'isolated',
  fixtures: ['pending-history'],
  exclusive: false,
  surfaces: { 'web-chromium': { devices: [] } },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 5,
  guards: [],
  faults: ['api-500'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'title-handoff': titleHandoff,
    'last-card-shadow': lastCardShadow,
    'resolved-history': async ctx => {
      const world = await ctx.fixture('pending-history')
      const { signInTestAccount } =
        await import('../../../../src/test/passwordFixtures')
      const lines: string[] = []
      try {
        for (const role of ['small', 'empty', 'paged']) {
          await clearSignInLimits(ctx)
          const session = await ctx.browser(PHONE_WINDOW)
          const requests = new Map<
            string,
            { path: string; at: number; status?: number }
          >()
          const timings: Array<{ path: string; ms: number; status: number }> =
            []
          const failures: string[] = []
          const active = new Set<string>()
          const cdp = await pageFor(session, NETWORK_LOG_GAP).createCDPSession()
          await cdp.send('Network.enable')
          cdp.on('Network.requestWillBeSent', event => {
            const url = new URL(event.request.url)
            if (
              event.request.method === 'GET' &&
              (url.pathname === PENDING ||
                url.pathname === `${PENDING}/summary`)
            ) {
              active.add(event.requestId)
              requests.set(event.requestId, {
                path: url.pathname + url.search,
                at: event.timestamp
              })
            }
          })
          cdp.on('Network.responseReceived', event => {
            const request = requests.get(event.requestId)
            if (request != null) request.status = event.response.status
          })
          cdp.on('Network.loadingFinished', event => {
            active.delete(event.requestId)
            const request = requests.get(event.requestId)
            if (request != null)
              timings.push({
                path: request.path,
                ms: Math.round((event.timestamp - request.at) * 1000),
                status: request.status ?? 0
              })
          })
          cdp.on('Network.loadingFailed', event => {
            active.delete(event.requestId)
            if (requests.has(event.requestId)) failures.push(event.errorText)
          })
          try {
            await session.m.openLink({ link: `${ctx.stack.origin}/` })
            await ctx.signIn(role, session.m)
            const token = await signInTestAccount(
              `${ctx.stack.origin}/api/v1`,
              world.accounts[role]
            )
            const headers = { authorization: `Bearer ${token}` }
            const read = async (): Promise<{
              items: Notification[]
              hasPending: boolean
              nextCursor: string | null
            }> =>
              (await readJson(ctx.stack.origin, PENDING, { headers })) as {
                items: Notification[]
                hasPending: boolean
                nextCursor: string | null
              }
            const open = async (): Promise<void> => {
              await session.m.tapOn({ text: 'Account, .*' })
              await session.m.tapOn(menuRow('Notifications'))
            }
            await open()
            const first = await read()
            expect(first.items).has.length(
              role === 'small' ? 3 : role === 'empty' ? 0 : 25
            )
            expect(first.hasPending).equals(role !== 'empty')
            await ctx.checkpoint(`${role}-pending`, {
              expect:
                role === 'empty'
                  ? [
                      { text: 'No approvals are waiting for you.' },
                      { id: 'notification-pending-dot', absent: true }
                    ]
                  : [{ id: `notification-row-${first.items[0].requestId}` }],
              readBack: async () => {
                const summary = (await readJson(
                  ctx.stack.origin,
                  `${PENDING}/summary`,
                  { headers }
                )) as { hasPending: boolean }
                expect(summary.hasPending).equals(first.hasPending)
              }
            })
            if (role === 'small') {
              expect(first.items.map(row => row.id).sort()).deep.equals(
                [
                  world.ids.recordingUpload,
                  world.ids.playerAddRejected,
                  world.ids.umpireMissingSlots
                ].sort()
              )
              const dismissible = first.items.find(
                row => row.type === 'playerAddRejected'
              )!
              await session.m.scrollUntilVisible({
                element: { id: `notification-row-${dismissible.requestId}` }
              })
              await session.m.tapOn({ text: `Dismiss ${dismissible.title}` })
              await eventually(async () => {
                expect((await read()).items).has.length(2)
              })
              await ctx.checkpoint('dismissed', {
                expect: [
                  {
                    id: `notification-row-${dismissible.requestId}`,
                    absent: true
                  },
                  { id: 'notification-pending-dot' }
                ]
              })
              await eventually(async () => {
                expect(active.size).equals(0)
              })
              await session.m.tapOn({ text: 'Account, .*' })
              await session.m.tapOn(menuRow('Account'))
              await open()
              await ctx.checkpoint('returned-to-pending', {
                readBack: async () => {
                  expect((await read()).items).has.length(2)
                }
              })
            }
            if (role === 'paged') {
              expect(first.nextCursor).not.equals(null)
              const last = world.ids.pagedActive.split(',').sort().at(-1)!
              // The browser driver's scrollUntilVisible stops at ten scrolls;
              // a page of full invitation cards takes more than that.
              for (let step = 0; step < 40; step++) {
                const visible = await session.web.evaluate((id: string) => {
                  const row = document.querySelector(
                    `[data-testid="notification-row-${id}"]`
                  )
                  if (row == null) return false
                  const rect = row.getBoundingClientRect()
                  return (
                    rect.top >= 50 && rect.bottom <= window.innerHeight - 90
                  )
                }, last)
                if (visible) break
                await session.m.scroll({ direction: 'DOWN' })
              }
              expect(
                timings.some(row => row.path.includes('cursor=')),
                'the browser fetched its second page'
              ).equals(true)
              const next = (await readJson(
                ctx.stack.origin,
                `${PENDING}?cursor=${encodeURIComponent(first.nextCursor!)}`,
                { headers }
              )) as { items: Notification[] }
              expect(
                [...first.items, ...next.items].map(row => row.requestId).sort()
              ).deep.equals(world.ids.pagedActive.split(',').sort())
              lines.push(
                JSON.stringify({
                  role,
                  firstPage: first.items.length,
                  secondPage: next.items.length
                })
              )
              await ctx.checkpoint('second-page', {
                expect: [{ id: `notification-row-${last}` }]
              })
            }
            await eventually(async () => {
              expect(
                active.size,
                'all observed notification reads finished'
              ).equals(0)
              expect(timings.some(row => row.path === PENDING)).equals(true)
              expect(
                timings.some(row => row.path === `${PENDING}/summary`)
              ).equals(true)
            })
            expect(
              failures,
              'no failed first request hidden by retries'
            ).deep.equals([])
            for (const timing of timings) {
              expect(timing.status, timing.path).equals(200)
              expect(timing.ms, timing.path).lessThan(2000)
            }
          } catch (error) {
            await session.m
              .takeScreenshot({ path: ctx.artifact(`${role}-failed.png`) })
              .catch(() => undefined)
            throw error
          } finally {
            lines.push(
              JSON.stringify({ role, resolved: 1000, timings, failures })
            )
            await session.close()
          }
        }
      } finally {
        writeFileSync(
          ctx.artifact('pending-history-requests.log'),
          lines.join('\n') + '\n'
        )
      }
    },
    'sent-history': async ctx => {
      const world = await ctx.fixture('pending-history')
      const { signInTestAccount } =
        await import('../../../../src/test/passwordFixtures')
      const lines: string[] = []
      try {
        for (const role of ['sent', 'history', 'information', 'inaccessible']) {
          await clearSignInLimits(ctx)
          const session = await ctx.browser(PHONE_WINDOW)
          const timings: Array<{ path: string; ms: number; status: number }> =
            []
          const pending = new Map<
            string,
            { path: string; at: number; status: number }
          >()
          const failures: string[] = []
          const cdp = await pageFor(session, NETWORK_LOG_GAP).createCDPSession()
          await cdp.send('Network.enable')
          cdp.on('Network.requestWillBeSent', event => {
            const url = new URL(event.request.url)
            if (
              event.request.method === 'GET' &&
              url.pathname.startsWith(PENDING)
            )
              pending.set(event.requestId, {
                path: url.pathname + url.search,
                at: event.timestamp,
                status: 0
              })
          })
          cdp.on('Network.responseReceived', event => {
            const row = pending.get(event.requestId)
            if (row != null) row.status = event.response.status
          })
          cdp.on('Network.loadingFinished', event => {
            const row = pending.get(event.requestId)
            if (row != null) {
              timings.push({
                path: row.path,
                status: row.status,
                ms: Math.round((event.timestamp - row.at) * 1000)
              })
              pending.delete(event.requestId)
            }
          })
          cdp.on('Network.loadingFailed', event => {
            if (pending.has(event.requestId)) {
              failures.push(event.errorText)
              pending.delete(event.requestId)
            }
          })
          try {
            await session.m.openLink({ link: ctx.stack.origin + '/' })
            await ctx.signIn(role, session.m)
            const token = await signInTestAccount(
              ctx.stack.origin + '/api/v1',
              world.accounts[role]
            )
            const headers = { authorization: `Bearer ${token}` }
            const read = async (
              query: string
            ): Promise<{
              items: Notification[]
              hasPending: boolean
              nextCursor: string | null
            }> => {
              const at = performance.now()
              const value = (await readJson(ctx.stack.origin, PENDING + query, {
                headers
              })) as {
                items: Notification[]
                hasPending: boolean
                nextCursor: string | null
              }
              const ms = Math.round(performance.now() - at)
              lines.push(
                JSON.stringify({
                  role,
                  kind: 'authenticated-http',
                  query,
                  ms,
                  items: value.items.length,
                  hasPending: value.hasPending,
                  nextCursor: value.nextCursor != null
                })
              )
              expect(ms, role + query).lessThan(5000)
              const summary = (await readJson(
                ctx.stack.origin,
                PENDING + '/summary',
                { headers }
              )) as { hasPending: boolean }
              expect(value.hasPending).equals(summary.hasPending)
              return value
            }
            await session.m.tapOn({ text: 'Account, .*' })
            await session.m.tapOn(menuRow('Notifications'))
            for (const mode of ['Sent', 'History', 'Pending']) {
              await session.m.tapOn({ text: `^${mode}$` })
              const query =
                mode === 'Pending'
                  ? ''
                  : mode === 'Sent'
                    ? '?sent=1'
                    : '?history=1'
              const first = await read(query)
              await ctx.checkpoint(`${role}-${mode.toLowerCase()}`, {
                expect: [
                  { text: 'Cannot reach TeamStation.*', absent: true },
                  { text: '^Retry notifications$', absent: true },
                  ...(first.items.length === 0
                    ? [
                        {
                          text:
                            mode === 'Pending'
                              ? 'No approvals are waiting for you.'
                              : mode === 'Sent'
                                ? 'No sent invitations are waiting for approval.'
                                : 'No resolved notifications yet.'
                        }
                      ]
                    : [{ id: `notification-row-${first.items[0].requestId}` }])
                ]
              })
              if (first.nextCursor != null) {
                const second = await read(
                  query +
                    (query === '' ? '?' : '&') +
                    'cursor=' +
                    encodeURIComponent(first.nextCursor)
                )
                const ids = [...first.items, ...second.items].map(
                  r => r.requestId
                )
                expect(new Set(ids).size).equals(ids.length)
                expect(second.items.length).greaterThan(0)
                // Exercise actual list-driven pagination, not only an API cursor.
                const secondId = second.items[0].requestId
                for (let step = 0; step < 40; step++) {
                  if (
                    await session.web.evaluate(
                      (id: string) =>
                        document.querySelector(
                          `[data-testid="notification-row-${id}"]`
                        ) != null,
                      secondId
                    )
                  )
                    break
                  await session.m.scroll({ direction: 'DOWN' })
                }
                await ctx.checkpoint(`${role}-${mode.toLowerCase()}-next`, {
                  expect: [{ id: `notification-row-${secondId}` }]
                })
                await eventually(async () => {
                  expect(
                    timings.some(row => {
                      const params = new URL(row.path, ctx.stack.origin)
                        .searchParams
                      return (
                        params.has('cursor') &&
                        params.has('sent') === (mode === 'Sent') &&
                        params.has('history') === (mode === 'History')
                      )
                    })
                  ).equals(true)
                })
              }
              const late = await read(
                query +
                  (query === '' ? '?' : '&') +
                  'cursor=' +
                  encodeURIComponent('1|2999-01-01T00:00:00.000Z|z')
              )
              expect(late.items).deep.equals([])
              expect(late.nextCursor).equals(null)
            }
            await eventually(async () => {
              expect(pending.size).equals(0)
            })
            expect(failures).deep.equals([])
            for (const row of timings) {
              expect(row.status, row.path).equals(200)
              expect(row.ms, row.path).lessThan(5000)
            }
          } finally {
            lines.push(
              JSON.stringify({
                role,
                kind: 'browser-network',
                timings,
                failures
              })
            )
            await session.close()
          }
        }
      } finally {
        writeFileSync(
          ctx.artifact('sent-history-requests.log'),
          lines.join('\n') + '\n'
        )
      }
    }
  }
})
