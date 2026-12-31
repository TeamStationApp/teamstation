import { expect } from 'chai'

import { eventually } from '../../../core/readback'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import {
  expectStored,
  placeRow,
  reelViewsStored,
  ROW
} from '../../../rigs/platform/sponsorEvents'
import {
  acceptReel,
  recordedReelGame,
  sponsorSetup
} from '../../../rigs/platform/sponsorGame'
import {
  holdReel,
  REEL_LEAD_SEC,
  reelPlayedFor
} from '../../../rigs/platform/sponsorReelPlay'

/** The sponsor row's heading, as the page shows it. */
const ROW_TITLE = ROW.title

/**
 * Sponsor analytics on the web (#220): on the `sponsors` world, with a
 * recorded reel game and an American League row on the Yankees Schedule,
 * the Yankees player watches the reel past 5 s twice, keeps the
 * row on screen 6 s and taps it, then has it on screen 2 s, scrolls away and
 * back for 5 s; signed out, the public Yankees page keeps the row on screen
 * 6 s and it is tapped. `analytics.events` then holds two reel views with
 * the player's id, three row views (two the player's, one with the device
 * id), two taps (the player's and the device's), and nothing for the 2 s
 * stay. The iPhone app's run is `platform/analytics/sponsor-events-app`.
 */

const DESKTOP = { width: 1280, height: 800 }

const wait = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * Opens the game's card on the recording at `sec`: the card plays from the
 * link's time by itself. Answers once the picture plays.
 */
async function openAt(
  ctx: HarnessContext,
  web: WebSession,
  link: { gameId: string; video: string },
  sec: number
): Promise<void> {
  await web.m.openLink({
    link: `${ctx.stack.origin}/games/${link.gameId}?video=${link.video}&t=${Math.max(0, sec).toFixed(1)}`
  })
  await eventually(async () => {
    const playing = await web.web.evaluate(() =>
      [...document.querySelectorAll('video')].some(
        one =>
          one.closest('[data-testid="sponsor-reel"]') === null &&
          !one.paused &&
          one.readyState >= 2
      )
    )
    expect(playing, 'the game is playing').equals(true)
  }, 60_000)
}

/** Scrolls the page's scroller so the row is in sight, or far out of it. */
async function scrollRow(web: WebSession, inSight: boolean): Promise<void> {
  await web.m.evalBrowserScript({
    script: `const row = document.querySelector('[data-testid="sponsored-schedule-row"]')
      let scroller = row
      while (scroller != null && !(scroller.scrollHeight > scroller.clientHeight + 1 &&
        ['auto', 'scroll'].includes(getComputedStyle(scroller).overflowY)))
        scroller = scroller.parentElement
      const page = scroller != null ? scroller : document.scrollingElement
      if (${String(inSight)}) { if (row != null) row.scrollIntoView({ block: 'center' }) }
      else page.scrollTop = page.scrollHeight
      page.dispatchEvent(new Event('scroll'))
      return 'scrolled'`
  })
  await wait(500)
}

/** Whether the row is at least half in the window. */
async function rowInSight(web: WebSession): Promise<boolean> {
  return await web.web.evaluate(() => {
    const row = document.querySelector('[data-testid="sponsored-schedule-row"]')
    if (row == null) return false
    const box = row.getBoundingClientRect()
    const seen = Math.min(box.bottom, window.innerHeight) - Math.max(box.top, 0)
    return seen >= box.height / 2
  })
}

/**
 * Taps the row, with the page's `window.open` kept as a record rather than
 * opened (a page script, set before the tap), and reads what it was asked.
 */
async function tapRow(web: WebSession): Promise<void> {
  await web.m.evalBrowserScript({
    script: `window.opened = []
      window.open = (...args) => { window.opened.push(args); return null }
      return 'recording'`
  })
  await web.m.tapOn({ css: '[data-testid="sponsored-schedule-row"]' })
  await eventually(async () => {
    const opened = await web.web.evaluate(
      () => (window as unknown as { opened: unknown[][] }).opened
    )
    expect(opened).deep.equals([[ROW.url, '_blank', 'noopener']])
  }, 15_000)
}

/** Sends what the page has queued, as leaving it does. */
async function flushPage(web: WebSession): Promise<void> {
  await web.m.evalBrowserScript({
    script: "window.dispatchEvent(new Event('pagehide')); return 'sent'"
  })
  await wait(1000)
}

