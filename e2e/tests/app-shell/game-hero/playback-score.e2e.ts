import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  type HeroWindow,
  originOf,
  waitForText,
  windowAs
} from '../../../rigs/app-shell/gameHero'
import { stackControl, stackMedia } from '../../../rigs/media/stackSpace'

const PORTRAIT: HeroWindow = {
  name: 'portrait',
  size: { width: 390, height: 844 },
  touch: false
}
const LANDSCAPE: HeroWindow = {
  name: 'landscape',
  size: { width: 844, height: 390 },
  touch: false
}

/**
 * Playable angles on the world's live game, made on the stack (the files
 * and the row): a world writes rows, and a row whose files are not there
 * plays nothing.
 */
async function angles(
  ctx: HarnessContext,
  world: FixtureManifest,
  titles: string[]
): Promise<string[]> {
  const media = stackMedia(stackControl(ctx))
  const made: string[] = []
  for (const [index, title] of titles.entries()) {
    const { videoId } = await media.singleFile({
      videoId: `vid_hero${world.nonce}${index}${Date.now().toString(36)}`,
      gameId: world.ids.liveGame,
      title,
      startAt: new Date(Date.now() - 30 * 60_000).toISOString(),
      seconds: 90
    })
    made.push(videoId)
  }
  return made
}

/** The page's video: whether it plays, where it is, and how ready. */
const VIDEO = `(() => {
  const video = document.querySelector('video');
  return video === null ? null : { paused: video.paused, time: video.currentTime, ready: video.readyState };
})()`

interface VideoState {
  paused: boolean
  time: number
  ready: number
}

async function videoState(
  page: Parameters<typeof waitForText>[0]
): Promise<VideoState | null> {
  return (await page.evaluate(VIDEO)) as VideoState | null
}

/** Waits until the video's state satisfies `test`. */
async function videoUntil(
  page: Parameters<typeof waitForText>[0],
  test: (state: VideoState) => boolean,
  what: string,
  timeout = 30000
): Promise<VideoState> {
  const end = Date.now() + timeout
  for (;;) {
    const state = await videoState(page)
    if (state != null && test(state)) return state
    if (Date.now() > end)
      expect.fail(`Timed out waiting for ${what}: ${JSON.stringify(state)}`)
    await new Promise(resolve => setTimeout(resolve, 200))
  }
}

