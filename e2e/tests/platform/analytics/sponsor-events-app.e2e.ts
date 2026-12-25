import { signedOutUnlessAs } from '../../../core/accountSession'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { appLink, openInApp } from '../../../rigs/app/pointAtStack'
import { expectStored, placeRow } from '../../../rigs/platform/sponsorEvents'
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
 * in, watches the reel for 6 s twice, keeps the row on screen 6 s and taps
 * it, has it on screen under 5 s, swipes it away and back for 5 s, and goes
 * to the home screen, which sends what the app has queued. The stored
 * events are the web's: two reel views, three row views, two taps.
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
   * front, so Safari's address is not read there (R6's run: Safari on
   * example.test, the next try's scroll looking for the row in it): a tap
   * after which the app's tree shows no row has left the app too.
   */
  const tapRow = async (): Promise<void> => {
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
        const left: boolean = await device
          .assertNotVisible({ id: ROW_ID, timeout: 3000 })
          .then(
            () => true,
            () => false
          )
        if (left) return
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
  await tapRow()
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
    // The checkpoint is taken as the reel shows, and the 6.5 s view is
    // made up after it: a checkpoint's tree reads take seconds on an
    // iPhone with iOS 27, and taken after the wait it found the 12 s reel
    // gone (R6's run on iPhone 15, 2026-12-25).
    const shownAt = Date.now()
    if (play === 0) {
      await ctx.checkpoint('reel-viewed', {
        expect: [{ id: 'sponsor-reel' }],
        golden: { mask: [{ id: 'sponsor-reel' }] }
      })
    }
    await wait(Math.max(0, 6500 - (Date.now() - shownAt)))
    await device.assertVisible({ id: 'sponsor-reel', timeout: 1000 })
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
  await ctx.checkpoint('row-viewed', {
    expect: [{ id: ROW_ID }],
    golden: {}
  })
  await tapRow()
  // Back from Safari the app opens on its home: the Schedule again.
  await device.launchApp({ appId })
  await open(schedule)
  // Away as soon as it is there: the phone's swipes are slow.
  await device.assertVisible({ id: ROW_ID, timeout: 60_000 })
  for (let i = 0; i < 2; i++)
    await device.swipe({ start: '50%,85%', end: '50%,10%', duration: 200 })
  await device.assertNotVisible({ id: ROW_ID, timeout: 5000 })
  await wait(3000)
  await device.scrollUntilVisible({
    element: { id: ROW_ID },
    direction: 'UP',
    timeout: 60_000
  })
  await wait(5500)
  // Backgrounded, the app sends what it has queued.
  await device.pressKey({ key: 'home' })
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
