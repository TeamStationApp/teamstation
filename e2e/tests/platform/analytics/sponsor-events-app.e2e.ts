import { signedOutUnlessAs } from '../../../core/accountSession'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { appLink, openInApp } from '../../../rigs/app/pointAtStack'
import { seedGolden } from '../../../rigs/platform/seedMasks'
import {
  expectStored,
  placeRow,
  reelViewsStored,
  rowPictured,
  rowTapsStored
} from '../../../rigs/platform/sponsorEvents'
import {
  acceptReel,
  recordedReelGame,
  REEL_MS,
  sponsorSetup
} from '../../../rigs/platform/sponsorGame'

/**
 * Sponsor analytics in the iPhone app (#220): the web's viewing in
 * `platform/analytics/sponsor-events`, on the phone. Signed out first, the
 * public Yankees Schedule keeps the American League's row on screen 6 s and
 * it is tapped (Safari opens its address); then the Yankees player, signed
 * in, watches the reel for 6 s twice, keeps the row on screen 6 s, swipes it
 * away, has it back under 5 s, swipes it away and back for 5 s, and taps it,
 * which leaves the app and so sends what it has queued. The stored events
 * are the web's: two reel views, three row views, two taps.
 */

const wait = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

const ROW_ID = 'sponsored-schedule-row'