async function onWeb(ctx: HarnessContext): Promise<void> {
  const setup = await sponsorSetup(ctx)
  // The generated media first: without them nothing below can run.
  const rowId = await placeRow(ctx, setup)
  await acceptReel(ctx, setup)
  const game = await recordedReelGame(ctx, setup)
  const player = setup.world.accounts.yankeesPlayer

  const web = await ctx.browser(DESKTOP, { h264: true })
  await web.m.openLink({ link: `${ctx.stack.origin}/sign-in` })
  await ctx.signIn('yankeesPlayer')

  // The reel, past five seconds of the game's clock, then again from its
  // start on another link. Each is opened before the reel comes on.
  const card = { gameId: setup.gameId, video: game.video }
  await openAt(ctx, web, card, game.startSec - REEL_LEAD_SEC)
  await reelPlayedFor(web)
  // Held, or the reel ends while the checkpoint looks at the page.
  await holdReel(web)
  await ctx.checkpoint('reel-viewed', {
    expect: [{ id: 'sponsor-reel' }],
    readBack: async () => {
      await reelViewsStored(setup, 1)
    }
    // No golden: where the game is held differs from run to run; the reel
    // shown and the stored events are what this checks.
  })
  await openAt(ctx, web, card, game.startSec - REEL_LEAD_SEC - 1)
  // Left as soon as it is a view: leaving the page must not lose it.
  await reelPlayedFor(web)

  // The row: 6 s and a tap; then 2 s, away, and back for 5 s.
  await web.m.openLink({
    link: `${ctx.stack.origin}/teams/${setup.world.ids.yankees}?tab=schedule`
  })
  await web.m.assertVisible({ text: ROW_TITLE, timeout: 45_000 })
  await scrollRow(web, true)
  expect(await rowInSight(web), 'the row on screen').equals(true)
  await wait(6500)
  await ctx.checkpoint('row-viewed', {
    expect: [{ text: ROW_TITLE }, { text: ROW.message }]
    // No golden: the sponsor row plays its reel behind its text while it is
    // framed; the row shown and the stored events are what this checks.
  })
  await tapRow(web)
  await scrollRow(web, false)
  expect(await rowInSight(web), 'the row scrolled away').equals(false)
  await wait(1000)
  await scrollRow(web, true)
  expect(await rowInSight(web)).equals(true)
  // Short of 5 s, with room for two slow page calls before it ends.
  await wait(1500)
  await scrollRow(web, false)
  expect(await rowInSight(web)).equals(false)
  await wait(3000)
  await scrollRow(web, true)
  await wait(5500)
  await flushPage(web)
  await web.close()

  // Signed out: the public page, 6 s and a tap.
  const visitor = await ctx.browser(DESKTOP)
  await visitor.m.openLink({
    link: `${ctx.stack.origin}/teams/${setup.world.ids.yankees}?tab=schedule`
  })
  await visitor.m.assertVisible({ text: ROW_TITLE, timeout: 45_000 })
  await scrollRow(visitor, true)
  await wait(6500)
  await tapRow(visitor)
  await flushPage(visitor)
  await ctx.checkpoint('events-stored', {
    expect: [{ text: ROW_TITLE }],
    readBack: async () => {
      await expectStored(ctx, setup, {
        player: player.userId,
        row: rowId,
        reel: game.placement
      })
    }
  })
}

export default defineHarness({
  id: 'platform/analytics/sponsor-events',
  title:
    'On the web, sponsor reel views, sponsored row views and taps are recorded with the viewer, or the device when signed out',
  kind: 'e2e',
  covers: [
    'src/common/observability/contract.ts',
    'src/app/player/sponsors/useReelViews.ts',
    'src/app/sponsors/viewTimers.ts',
    'src/app/sponsors/sponsorRowEvents.ts',
    'src/app/sponsors/SponsoredScheduleRow.tsx',
    'src/app/components/usePagedFollow.ts',
    'src/app/observability/AnalyticsContext.tsx'
  ],
  stack: 'isolated',
  fixtures: ['sponsors'],
  exclusive: false,
  surfaces: {
    'web-chromium': {
      devices: [],
      // It plays the recording and the reel over it, both H.264.
      browser: { role: 'browser', needs: ['video'], codecs: ['h264'] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  sendsNoMail: true,
  minutes: 8,
  guards: [],
  faults: ['blank-screen', 'hidden-element'],
  manual: false,
  scenarios: {
    web: onWeb
  }
})
