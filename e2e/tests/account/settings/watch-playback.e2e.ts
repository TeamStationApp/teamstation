import { expect } from 'chai'

import { defineHarness, type WebSession } from '../../../core/spec'
import { stackMedia } from '../../../rigs/media/stackSpace'
import {
  control,
  DESKTOP,
  EVENING_CLOCK,
  go,
  openSettings,
  PHONE,
  tap
} from './settingsScreens'

/**
 * A game's Videos while it plays (`settingsCleanup2.e2e.ts`'s E6 and
 * `settingsCleanup3.e2e.ts`'s video scenario, the same steps): the section
 * pills stay pinned above the playing video, the same video element plays on
 * through a turn of the phone, and it plays again after the other camera,
 * Box score and back.
 *
 * The world's Owls–Eagles final gets two cameras' recordings on the stack
 * itself (`stackMedia`'s single-file programme, HEVC), with a play in each,
 * where the legacy run answered the page with a local HLS stream.
 */

const PLAYING_FOR = 3

async function videoState(web: WebSession): Promise<{
  ready: number
  time: number
  paused: boolean
}> {
  return await web.page.$eval('video', node => {
    const video = node
    return {
      ready: video.readyState,
      time: video.currentTime,
      paused: video.paused
    }
  })
}

async function waitFor(
  web: WebSession,
  check: (state: { ready: number; time: number; paused: boolean }) => boolean,
  what: string,
  timeoutMs = 30000
): Promise<void> {
  const until = Date.now() + timeoutMs
  for (;;) {
    const state = await videoState(web).catch(() => null)
    if (state != null && check(state)) return
    if (Date.now() > until)
      throw new Error(`The video never ${what}: ${JSON.stringify(state)}`)
    await new Promise(resolve => setTimeout(resolve, 250))
  }
}

async function tapVideo(web: WebSession): Promise<void> {
  // The tap goes to the window's own pixels, so the video is brought into
  // view first: at the phone size it sits below the window's bottom.
  const centre = await web.page.$eval('video', node => {
    node.scrollIntoView({ block: 'center' })
    const r = node.getBoundingClientRect()
    return {
      x: Math.round(r.x + r.width / 2),
      y: Math.round(r.y + r.height / 2)
    }
  })
  const point = `${centre.x},${centre.y}`
  await web.m.tapOnPoint({ point })
  // A first tap on a player whose controls are hidden only shows them; a
  // second, while they show (2 s), plays.
  await new Promise(resolve => setTimeout(resolve, 400))
  if ((await videoState(web)).paused) await web.m.tapOnPoint({ point })
}

export default defineHarness({
  id: 'account/settings/watch-playback',
  title:
    'A game’s video plays on under pinned section pills, through a turn of the phone and back from Box score',
  kind: 'e2e',
  covers: [
    'src/app/screens/GameScreen.tsx',
    'src/app/screens/GameWatchLayout.tsx',
    'src/app/screens/GameWatchHead.tsx'
  ],
  stack: 'isolated',
  fixtures: ['settings-league'],
  exclusive: false,
  surfaces: {
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['video'], codecs: ['hevc'] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  // The one AI check of the playing video.
  costUsd: 0.05,
  minutes: 6,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'pinned-watch-through-rotation': async ctx => {
      const world = await ctx.fixture('settings-league')
      const { ids, nonce } = world
      const media = stackMedia(control(ctx))
      // Each camera's play has its own at-bat: a game holds one play per at-bat.
      for (const [index, camera] of ['Left field', 'Right field'].entries()) {
        const videoId = await media
          .singleFile({
            videoId: `vid_settings_${camera === 'Left field' ? 'left' : 'right'}_${nonce}`,
            gameId: ids.watchGame,
            title: camera,
            startAt: '2027-04-10T19:00:00.000Z',
            seconds: 90
          })
          .then(made => made.videoId)
        await media.play({
          gameId: ids.watchGame,
          battingTeamId: ids.owls,
          videoId,
          secondsIn: 10,
          atBatIndex: index
        })
      }
      const opened = await openSettings(ctx, {
        world,
        size: DESKTOP,
        emulation: { clock: EVENING_CLOCK, h264: true }
      })
      const { web } = opened
      await go(opened, web, `/games/${ids.watchGame}?tab=watch`, 'Left field')
      await waitFor(web, state => state.ready >= 2, 'loaded')
      await web.m.startRecording({ path: ctx.artifact('watch-pinning.mp4') })
      try {
        await web.resize(PHONE)
        await tapVideo(web)
        await waitFor(web, state => state.time > 0.5, 'started')
        await web.m.scroll({ direction: 'DOWN' })
        await web.m.waitForAnimationToEnd().catch(() => undefined)
        const playingAt = (await videoState(web)).time
        await waitFor(
          web,
          state => state.time >= playingAt + PLAYING_FOR,
          'played on'
        )
        const positions = await web.page.evaluate(() => {
          const tabs = document.querySelector('[aria-label="Game sections"]')
          const video = document.querySelector('video')
          if (tabs == null || video == null)
            throw new Error('No pills or video')
          return {
            tabs: tabs.getBoundingClientRect().top,
            video: video.getBoundingClientRect().top
          }
        })
        expect(
          positions.tabs,
          `watch pills pinned: ${JSON.stringify(positions)}`
        ).within(40, 65)
        expect(positions.video, 'video clears the pinned sections').greaterThan(
          positions.tabs
        )
        await ctx.checkpoint('video', {
          compare: 'ai',
          prompt:
            'A video is playing below a row of section pills (Info, Videos, Box score) pinned under the header.'
        })
        // The same element plays on through a turn of the phone.
        await web.page.evaluate(() => {
          ;(window as unknown as { __e2eVideo: unknown }).__e2eVideo =
            document.querySelector('video')
        })
        await web.resize({ width: PHONE.height, height: PHONE.width })
        await web.page.waitForFunction(
          (width: number) => innerWidth === width,
          {},
          PHONE.height
        )
        expect(
          await web.page.evaluate(() => {
            const kept = (window as unknown as { __e2eVideo: Element | null })
              .__e2eVideo
            // No `?.` in the page: the test transform's helper is not there.
            return kept === null ? false : kept.isConnected
          }),
          'the same video survives the turn'
        ).equals(true)
        await waitFor(
          web,
          state => !state.paused && state.time > 1,
          'kept playing'
        )
        await tap(web, 'Right field', 'tab')
        await waitFor(web, state => state.ready >= 2, 'loaded the other camera')
        await tap(web, 'Box score', 'tab')
        await tap(web, 'Videos', 'tab')
        await waitFor(web, state => state.ready >= 2, 'loaded again')
        if ((await videoState(web)).paused) await tapVideo(web)
        const returnedAt = (await videoState(web)).time
        await waitFor(
          web,
          state => !state.paused && state.time >= returnedAt + PLAYING_FOR,
          'played after coming back'
        )
        await web.resize(PHONE)
      } finally {
        await web.m.stopRecording().catch(() => undefined)
      }
    }
  }
})