export default defineHarness({
  id: 'app-shell/game-hero/playback-score',
  title:
    'Score from the hero leaves the video where it was, playing or paused, and a landscape page keeps its actions and a steady band',
  kind: 'e2e',
  covers: [
    'src/app/screens/GameScreen.tsx',
    'src/app/screens/GameWatchHead.tsx',
    'src/app/player/PlayerSurface.tsx',
    'src/app/scoreboard/ScoreGameScreen.tsx',
    'src/server/routes/media.ts'
  ],
  stack: 'isolated',
  fixtures: ['ui-tweaks'],
  exclusive: false,
  surfaces: {
    'web-chromium': {
      devices: [],
      // It plays the stack's HEVC recordings.
      browser: { role: 'browser', needs: ['video'], codecs: ['hevc'] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  faults: [
    'api-500',
    'api-hang',
    'wrong-data',
    'hidden-element',
    'blank-screen',
    'frozen-video'
  ],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'pause-across-score': async ctx => {
      const world = await ctx.fixture('ui-tweaks')
      const [video] = await angles(ctx, world, ['Demo recording'])
      const session = await windowAs(ctx, 'admin', PORTRAIT, { h264: true })
      const { m, page } = session
      await m.startRecording({ path: ctx.artifact('member-playback.mp4') })
      try {
        await m.openLink({
          link: `${originOf(ctx)}/games/${world.ids.liveGame}?tab=watch`
        })
        await waitForText(page, 'Highlights')
        await videoUntil(page, state => state.ready >= 2, 'a ready video')
        if ((await videoState(page))?.paused === true)
          await m.tapOn({ css: '[data-testid="gameVideoZones"]' })
        await videoUntil(
          page,
          state => state.time > 2 && !state.paused,
          'the video playing past 2 s'
        )
        for (const { paused, browserBack } of [
          { paused: false, browserBack: false },
          { paused: true, browserBack: false },
          { paused: false, browserBack: true },
          { paused: true, browserBack: true }
        ]) {
          const how = `${paused ? 'paused' : 'playing'}-${browserBack ? 'browser-back' : 'back'}`
          if ((await videoState(page))?.paused !== paused)
            await m.tapOn({ css: '[data-testid="gameVideoZones"]' })
          const { time } = await videoUntil(
            page,
            state => state.paused === paused,
            paused ? 'the video paused' : 'the video playing'
          )
          await m.tapOn({ text: 'Score', role: 'button' })
          await waitForText(page, 'Full game scoring')
          // The game's own sections are hidden under the choices.
          await page.waitForFunction(`(() => {
            const tabs = document.querySelector('[aria-label="Game sections"]');
            return tabs === null || tabs.closest('[aria-hidden="true"]') !== null;
          })()`)
          await ctx.checkpoint(`scoring-choices-${how}`, {
            expect: [{ text: 'Full game scoring' }]
          })
          if (browserBack)
            await m.evalBrowserScript({ script: 'history.back(); return true' })
          else await m.tapOn({ text: 'Back', role: 'button' })
          const back = await videoUntil(
            page,
            state =>
              state.ready >= 2 &&
              state.time >= time - 0.5 &&
              state.paused === paused,
            'the video back where it was'
          )
          await ctx.checkpoint(`video-restored-${how}`, {
            expect: [{ id: 'gameVideoZones' }],
            readBack: async () => {
              if (paused) expect(back.time).closeTo(time, 0.5)
            }
          })
        }
        const { signInTestAccount } =
          await import('../../../../src/test/passwordFixtures')
        const api = `${originOf(ctx)}/api/v1`
        const token = await signInTestAccount(api, world.accounts.admin)
        expect(
          (
            await fetch(`${api}/videos/${video}/playback`, {
              headers: { authorization: `Bearer ${token}` }
            })
          ).status,
          'a member may play the video'
        ).equals(200)
      } finally {
        await m.stopRecording().catch(() => undefined)
        await session.close()
      }
    },
    'landscape-angles': async ctx => {
      const world = await ctx.fixture('ui-tweaks')
      await angles(ctx, world, ['Demo recording', 'Alternate camera'])
      const session = await windowAs(ctx, 'admin', LANDSCAPE, { h264: true })
      const { m, page } = session
      try {
        await m.openLink({
          link: `${originOf(ctx)}/games/${world.ids.liveGame}?tab=watch`
        })
        await waitForText(page, 'Alternate camera')
        // Score and Coach both on screen, whole, in a short window.
        for (const label of ['Score', 'Coach'])
          await page.waitForFunction(
            `Array.from(document.querySelectorAll('[aria-label="${label}"][role="button"]')).some(node => {
              const box = node.getBoundingClientRect();
              return box.width > 0 && box.height > 0 && box.top >= 0 && box.bottom <= innerHeight;
            })`,
            { timeout: 20000 }
          )
        const heights: number[] = []
        for (let sample = 0; sample < 12; ++sample) {
          await new Promise(resolve => setTimeout(resolve, 100))
          heights.push(
            await page.$eval(
              '[data-testid="event-pill-band"]',
              node => node.getBoundingClientRect().height
            )
          )
        }
        await ctx.checkpoint('landscape-game-actions', {
          expect: [{ text: '^Score$' }, { text: '^Coach$' }],
          readBack: async () => {
            expect(new Set(heights).size, 'a steady band').equals(1)
            expect(heights[0]).greaterThan(100)
          }
        })
        await m.tapOn({ text: 'Score', role: 'button' })
        await waitForText(page, 'Full game scoring')
        await ctx.checkpoint('landscape-choices', {
          expect: [{ text: 'Full game scoring' }]
        })
        await m.tapOn({ text: 'Back', role: 'button' })
      } finally {
        await session.close()
      }
    }
  }
})
