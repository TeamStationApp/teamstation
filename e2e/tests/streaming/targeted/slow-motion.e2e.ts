import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'

import {
  type Point,
  samples,
  screenshotClocks
} from '../../../../scripts/e2e/holdRelease/frames'
import { measure } from '../../../../scripts/e2e/holdRelease/measure'
import { LIVE_DELAY_SEC } from '../../../../src/app/player/liveDelay'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { streamScreen, whileStreaming } from '../../../core/video'
import { appLink, openInApp, setServer } from '../../../rigs/app/setServer'
import {
  holdThenTap,
  SLOW_MOTION_FPS
} from '../../../rigs/streaming/slowMotion'
import { signInSoakSurface } from '../../../rigs/streaming/soakPassword'
import {
  playerBlock,
  readScreen
} from '../../../rigs/streaming/surfaces/hierarchy'
import { decodePng, type Rect } from '../../../rigs/streaming/surfaces/regions'
import { LABELS } from '../../../rigs/streaming/surfaces/surface'
import {
  liveGame,
  playerWorld,
  publishedFor,
  recordedGames
} from '../../playback/player-layouts/games'

interface TrialLayout {
  block: Rect
  screen: Rect
  tiles: Rect[]
  hold: Point
  next: Point
}

/** How long the live game's two angles publish: every live trial fits inside it. */
const LIVE_SECONDS = 900

/**
 * Multi-camera slow motion on a phone leased through Mason: a hold on the
 * player slows both cameras, the first lift releases them, and a tap right
 * after the lift pauses at once. On the `player-layouts` world, its recorded
 * game S (two of its angles) and its live game V (two angles published into
 * the stack's own ingest), the app is a hold build
 * (`teamstation-hold-ios` / `teamstation-hold-android`: the develop app made
 * with Mason's `holdInputStrip` parameter, which draws every touch into a
 * strip the recording reads); until teamstation-devops's runner can ask
 * Mason for a build made with a parameter, it Blocks this spec
 * `mason-gap:test-build-variant` before anything else. The clock and colored
 * controls are read from recorded pixels: Mason streams the screen at 60 fps
 * (`streamScreen`). iOS holds and taps through Mason's atomic hold-and-tap;
 * Android uses a stationary swipe for each hold.
 *
 * npm run e2e -- run <ts>/e2e/tests/streaming/targeted/slow-motion.e2e.ts
 *   --scenario release --surface ios-app|android-app
 *   --app teamstation-hold-ios=<id> --app teamstation-hold-android=<id>
 * (in teamstation-devops).
 */
