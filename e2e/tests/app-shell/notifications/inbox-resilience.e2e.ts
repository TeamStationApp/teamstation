import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import { NETWORK_LOG_GAP, pageFor } from '../../../core/masonGap'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  answer,
  type Api,
  apiAs,
  CREATION_CLOCK,
  type CreationPage,
  openPage,
  rows,
  until
} from '../../../rigs/people/creationWeb'
import { containing, cssString } from '../../../rigs/people/creationWebLogic'

/**
 * The inbox of Demo Visitors' administrator (`standaloneAdmin`) on the
 * `group-review` world (`src/server/dev/fixtures/leaguePair.ts`), who has more
 * than twenty-five pending invitations from Demo Regular, all with the same
 * title: repeated bell taps keep one entry, a loaded second page stays when
 * the inbox is shown again, and a lost connection or a refused decision
 * leaves what was loaded. The offline and refused answers are maestro-d's
 * (`blockNetwork`, `mockNetwork`), in this browser only.
 */

const WORLD = 'group-review'
const CLOCK = { clock: CREATION_CLOCK }

/** One scenario's inbox: its world, its owner's API and one invitation. */
interface Inbox {
  world: FixtureManifest
  owner: Api
  /** The newest pending invitation, and the title every one of them has. */
  request: string
  title: string
}

async function inboxOf(ctx: HarnessContext): Promise<Inbox> {
  const world = await ctx.fixture(WORLD)
  const owner = await apiAs(ctx, world.accounts.standaloneAdmin)
  const request = world.ids.pendingParticipations.split(',').at(-1)!
  const { title } = await answer<{ title: string }>(
    await owner('GET', `/me/notifications/${request}`),
    200,
    'The invitation, read by its team'
  )
  return { world, owner, request, title }
}

/**
 * Shows the inbox again, from another of its pages: chosen again, it reads
 * every page it holds again, as a person who looks away and back sees.
 */
async function showInboxAgain(page: CreationPage): Promise<void> {
  await page.press('Sent')
  await page.press('Pending')
}

/** The inbox list's scroll offset, and whether it can go further down. */
async function listPosition(
  page: CreationPage
): Promise<{ top: number; end: boolean }> {
  return await page.web.web.evaluate(() => {
    const scroller = [...document.querySelectorAll<HTMLElement>('*')]
      .filter(node => {
        const { overflowY } = getComputedStyle(node)
        return (
          (overflowY === 'auto' || overflowY === 'scroll') &&
          node.scrollHeight > node.clientHeight
        )
      })
      .sort((a, b) => b.clientHeight - a.clientHeight)[0]
    if (scroller == null) return { top: 0, end: true }
    return {
      top: scroller.scrollTop,
      end:
        scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2
    }
  })
}

/** Scrolls the list back to its top. */
async function toTop(page: CreationPage): Promise<void> {
  for (let step = 0; step < 80; step++) {
    if ((await listPosition(page)).top <= 0) return
    await page.m.scroll({ direction: 'UP' })
  }
}

/**
 * The rows with `title`'s Accept that mount on the way from the top of the
 * list to its end. Rows mount near the screen, so a count is of those seen
 * on the way, as a person scrolling sees them.
 */
async function rowsSeen(page: CreationPage, title: string): Promise<number> {
  await toTop(page)
  const seen = new Set<string>()
  let still = 0
  for (let step = 0; step < 120 && still < 3; step++) {
    const mounted = await page.web.web.evaluate(
      (wanted: string) =>
        [...document.querySelectorAll('[data-testid^="notification-row-"]')]
          .filter(row =>
            [...row.querySelectorAll('[aria-label]')].some(
              node => node.getAttribute('aria-label') === `Accept ${wanted}`
            )
          )
          .map(row => row.getAttribute('data-testid')!),
      title
    )
    for (const row of mounted) seen.add(row)
    const before = await listPosition(page)
    await page.m.scroll({ direction: 'DOWN' })
    const after = await listPosition(page)
    // The end of the list, after the next page has had time to arrive.
    still = after.end && after.top === before.top ? still + 1 : 0
  }
  return seen.size
}

/** Scrolls down the list until the control `css` is on screen. */
async function bringIntoView(page: CreationPage, css: string): Promise<void> {
  await toTop(page)
  for (let step = 0; step < 120; step++) {
    const shown = await page.web.web.evaluate((wanted: string) => {
      const node = document.querySelector(wanted)
      if (node == null) return false
      const bounds = node.getBoundingClientRect()
      return bounds.top >= 50 && bounds.bottom <= window.innerHeight
    }, css)
    if (shown) return
    await page.m.scroll({ direction: 'DOWN' })
  }
  throw new Error(`${css} never came into view`)
}

/**
 * E8/E10: repeated bell taps keep one inbox entry, and one Back returns to
 * the Home screen it came from.
 */
async function oneEntryPerTap(ctx: HarnessContext): Promise<void> {
  const { title } = await inboxOf(ctx)
  const owner = await openPage(ctx, 'standaloneAdmin', CLOCK)
  try {
    await owner.go('/')
    await owner.text('Your Home')
    for (let tap = 0; tap < 4; tap++) await owner.openNotifications()
    await owner.text(title)
    await ctx.checkpoint(
      'inbox-open',
      { expect: [{ text: containing(title) }] },
      owner.m
    )
    await owner.press('Back')
    await owner.text('Your Home')
    await ctx.checkpoint(
      'one-back-home',
      { expect: [{ text: containing('Your Home') }] },
      owner.m
    )
  } finally {
    await owner.close()
  }
}

