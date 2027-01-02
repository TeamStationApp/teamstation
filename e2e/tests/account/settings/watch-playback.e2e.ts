import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import {
  MEDIA_COUNTERS_SCRIPT,
  type MediaCounters,
  untilPlayed
} from '../../../core/video'
import { stackMedia } from '../../../rigs/media/stackSpace'
import {
  control,
  DESKTOP,
  evaluate,
  EVENING_CLOCK,
  expression,
  go,
  openSettings,
  PHONE,
  tap,
  type Web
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
 *
 * Its playlists pass through the fault server, so the stream faults reach
 * it: under `frozen-video` the picture stops after the one segment served,
 * and under `no-audio` the tapped video decodes no sound. Both are
 * `VideoCheckError`s at the video layer, from `untilPlayed`.
 */

const PLAYING_FOR = 3

/** The stack's recordings' HLS target duration (`remuxToHlsArgs`' 6 s). */
const TARGET_MS = 6000

/** The page's video's counters, as `MEDIA_COUNTERS_SCRIPT` reads them. */
async function counters(web: Web): Promise<MediaCounters> {
  const read = await expression<MediaCounters | null>(
    web,
    MEDIA_COUNTERS_SCRIPT
  )
  if (read == null) throw new Error('No video')
  return read
}

/**
 * The stream fault's pieces the page fetched, from its resource timing: the
 * maps and segments a rewritten playlist sent to `/__e2e/stream/`, none
 * without a stream fault.
 */
async function streamPieces(web: Web): Promise<string[]> {
  return await evaluate(web, () =>
    performance
      .getEntriesByType('resource')
      .map(entry => entry.name)
      .filter(name => name.includes('/__e2e/stream/'))
  )
}

async function videoState(web: Web): Promise<{
  ready: number
  time: number
  paused: boolean
}> {
  return await evaluate(web, () => {
    const video = document.querySelector('video')!
    return {
      ready: video.readyState,
      time: video.currentTime,
      paused: video.paused
    }
  })
}

async function waitFor(
  web: Web,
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

async function tapVideo(web: Web, width: number): Promise<void> {
  // After a resize the page lays out again for the new width: the video's
  // centre is read once it has and stands still for two frames. The tap
  // goes to the window's own pixels, and the page is not scrolled, which
  // the pinned-pills check after the tap starts from.
  await web.web.waitFor(
    (wanted: number) => {
      const video = document.querySelector('video')
      return (
        innerWidth === wanted &&
        video !== null &&
        video.getBoundingClientRect().right <= innerWidth
      )
    },
    {},
    width
  )
  const centre = await evaluate(web, async () => {
    const node = document.querySelector('video')!
    let last = ''
    for (let i = 0; i < 60; i++) {
      await new Promise(resolve => requestAnimationFrame(resolve))
      const r = node.getBoundingClientRect()
      const now = [r.x, r.y, r.width, r.height].join(',')
      if (now === last) break
      last = now
    }
    const r = node.getBoundingClientRect()
    const x = Math.round(r.x + r.width / 2)
    const y = Math.round(r.y + r.height / 2)
    const hit = document.elementFromPoint(x, y)
    const layer =
      hit === null ? null : hit.closest('[data-testid="gameVideoZones"]')
    return { x, y, onPlayer: layer !== null }
  })
  if (!centre.onPlayer) {
    throw new Error(
      `The video's centre (${centre.x}, ${centre.y}) is not on the player's tap layer`
    )
  }
  // The centre plays or pauses, whether the controls show or not.
  await web.m.tapOnPoint({ point: `${centre.x},${centre.y}` })
}

/**
 * Scrolls the page down by half its height, as a finger's swipe would. The
 * driver's own scroll acts at the window's middle, which on a desktop
 * browser narrowed to a phone's width lies beside the page, so the page's
 * own scroll container (the video's nearest scrolling ancestor, else the
 * document) is scrolled from inside it.
 */
async function scrollPageDown(web: Web): Promise<void> {
  await web.m.evalBrowserScript({
    script: [
      "let box = document.querySelector('video')",
      'while (box !== null && !(box.scrollHeight > box.clientHeight && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement',
      'const target = box === null ? document.scrollingElement : box',
      "target.scrollBy({ top: Math.round(innerHeight / 2), behavior: 'instant' })"
    ].join('\n')
  })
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
  faults: ['frozen-video', 'no-audio'],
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
        await tapVideo(web, PHONE.width)
        await waitFor(web, state => state.time > 0.5, 'started')
        await scrollPageDown(web)
        await web.m.waitForAnimationToEnd().catch(() => undefined)
        // Written before the check, which a stream fault fails.
        writeFileSync(
          ctx.artifact('stream-pieces.json'),
          JSON.stringify(await streamPieces(web))
        )
        // Its picture and sound keep moving for two target durations of play,
        // which one served segment cannot cover: frames that stop are
        // `frozen`, sound that never decodes is "no audio decoded", both
        // caught at the video layer. A person's tap plays it heard; a driven
        // tap can be refused unmuted play, and the app then plays it muted.
        // Chrome decodes a muted track all the same, so the decoded audio is
        // what is checked, not `muted`.
        await untilPlayed(
          'the video, scrolled',
          async () => await counters(web),
          {
            seconds: (2 * TARGET_MS) / 1000,
            spanMs: 2 * TARGET_MS,
            targetMs: TARGET_MS,
            expectAudio: true,
            ms: 5 * TARGET_MS
          }
        )
        const positions = await evaluate(web, () => {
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
        await evaluate(web, () => {
          ;(window as unknown as { __e2eVideo: unknown }).__e2eVideo =
            document.querySelector('video')
          return true
        })
        await web.resize({ width: PHONE.height, height: PHONE.width })
        await web.web.waitFor(
          (width: number) => innerWidth === width,
          {},
          PHONE.height
        )
        expect(
          await evaluate(web, () => {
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
        // Sideways the two pages share no head, so the pills slide in with
        // the page: pressed before it lands, "Videos" is not there yet.
        await web.m.waitForAnimationToEnd().catch(() => undefined)
        await tap(web, 'Videos', 'tab')
        await waitFor(web, state => state.ready >= 2, 'loaded again')
        // Turned: the window is the phone's height wide.
        if ((await videoState(web)).paused) await tapVideo(web, PHONE.height)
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
