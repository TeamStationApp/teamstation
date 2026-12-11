import { join } from 'node:path'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { framesText, recordScreen, videoSeconds } from '../../../core/video'
import { appLink, openInApp } from '../../../rigs/app/pointAtStack'
import { log, recordedReelGame } from './reelGame'
import { sponsorWorld } from './sponsorGame'

/**
 * What the layout's recording shows each second: the pictures' burned-in
 * clocks (media time, `hh:mm:ss.mmm`) and any other line with a word in it,
 * so a missed reel says where the grid played from. Its own failure is
 * written in place of it.
 */
function clocksSeen(ctx: HarnessContext, file: string, opened: number): string {
  try {
    const frames = framesText(
      file,
      join(ctx.runDir, 'scratch'),
      0,
      videoSeconds(file),
      1
    )
    return `${frames
      .map(frame => {
        const clocks = frame.lines.flatMap(
          line => line.match(/\d\d:\d\d:\d\d\.\d{3}/g) ?? []
        )
        const words = frame.lines.filter(line => /[a-z]{3}/i.test(line))
        return `  ${frame.atSec.toFixed(0)} s into the recording: clocks ${clocks.length === 0 ? 'none' : clocks.join(' ')}${words.length === 0 ? '' : `; ${words.join(' | ')}`}`
      })
      .join(
        '\n'
      )}\n  (the recording started after the link was asked for at ${new Date(opened).toISOString()})\n`
  } catch (error) {
    return `  the recording could not be read: ${error instanceof Error ? error.message : String(error)}\n`
  }
}

/**
 * E9 on the phones: the recorded reel game sought into its reel on the
 * app, upright with one to four angles on the iPhone, and sideways with
 * four on Android: the reel drawn, a screenshot of each.
 */
async function layouts(ctx: HarnessContext): Promise<void> {
  const platform = ctx.surface === 'android-app' ? 'android' : 'ios'
  const appId = ctx.app(
    platform === 'ios' ? 'teamstation-ios' : 'teamstation-android'
  )
  const setup = await sponsorWorld(ctx)
  const game = await recordedReelGame(setup)
  const device = ctx.attached('phone')
  await device.launchApp({ appId, stopApp: true })
  await ctx.signIn('yankeesPlayer', device)
  const counts = platform === 'ios' ? [1, 2, 3, 4] : [4]
  const at = game.offsetOf(game.videos[0], game.reel.startMs + 1000).toFixed(1)
  // Where the reel is in each angle by its recording's start, so a reel a
  // layout never showed can be told from a link that sought past it.
  log(
    ctx,
    'reel-layouts-phone.log',
    `reel ${new Date(game.reel.startMs).toISOString()}, t=${at}; the reel's start in each angle: ${game.videos
      .map(id => `${id} ${game.offsetOf(id, game.reel.startMs).toFixed(1)} s`)
      .join(', ')}\n`
  )
  for (const count of counts) {
    const shotName =
      platform === 'ios'
        ? `reel-portrait${count}-ios`
        : `reel-landscape${count}-android`
    const opened = Date.now()
    // Recorded from the link to the checkpoint, so a reel the checkpoint
    // never saw can be told from one never drawn: the reel is on for only
    // 11 s of the pictures after `t`, and a hierarchy read of a phone
    // playing video can take seconds.
    try {
      await recordScreen(device, ctx.runDir, `${shotName}-open`, async () => {
        await openInApp(
          device,
          appId,
          appLink(
            `games/${setup.gameId}?angles=${game.videos.slice(0, count).join(',')}&t=${at}`
          )
        )
        if (platform === 'android')
          await device.setOrientation({ orientation: 'LANDSCAPE_LEFT' })
        // Looked for at once: a checkpoint reads the whole screen for its
        // invariants first, and with two or more players up on an iPhone
        // that read outlasts the reel's 11 s (reel-2's recording shows the
        // reel drawn below the tiles and gone before the checkpoint looked).
        await device.assertVisible({ id: 'sponsor-reel', timeout: 60_000 })
        await ctx.checkpoint(
          `reel-${count}`,
          { expect: [{ text: 'Yankees', timeout: 30_000 }] },
          device
        )
      })
    } catch (error) {
      log(
        ctx,
        'reel-layouts-phone.log',
        clocksSeen(ctx, join(ctx.runDir, `${shotName}-open.mp4`), opened)
      )
      throw error
    } finally {
      log(
        ctx,
        'reel-layouts-phone.log',
        `reel-${count}: link opened ${new Date(opened).toISOString()}, checkpoint over ${Date.now() - opened} ms later (${shotName}-open.mp4)\n`
      )
    }
    // The pictures up and playing under it before the shot.
    await new Promise(resolve => setTimeout(resolve, 5000))
    await device.takeScreenshot({
      path: ctx.artifact(
        platform === 'ios'
          ? `reel-portrait${count}-ios-after.png`
          : `reel-landscape${count}-android-after.png`
      )
    })
  }
}

export default defineHarness({
  id: 'playback/sponsors/reels-phone',
  title:
    "The TeamStation app plays a game's sponsor reel in its layout's reel space, upright on the iPhone and sideways on Android",
  kind: 'e2e',
  covers: [
    'src/server/sponsors/reels.ts',
    'src/app/player/sponsors/**',
    'src/app/player/multiCam/playerLayout.ts',
    'src/app/player/PlayerSurface.tsx',
    'src/app/player/MultiCamView.native.tsx'
  ],
  stack: 'isolated',
  fixtures: ['sponsors'],
  exclusive: false,
  surfaces: {
    'ios-app': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'allowed' }]
    },
    'android-app': {
      devices: [
        { role: 'phone', needs: ['android-phone'], simulator: 'allowed' }
      ]
    }
  },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  sendsNoMail: true,
  // The stack's broadcaster encodes the four cameras before they publish.
  minutes: 40,
  guards: [],
  faults: ['app-crash', 'blank-screen', 'hidden-element'],
  manual: false,
  scenarios: {
    layouts
  }
})