export async function release(ctx: HarnessContext): Promise<void> {
  const platform = ctx.surface === 'ios-app' ? 'ios' : 'android'
  const udid = ctx.device('watcher')
  const appId = ctx.app(
    platform === 'ios' ? 'teamstation-hold-ios' : 'teamstation-hold-android'
  )
  const device = await ctx.attach('watcher', { appId })
  const phone = { platform, appId, device } as const
  await setServer({ ...phone, origin: ctx.stack.origin })
  const pw = await playerWorld(ctx)
  await signInSoakSurface(device, pw.admin, platform === 'android')
  const api = pw.client
  const { games } = await recordedGames(pw, ['S'], { quick: true })
  const failures: string[] = []
  const trials = async (
    kind: 'recorded' | 'live',
    game: { id: string; videos: string[] }
  ): Promise<void> => {
    const ids = game.videos.slice(0, 2)
    assert.equal(ids.length, 2)
    for (const duration of [5000, 30000]) {
      for (const tap of [true, false]) {
        const actual = await api.game(game.id)
        for (const id of ids)
          assert.equal(
            actual.videos.find(v => v.id === id)?.status,
            kind === 'live' ? 'live' : 'ready',
            `expected two ${kind} cameras`
          )
        const link = appLink(
          `games/${game.id}?angles=${ids.join(',')}&audio=${ids[0]}&t=${kind === 'live' ? 10 : 35}`
        )
        await openInApp({ ...phone, link })
        // The sheet can initially expose tile bounds below the screen while
        // animating. Let playback warm up, then verify two consecutive layouts.
        await sleep(4000)
        const layout = async (): Promise<TrialLayout | undefined> => {
          const root = await device.hierarchy()
          const read = readScreen(root)
          const screen = root.bounds ?? read.screen
          // The game page under the full-screen player can be taller than the
          // display, so the player's coverage is judged against the display.
          const block = playerBlock({ ...read, screen })
          if (
            block == null ||
            screen == null ||
            read.tiles.length !== 2 ||
            read.tiles.some(t => t.notice != null) ||
            read.texts.some(t => t.includes('Waiting for the pictures')) ||
            read.texts.includes(LABELS.close) ||
            read.bar != null
          )
            return
          const point = (x: number): Point => ({
            x: Math.round(block.x + block.width * x),
            y: Math.round(block.y + block.height * 0.4)
          })
          const hold = point(0.875)
          const next = point(0.5)
          const centers = read.tiles.map(({ bounds: r }) => ({
            x: r.x + r.width / 2,
            y: r.y + r.height / 2
          }))
          if (
            ![hold, next, ...centers].every(
              p =>
                p.x >= screen.x &&
                p.x < screen.x + screen.width &&
                p.y >= screen.y &&
                p.y < screen.y + screen.height
            )
          )
            return
          return {
            block,
            screen,
            tiles: read.tiles.map(t => t.bounds),
            hold,
            next
          }
        }
        let stable = await layout()
        let previous = ''
        const deadline = Date.now() + 45000
        while (
          (stable == null || JSON.stringify(stable) !== previous) &&
          Date.now() < deadline
        ) {
          previous = JSON.stringify(stable) ?? ''
          await sleep(250)
          stable = await layout()
        }
        assert.ok(
          stable != null && JSON.stringify(stable) === previous,
          'two visible camera tiles must settle inside the viewport'
        )
        const { block, screen, tiles, hold, next } = stable
        const normalized = (p: Point): Point => ({
          x: (p.x - screen.x) / screen.width,
          y: (p.y - screen.y) / screen.height
        })
        const file = ctx.artifact(
          `${platform}-${kind}-${duration}-${tap ? 'tap' : 'resume'}.mp4`
        )
        const capture = streamScreen(udid, file, { fps: SLOW_MOTION_FPS })
        // A failed assertion or gesture stays the trial's error, never the
        // stream's Blocked stop.
        await whileStreaming(capture, async () => {
          // Layout alone does not prove the live source has caught up. Read
          // each real camera clock across two consecutive ordinary intervals.
          // All setup and hierarchy calls finish before either measured input.
          const readyBy = Date.now() + 60000
          let prior: { time: number; clocks: number[] } | undefined
          let advancing = 0
          let referenceRates: number[] = []
          while (advancing < 2 && Date.now() < readyBy) {
            await sleep(600)
            capture.alive()
            if (JSON.stringify(await layout()) !== JSON.stringify(stable)) {
              prior = undefined
              advancing = 0
              continue
            }
            const requested = performance.now()
            const pixels = await device.screenshot()
            const time = (requested + performance.now()) / 2
            const clocks = screenshotClocks(decodePng(pixels), screen, tiles)
            if (clocks.some(c => c == null)) {
              prior = undefined
              advancing = 0
              continue
            }
            const current = clocks as number[]
            const last = prior
            referenceRates =
              last == null
                ? []
                : current.map(
                    (value, i) =>
                      ((value - last.clocks[i]) | 0) / (time - last.time)
                  )
            const ordinary =
              referenceRates.length === 2 &&
              referenceRates.every(rate => rate >= 0.6 && rate <= 1.4)
            advancing = ordinary ? advancing + 1 : 0
            prior = { time, clocks: current }
          }
          assert.equal(
            advancing,
            2,
            'both visible cameras must be advancing at ordinary speed with the catch-up notice and controls cleared before input'
          )
          console.log(
            JSON.stringify({
              platform,
              kind,
              duration,
              screen,
              block,
              hold,
              referenceRates,
              tap: tap ? next : null
            })
          )
          const result = await holdThenTap(device, platform, {
            hold,
            durationMs: duration,
            tap: tap ? next : null
          })
          console.log(
            JSON.stringify({
              passed: result.passed,
              failed: result.failed,
              skipped: result.skipped,
              steps: result.results?.map(step => ({
                type: step.type,
                durationMs: step.durationMs
              }))
            })
          )
          // Let the transient controls clear the bottom camera's media clock.
          await sleep(5500)
        })
        const frames = await samples(file, screen, tiles)
        try {
          const result = measure(
            frames,
            duration,
            normalized(hold),
            tap ? normalized(next) : undefined
          )
          console.log(JSON.stringify({ platform, kind, ...result }))
        } catch (error) {
          if (!(error instanceof assert.AssertionError)) throw error
          const trial = `${platform}/${kind}/${duration}/${tap ? 'tap' : 'resume'}`
          failures.push(`${trial}: ${error.message}`)
          console.log(JSON.stringify({ trial, failure: error.message }))
        }
      }
    }
  }
  await trials('recorded', games.S!)
  // Live after the recorded trials, so every live trial falls inside V's
  // broadcast, joined once the player's live delay has filled.
  const live = await liveGame(pw, { angles: 2, seconds: LIVE_SECONDS })
  try {
    await publishedFor(live, LIVE_DELAY_SEC + 15)
    await trials('live', live)
  } finally {
    await live.stop()
  }
  assert.equal(failures.length, 0, failures.join('\n'))
}

export default defineHarness({
  id: 'streaming/targeted/slow-motion',
  title:
    'Multi-camera slow motion releases on the first lift and the next tap pauses immediately',
  kind: 'e2e',
  covers: [
    'e2e/rigs/streaming/**',
    'scripts/e2e/holdRelease/**',
    'src/app/player/multiCam/useMultiCam.ts',
    'src/app/player/multiCam/gridRelease.ts',
    'src/app/player/MultiCamView.native.tsx',
    'src/app/player/VideoView.native.tsx',
    'ios/patches/react-native-video-grid-transport.patch'
  ],
  stack: 'isolated',
  fixtures: ['player-layouts'],
  exclusive: true,
  surfaces: {
    'ios-app': {
      devices: [{ role: 'watcher', needs: ['ios-phone'], simulator: 'never' }]
    },
    'android-app': {
      devices: [
        { role: 'watcher', needs: ['android-phone'], simulator: 'never' }
      ]
    }
  },
  services: [],
  apps: ['teamstation-hold-ios', 'teamstation-hold-android'],
  secrets: [],
  costUsd: 0,
  minutes: 25,
  guards: [],
  faults: [],
  manual: false,
  scenarios: { release }
})
