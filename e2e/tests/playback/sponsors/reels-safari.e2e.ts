import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { log, startsOf, wholeReel } from './reelGame'
import {
  acceptReel,
  deviceScript,
  endLive,
  goLive,
  reelsRead,
  sampleLines,
  scorer,
  sponsorWorld,
  startSampling
} from './sponsorGame'

/**
 * E8a: in iPhone Safari, where a `<video>`'s volume cannot be set, the game
 * is muted for the reel and given back its sound after; a viewer who muted
 * it keeps it muted. The page is read through maestro-d's
 * `evalBrowserScript` on the phone's Safari.
 */
async function audio(ctx: HarnessContext): Promise<void> {
  // The page is read through maestro-d: asked first, so a phone whose
  // browser has no reader is blocked before the game is made.
  const m = await ctx.mobileBrowser('browser', ctx.stack.origin)
  const run = await deviceScript(m)
  const setup = await sponsorWorld(ctx)
  await acceptReel(setup)
  const live = await goLive(setup, 60 * 60_000, 180)
  let reel: { startMs: number }
  try {
    const score = await scorer(setup)
    await score.endHalf()
    reel = (await reelsRead(setup, 1, 30_000)).reels[0]
    await new Promise(resolve => setTimeout(resolve, 30_000))
  } finally {
    await endLive(setup, live)
  }
  const starts = await startsOf(setup)
  const offset = (reel.startMs - 3000 - starts.get(live.videos[0])!) / 1000
  const link = `${ctx.stack.origin}/games/${setup.gameId}?video=${live.videos[0]}&t=${offset.toFixed(1)}`
  await ctx.signIn('yankeesPlayer', m)
  await m.openLink({ link, browser: true })
  // The card's sound on: its top-left square.
  await m.tapOn({ id: 'gameVideoZones', timeout: 60_000 })
  await startSampling(run)
  const { list } = await wholeReel(run, 60_000)
  const during = list.filter(one => one.reel != null)
  expect(
    list.every(one => one.volume === 1),
    'the volume never moves'
  ).equals(true)
  expect(
    during.slice(2).every(one => one.muted),
    'muted for the reel'
  ).equals(true)
  expect(list.at(-1)!.muted, 'heard again after it').equals(false)
  log(
    ctx,
    'reel-audio-web.log',
    `\n## ${ctx.scenarioId}: iPhone Safari, the recorded card\n${sampleLines(list, list[0].at)}\n`
  )
}

export default defineHarness({
  id: 'playback/sponsors/reels-safari',
  title:
    'In iPhone Safari, where a video’s volume cannot be set, the game is muted for a sponsor reel and given back its sound after',
  kind: 'e2e',
  covers: [
    'src/server/sponsors/reels.ts',
    'src/app/player/sponsors/**',
    'src/app/player/PlayerSurface.tsx'
  ],
  stack: 'isolated',
  fixtures: ['sponsors'],
  exclusive: false,
  surfaces: {
    'web-safari-ios': {
      devices: [{ role: 'browser', needs: ['ios-phone'], simulator: 'allowed' }]
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  sendsNoMail: true,
  // The stack's broadcaster encodes the four cameras before they publish.
  minutes: 40,
  guards: [],
  faults: ['blank-screen', 'hidden-element'],
  manual: false,
  scenarios: {
    audio
  }
})