/**
 * E10: an inbox of more than twenty-five real pending requests keeps its
 * loaded second page when it is shown again.
 */
async function secondPage(ctx: HarnessContext): Promise<void> {
  const inbox = await inboxOf(ctx)
  const { title } = inbox
  const listed = await answer<{
    items: Array<{ requestId: string; title: string }>
  }>(
    await inbox.owner('GET', '/me/notifications?limit=100'),
    200,
    "The owner's inbox"
  )
  const titled = listed.items.filter(item => item.title === title)
  expect(titled.length).greaterThan(25)
  const owner = await openPage(ctx, 'standaloneAdmin', CLOCK)
  const cdp = await pageFor(owner.web, NETWORK_LOG_GAP).createCDPSession()
  try {
    const cursorReads: string[] = []
    await cdp.send('Network.enable')
    cdp.on('Network.responseReceived', event => {
      const { url } = event.response
      if (url.includes('/me/notifications?') && url.includes('cursor='))
        cursorReads.push(url)
    })
    await owner.go('/notifications')
    await owner.text(title)
    const loadedCount = await rowsSeen(owner, title)
    expect(loadedCount).greaterThan(25)
    const readsBefore = cursorReads.length
    await showInboxAgain(owner)
    // Shown again, it reads its second page again.
    await until('the second page to be read again', async () =>
      cursorReads.length > readsBefore ? true : undefined
    )
    expect(await rowsSeen(owner, title)).equals(loadedCount)
    await ctx.checkpoint(
      'second-page-kept',
      {
        expect: [{ text: containing(title) }],
        readBack: async () => {
          expect(
            await rows(
              ctx,
              "SELECT id FROM group_requests WHERE id = ANY($1) AND status = 'pending'",
              [titled.map(item => item.requestId)]
            )
          ).length(titled.length)
        }
      },
      owner.m
    )
  } finally {
    await cdp.detach().catch(() => undefined)
    await owner.close()
  }
}

/**
 * E12: with no connection the inbox reads again and keeps what it held under
 * the offline banner; a refused Accept leaves the card, says why and can be
 * pressed again; the invitation's own page, opened by its address, still
 * offers Accept.
 */
async function transportFailures(ctx: HarnessContext): Promise<void> {
  const { request, title } = await inboxOf(ctx)
  const owner = await openPage(ctx, 'standaloneAdmin', CLOCK)
  const { m } = owner
  try {
    await owner.go('/notifications')
    await owner.text(title)
    // No signal: the inbox's reads fail in the browser, before any server.
    await m.blockNetwork({ patterns: ['*/api/v1/me/notifications*'] })
    await showInboxAgain(owner)
    await owner.text('Offline. Edits will send')
    await owner.text(title)
    await ctx.checkpoint(
      'offline-keeps-inbox',
      {
        expect: [
          { text: containing('Offline. Edits will send') },
          { text: containing(title) }
        ]
      },
      m
    )
    await m.clearNetworkMocks()
    // The decision refused, as when another administrator decided first.
    await m.mockNetwork({
      url: `*/api/v1/relationship-requests/${request}/accept`,
      method: 'POST',
      response: {
        status: 409,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          code: 'conflict',
          message: 'This request was already decided'
        })
      }
    })
    const accept = `[data-testid="notification-row-${request}"] [aria-label=${cssString(`Accept ${title}`)}]`
    await bringIntoView(owner, accept)
    await m.tapOn({ css: accept })
    await owner.text('This request was already decided')
    await owner.text(title)
    await ctx.checkpoint(
      'refused-keeps-card',
      {
        expect: [
          { text: containing('This request was already decided') },
          { text: containing(title) }
        ],
        readBack: async () => {
          const [row] = await rows(
            ctx,
            'SELECT status FROM group_requests WHERE id = $1',
            [request]
          )
          expect(row?.status).equals('pending')
        }
      },
      m
    )
    await m.clearNetworkMocks()
    // The detail, opened by its address, keeps Accept invitation. Kept on
    // show, it reads again only on the bell's notice;
    // groupCreation.test.tsx pins the saved invitation offline, its
    // disabled decisions and the refusal.
    await owner.go(`/notifications/${request}`)
    await owner.text('Accept invitation')
    await ctx.checkpoint(
      'detail-by-address',
      { expect: [{ text: 'Accept invitation' }] },
      m
    )
  } finally {
    await m.clearNetworkMocks().catch(() => undefined)
    await owner.close()
  }
}

export default defineHarness({
  id: 'app-shell/notifications/inbox-resilience',
  title:
    'The inbox keeps one entry per bell tap, its second page, and what it loaded through lost and refused answers',
  kind: 'e2e',
  covers: [
    'src/app/screens/NotificationsScreen.tsx',
    'src/server/routes/notifications.ts',
    'src/server/notifications/inbox.ts',
    'src/server/notifications/inboxPage.ts',
    'src/server/notifications/pendingRequests.ts',
    'src/app/sync/useOffline.ts'
  ],
  stack: 'isolated',
  fixtures: [WORLD],
  exclusive: false,
  surfaces: { 'web-chromium': { devices: [] } },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 10,
  guards: [],
  faults: [
    'api-500',
    'api-hang',
    'api-garbage',
    'wrong-data',
    'hidden-element',
    'blank-screen'
  ],
  manual: false,
  scenarios: {
    'one-entry-per-tap': oneEntryPerTap,
    'second-page': secondPage,
    'transport-failures': transportFailures
  }
})