async function onIosApp(ctx: HarnessContext): Promise<void> {
  const setup = await sponsorSetup(ctx)
  // The generated media first: without them nothing below can run.
  const rowId = await placeRow(ctx, setup)
  await acceptReel(ctx, setup)
  const game = await recordedReelGame(ctx, setup)
  const appId = ctx.app('teamstation-ios')
  const device = await ctx.attach('phone', { appId })
  const open = async (path: string): Promise<void> => {
    await openInApp(device, appId, appLink(path))
  }
  const schedule = `teams/${setup.world.ids.yankees}?tab=schedule`

  /**
   * Taps the row until Safari has its address: a tap while an older page of
   * the Schedule lands can find the row moved from under it. On an iPhone
   * with iOS 27 the driver's tree can stay the app's while Safari is in
   * front, so Safari's address is not read there (one run: Safari on
   * example.test, the next try's scroll looking for the row in it). Whether
   * that tree still shows the row says nothing either way, so there the tap
   * is proven by its event: the `taps`-th stored for the row, which the app
   * sends as it leaves for Safari.
   */
  const tapRow = async (taps: number): Promise<void> => {
    for (let attempt = 1; ; attempt++) {
      await device.scrollUntilVisible({
        element: { id: ROW_ID },
        direction: 'UP',
        timeout: 30_000
      })
      await device.tapOn({ id: ROW_ID })
      try {
        await device.assertVisible({
          text: '.*example\\.test.*',
          timeout: attempt === 3 ? 30_000 : 10_000
        })
        return
      } catch (error) {
        const stored = await rowTapsStored(setup, rowId, taps).then(
          () => true,
          () => false
        )
        if (stored) return
        if (attempt === 3) throw error
      }
    }
  }
  /** The row on screen: the Schedule settles on its next game first. */
  const rowOnScreen = async (): Promise<void> => {
    await device.assertVisible({ text: 'Dodgers.*', timeout: 60_000 })
    await wait(1500)
    await device.scrollUntilVisible({
      element: { id: ROW_ID },
      timeout: 30_000
    })
  }

  // Signed out first: the public Yankees page, 6 s and a tap.
  await signedOutUnlessAs(device, undefined)
  await open(schedule)
  await rowOnScreen()
  await wait(6500)
  await tapRow(1)
  // Back, fresh, at the sign-in screen; going to Safari sent what was queued.
  await device.launchApp({ appId, stopApp: true })
  await device.assertVisible({
    text: 'Sign in to TeamStation',
    timeout: 30_000
  })
  await wait(3000)
  await ctx.signIn('yankeesPlayer')

  // The reel, 6 s, then again from its start.
  for (let play = 0; play < 2; play++) {
    await open(
      `games/${setup.gameId}?angles=${game.video}&t=${Math.max(0, game.startSec - 1).toFixed(1)}`
    )
    await device.assertVisible({ id: 'sponsor-reel', timeout: 60_000 })
    // Seen once, and not read again: over a playing video an iPhone with
    // iOS 27 takes seconds to read its tree, longer than is left of a 12 s
    // reel. That it stayed on for its five seconds is the stored view's to
    // say, which the app sends only then.
    await wait(6500)
    if (play === 0) {
      await ctx.checkpoint('reel-viewed', {
        expect: [{ id: 'grid-touches' }],
        readBack: async () => {
          await reelViewsStored(setup, 1)
        }
        // No golden: the game plays on behind it.
      })
    }
    // Out of the reel before the next play of it.
    await open(
      `games/${setup.gameId}?angles=${game.video}&t=${Math.max(0, game.startSec + REEL_MS / 1000 + 3).toFixed(1)}`
    )
    await device.assertNotVisible({ id: 'sponsor-reel', timeout: 30_000 })
  }

  // The row: 6 s and a tap; then under 5 s, away, and back for 5 s.
  await open(schedule)
  await rowOnScreen()
  await wait(6500)
  const { mask: varying = [] } = await seedGolden(device, {
    nonce: setup.world.nonce,
    // The days by their ids: only a loose pattern tells a day of the month.
    ids: ['emblem', 'schedule-date', 'schedule-time']
  })
  // On an iPhone Mason finds an id anywhere in another (`schedule-date` in
  // each game's `schedule-date-separator`), which would use up the indexes of
  // the games below, so each is asked for whole. Its first match, index 0, is
  // the one iOS answers with, not the first of the list the other indexes
  // count in, so all are counted from that list's end.
  const mask = varying.map(({ id, index }) => ({
    id: `^${String(id)}$`,
    index: String(Number(index) - varying.filter(one => one.id === id).length)
  }))
  await ctx.checkpoint('row-viewed', {
    expect: [{ id: ROW_ID }],
    golden: {
      mask,
      excludeIosStatusBar: true
    }
  })
  // Away slowly enough to stop where the finger does, so that one flick
  // brings the list back to its top, where the row is.
  const away = async (): Promise<void> => {
    await device.swipe({ start: '50%,85%', end: '50%,10%', duration: 1000 })
  }
  const back = async (): Promise<void> => {
    await device.swipe({
      start: '50%,30%',
      end: '50%,95%',
      duration: 200,
      waitToSettleTimeoutMs: 0
    })
  }
  await away()
  await device.assertNotVisible({ id: ROW_ID, timeout: 5000 })
  // Back for one picture and away at once: nothing is read in between, since
  // reading an iPhone's tree can itself take the five seconds that make a
  // view. A stay that was a view, or a row that was never left, is a fourth
  // one, which `expectStored` refuses.
  await back()
  const picture: Uint8Array = await device.screenshot()
  await away()
  rowPictured(ctx, picture, 'row-short-stay.png')
  await device.assertNotVisible({ id: ROW_ID, timeout: 5000 })
  await wait(3000)
  await back()
  await device.scrollUntilVisible({
    element: { id: ROW_ID },
    direction: 'UP',
    timeout: 60_000
  })
  await wait(5500)
  // Going to the browser, the app sends what it has queued.
  await tapRow(2)
  await expectStored(ctx, setup, {
    player: setup.world.accounts.yankeesPlayer.userId,
    row: rowId,
    reel: game.placement
  })
}

export default defineHarness({
  id: 'platform/analytics/sponsor-events-app',
  title:
    'In the iPhone app, sponsor reel views, sponsored row views and taps are recorded with the viewer, or the device when signed out',
  kind: 'e2e',
  covers: [
    'src/common/observability/contract.ts',
    'src/app/player/sponsors/useReelViews.ts',
    'src/app/sponsors/viewTimers.ts',
    'src/app/sponsors/sponsorRowEvents.ts',
    'src/app/sponsors/SponsoredScheduleRow.tsx',
    'src/app/observability/AnalyticsContext.tsx'
  ],
  stack: 'isolated',
  fixtures: ['sponsors'],
  exclusive: false,
  surfaces: {
    'ios-app': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'allowed' }]
    }
  },
  services: [],
  apps: ['teamstation-ios'],
  secrets: [],
  costUsd: 0,
  sendsNoMail: true,
  minutes: 10,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'ios-app': onIosApp
  }
})
