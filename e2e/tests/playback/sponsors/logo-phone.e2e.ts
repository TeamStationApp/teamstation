import { defineHarness, type HarnessContext } from '../../../core/spec'
import { appLink, openInApp } from '../../../rigs/app/pointAtStack'
import {
  chargeAfterThirty,
  LIVE_SECONDS,
  readCredits,
  sponsoredRead
} from './logoGame'
import {
  acceptLogo,
  endLive,
  type LiveGame,
  publishGame,
  sponsorWorld
} from './sponsorGame'

/**
 * A game's sponsor logo (#220) in the iPhone app: the American League
 * accepts a logo through the API, the game it sponsors is given it when its
 * four cameras begin publishing into the stack's own ingest (through
 * `beganPublishing`), and the caller's develop build, on the phone it was
 * handed and pointed at the stack by the runner, draws it on the live
 * card. It uses one of the league's credits once the game has been
 * recorded for 30 minutes (the stack's minute settle). `logo-credits.log`
 * keeps each step's reads of the placements through the stack's `sql`
 * control route.
 */

/** E5 on the iPhone app: the live game's card draws the logo. */
async function single(ctx: HarnessContext): Promise<void> {
  const appId = ctx.app('teamstation-ios')
  const setup = await sponsorWorld(ctx)
  const gameId = setup.world.ids.yankeesAtRedSox
  const logoId = await acceptLogo(setup)
  let live: LiveGame | undefined
  try {
    live = await publishGame(setup, { gameId, seconds: LIVE_SECONDS })
    const videos = live.videos
    await sponsoredRead(setup, gameId)
    await readCredits(setup, 'first publish', [gameId])
    const device = ctx.attached('phone')
    await device.launchApp({ appId, stopApp: true })
    await ctx.signIn('yankeesPlayer', device)
    await openInApp(
      device,
      appId,
      appLink(`games/${gameId}?video=${videos[0]}`)
    )
    await ctx.checkpoint(
      'logo-phone',
      { expect: [{ id: 'sponsor-logo', timeout: 60_000 }] },
      device
    )
    await chargeAfterThirty(setup, gameId, logoId)
    // The picture once the game has played a while: a capture just after
    // the link opened it could still be the launch screen shown over a
    // cold start.
    await device.assertVisible({ id: 'sponsor-logo', timeout: 30_000 })
    await device.takeScreenshot({ path: ctx.artifact('logo-single-ios.png') })
  } finally {
    if (live != null) await endLive(setup, live).catch(() => undefined)
  }
}

export default defineHarness({
  id: 'playback/sponsors/logo-phone',
  title:
    "The iPhone app draws a live game's sponsor logo on its card, and the logo uses a credit only at 30 minutes",
  kind: 'e2e',
  covers: [
    'src/server/sponsors/logos.ts',
    'src/server/routes/sponsors.ts',
    'src/server/live/controller.ts',
    'src/app/player/sponsors/**',
    'src/app/player/PlayerSurface.tsx',
    'src/app/player/MultiCamView.native.tsx',
    'src/app/screens/GameScreen.tsx'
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
  // The stack's broadcaster encodes the four cameras before they publish.
  minutes: 45,
  guards: [],
  faults: ['blank-screen', 'hidden-element'],
  manual: false,
  scenarios: {
    single
  }
})
