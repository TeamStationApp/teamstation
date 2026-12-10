import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { expect } from 'chai'

import { eventually } from '../../../core/readback'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  acceptLogo,
  acceptReel,
  endLive,
  goLive,
  REEL_MS,
  reelsRead,
  scorer,
  sponsorWorld
} from './sponsorGame'

const TV_APP = 'app.teamstation.tv'

/**
 * E10, the Apple TV (#220): the recorded reel game played on the TV in one
 * to four cameras from 3 s before its half-inning reel shows the logo in
 * each camera's upper right and the reel in the landscape reel space, the
 * heard camera's volume falling to 0.2 under it.
 *
 * Manual: a person at the TV is the check. The scenario makes the game,
 * its four cameras published into the stack's own ingest by the stack's
 * broadcaster, writes `tv-reel-game.json` (the game, its cameras, the
 * reel's start and `seekFrom`, no secrets) to the artifacts, and the
 * Yankees player's token for the TV's sign-in to the run directory (mode
 * 600). The person signs the TV in through its QR code, approving it as
 * that player, opens the game, seeks to `seekFrom`, and for each camera
 * count confirms the logo in every camera, the reel in its space and the
 * heard camera falling to 20%, then marks that count seen with a
 * `tv-seen-<n>` file in the artifacts. The volume is heard, not seen, so
 * no screen readback can stand in for the person; a sweep blocks this
 * spec as manual.
 */
async function logoAndReel(ctx: HarnessContext): Promise<void> {
  const setup = await sponsorWorld(ctx)
  await acceptLogo(setup)
  await acceptReel(setup)
  // The official start an hour away: no pre-game reel.
  const live = await goLive(setup, 60 * 60_000, 240)
  let reelStart = 0
  try {
    await new Promise(resolve => setTimeout(resolve, 30_000))
    await (await scorer(setup)).endHalf()
    reelStart = (await reelsRead(setup, 1, 30_000)).reels[0].startMs
    await new Promise(resolve =>
      setTimeout(
        resolve,
        Math.max(0, reelStart + REEL_MS + 20_000 - Date.now())
      )
    )
  } finally {
    await endLive(setup, live)
  }
  const read = await setup.player.gameSponsors(setup.gameId)
  expect(read.logo, 'the TV draws a logo').not.equals(null)
  expect(read.reels).length(1)
  writeFileSync(
    ctx.artifact('tv-reel-game.json'),
    `${JSON.stringify(
      {
        app: TV_APP,
        origin: ctx.stack.origin,
        gameId: setup.gameId,
        cameras: live.videos,
        reelStart: new Date(reelStart).toISOString(),
        seekFrom: new Date(reelStart - 3000).toISOString()
      },
      null,
      2
    )}\n`
  )
  // For the TV's sign-in approval, which the Yankees player gives: the
  // run directory, mode 600, never the artifacts.
  writeFileSync(
    join(ctx.runDir, 'tv-player.json'),
    JSON.stringify({ api: setup.api, token: setup.player.token }),
    { mode: 0o600 }
  )
  for (const count of [1, 2, 3, 4])
    await eventually(async () => {
      expect(
        existsSync(ctx.artifact(`tv-seen-${count}`)),
        `the reel seen on the TV with ${count} cameras`
      ).equals(true)
    }, 45 * 60_000)
}

export default defineHarness({
  id: 'playback/sponsors/tv',
  title:
    'The Apple TV draws the sponsor logo on every camera and plays the reel in its layout’s space at its placement, the heard camera at 20%',
  kind: 'e2e',
  covers: [
    'src/app/tv/TvPlayer.tsx',
    'src/app/tv/tvLayout.ts',
    'src/app/tv/TransportVideo.tsx',
    'src/app/player/sponsors/**'
  ],
  stack: 'isolated',
  fixtures: ['sponsors'],
  exclusive: false,
  surfaces: {
    // The TV is not this run's device: the person at it drives it with its
    // own remote while the run waits.
    'web-chromium': { devices: [] }
  },
  services: [],
  // The TV runs a build of this branch that the person installs on it.
  apps: [],
  secrets: [],
  costUsd: 0,
  sendsNoMail: true,
  // The stack's broadcaster encodes the four cameras before they publish.
  minutes: 50,
  guards: [],
  faults: ['blank-screen', 'hidden-element'],
  manual: true,
  scenarios: {
    'logo-and-reel': logoAndReel
  }
})
