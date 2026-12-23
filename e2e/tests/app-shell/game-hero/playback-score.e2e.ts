import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import { eventually } from '../../../core/readback'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import type { Web } from '../../../core/webReads'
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

interface Band {
  top: number
  height: number
  pillsTop: number
  pillsHeight: number
  text: string
  pillsText: string
  videoTop: number | null
  hero: boolean
  actions: boolean
  replay: boolean
}

/**
 * The watch page's pill band, and whether anything of the hero is drawn
 * anywhere on the page. Null while the band does not hold the pills.
 */
async function readBand(web: Web): Promise<Band | null> {
  return await web.web.evaluate(() => {
    const band = document.querySelector('[data-testid="event-pill-band"]')
    const pills = document.querySelector('[aria-label="Game sections"]')
    if (band === null || pills === null || !band.contains(pills)) return null
    const box = band.getBoundingClientRect()
    const strip = pills.getBoundingClientRect()
    const video = document.querySelector('[data-testid="gameVideoZones"]')
    return {
      top: box.top,
      height: box.height,
      pillsTop: strip.top,
      pillsHeight: strip.height,
      text: String(band.textContent),
      pillsText: String(pills.textContent),
      videoTop: video === null ? null : video.getBoundingClientRect().top,
      hero: document.querySelector('[data-testid="event-hero"]') !== null,
      actions:
        document.querySelector('[data-testid="game-hero-actions"]') !== null,
      replay:
        document.querySelector('[data-testid="game-hero-replay"]') !== null
    }
  })
}

/** The hero's actions, by label, as drawn inside its card. */
async function heroActions(web: Web): Promise<Array<string | null>> {
  return await web.web.evaluate(() =>
    Array.from(
      document.querySelectorAll(
        '[data-testid="event-hero"] [data-testid="game-hero-actions"] [role="button"]'
      )
    )
      .filter(node => {
        const box = node.getBoundingClientRect()
        return box.width > 0 && box.height > 0
      })
      .map(node => node.getAttribute('aria-label'))
  )
}

interface VideoState {
  paused: boolean
  time: number
  ready: number
}

/** The page's video: whether it plays, where it is, and how ready. */
async function videoState(web: Web): Promise<VideoState | null> {
  return await web.web.evaluate(() => {
    const video = document.querySelector('video')
    return video === null
      ? null
      : {
          paused: video.paused,
          time: video.currentTime,
          ready: video.readyState
        }
  })
}

/** Waits until the video's state satisfies `test`. */
async function videoUntil(
  web: Web,
  test: (state: VideoState) => boolean,
  what: string,
  timeout = 30000
): Promise<VideoState> {
  const end = Date.now() + timeout
  for (;;) {
    const state = await videoState(web)
    if (state != null && test(state)) return state
    if (Date.now() > end)
      expect.fail(`Timed out waiting for ${what}: ${JSON.stringify(state)}`)
    await new Promise(resolve => setTimeout(resolve, 200))
  }
}

export default defineHarness({
  id: 'app-shell/game-hero/playback-score',
  title:
    'Score from the hero leaves the video where it was, playing or paused; held sideways, Videos has only the section pills, pegged and steady, and Info keeps the hero with its actions',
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
      const { m } = session
      await m.startRecording({ path: ctx.artifact('member-playback.mp4') })
      try {
        await m.openLink({
          link: `${originOf(ctx)}/games/${world.ids.liveGame}?tab=watch`
        })
        await waitForText(session, 'Highlights')
        await videoUntil(session, state => state.ready >= 2, 'a ready video')
        if ((await videoState(session))?.paused === true)
          await m.tapOn({ css: '[data-testid="gameVideoZones"]' })
        await videoUntil(
          session,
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
          if ((await videoState(session))?.paused !== paused)
            await m.tapOn({ css: '[data-testid="gameVideoZones"]' })
          const { time } = await videoUntil(
            session,
            state => state.paused === paused,
            paused ? 'the video paused' : 'the video playing'
          )
          await m.tapOn({ text: 'Score', role: 'button' })
          await waitForText(session, 'Full game scoring')
          // The game's own sections are hidden under the choices.
          await session.web.waitFor(() => {
            const tabs = document.querySelector('[aria-label="Game sections"]')
            if (tabs === null) return true
            return tabs.closest('[aria-hidden="true"]') !== null
          })
          await ctx.checkpoint(`scoring-choices-${how}`, {
            expect: [{ text: 'Full game scoring' }]
          })
          if (browserBack)
            await m.evalBrowserScript({ script: 'history.back(); return true' })
          else await m.tapOn({ text: 'Back', role: 'button' })
          const back = await videoUntil(
            session,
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
      const { m } = session
      try {
        await m.openLink({
          link: `${originOf(ctx)}/games/${world.ids.liveGame}?tab=watch`
        })
        await waitForText(session, 'Alternate camera')
        // Held sideways on Videos there is no hero, and nothing of it: the
        // strip is the section pills alone, pegged under the header.
        await eventually(async () => {
          const band = await readBand(session)
          expect(band, 'the pill band').not.equals(null)
          expect(band!.hero, 'no hero card').equals(false)
          expect(band!.actions, 'no hero actions anywhere').equals(false)
          expect(band!.replay, 'no Live / Replay anywhere').equals(false)
          expect(band!.text, 'the band holds only the pills').equals(
            band!.pillsText
          )
        })
        // Frame by frame, not by the clock: the band neither moves nor
        // changes size while the page settles.
        const frames = await session.web.evaluate(
          async () =>
            await new Promise<Array<[number, number]>>(resolve => {
              const seen: Array<[number, number]> = []
              const step = (): void => {
                const box = document
                  .querySelector('[data-testid="event-pill-band"]')!
                  .getBoundingClientRect()
                seen.push([box.top, box.height])
                if (seen.length === 12) resolve(seen)
                else requestAnimationFrame(step)
              }
              requestAnimationFrame(step)
            })
        )
        const band = (await readBand(session))!
        await m.takeScreenshot(ctx.artifact('landscape-videos.png'))
        await ctx.checkpoint('landscape-pills-only', {
          expect: [
            { id: 'event-pill-band' },
            { id: 'game-hero-actions', absent: true },
            { id: 'game-hero-replay', absent: true }
          ],
          readBack: async () => {
            expect(
              new Set(frames.map(frame => frame.join())).size,
              'a steady band'
            ).equals(1)
            // One line of pills and the band's own padding, no more: the
            // band is not taller than twice the pills it holds.
            expect(band.height).lessThan(2 * band.pillsHeight)
            expect(band.pillsTop).within(band.top, band.top + band.height)
            // Pegged above the picture, which starts below it.
            expect(band.top).at.least(0)
            expect(band.videoTop).not.equals(null)
            expect(band.videoTop!).at.least(band.top + band.height)
          }
        })
        // On Info the hero is drawn, sideways too, with its actions.
        await m.openLink({
          link: `${originOf(ctx)}/games/${world.ids.liveGame}?tab=info`
        })
        await eventually(async () => {
          expect(await heroActions(session)).deep.include.members([
            'Score',
            'Coach'
          ])
        })
        await ctx.checkpoint('landscape-info-actions', {
          expect: [{ id: 'event-hero' }, { id: 'game-hero-actions' }]
        })
        await m.tapOn({ text: 'Score', role: 'button' })
        await waitForText(session, 'Full game scoring')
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
