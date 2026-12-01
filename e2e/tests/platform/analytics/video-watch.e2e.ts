import { expect } from 'chai'

import { BlockedError } from '../../../core/result'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import type { GoldenOptions } from '../../../core/visual'
import { appLink, openInApp } from '../../../rigs/app/pointAtStack'
import { stackControl, stackMedia } from '../../../rigs/media/stackSpace'
import {
  analyticsRowsWhen,
  readerToken
} from '../../../rigs/platform/analyticsQuery'
import {
  eventsQuery,
  missingEvents,
  otherViewers,
  PHONE_APP,
  PHONE_VIDEO_EVENTS,
  playerSessions,
  watchedMs,
  WEB_APP,
  WEB_VIDEO_EVENTS
} from '../../../rigs/platform/analyticsRows'
import { seedGolden } from '../../../rigs/platform/seedMasks'

/**
 * Watching a game's video reaches the analytics as watched: the second
 * account opens the finished game's 60-second recording full screen and
 * plays it for 20 s, pauses 5 s, then on the web seeks 10 s on, plays 5 s
 * and leaves; in the apps resumes 5 s, goes to the home screen and back,
 * and seeks to near the end, which it plays out. The stored rows hold every
 * playback event, all the viewer's and of one player session, and watched
 * time without the pause, the seek's jump or the time away: 23–29 s on the
 * web, 33–39 s in the apps.
 *
 * Device Farm: this file and what it imports outside `e2e/core` name no
 * step a cloud phone lacks.
 */

const DESKTOP = { width: 1280, height: 800 }
const VIDEO_SECONDS = 60

const wait = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/** The world's finished game with a 60-second recording made on the stack. */
async function gameWithVideo(ctx: HarnessContext): Promise<{
  gameId: string
  videoId: string
  secondId: string
  token: string
  nonce: string
}> {
  const world = await ctx.fixture('observability-funnel')
  // The node administrator's query, checked before anything is watched.
  const token = await readerToken(ctx.stack.origin, world.accounts.admin)
  const media = stackMedia(stackControl(ctx))
  const { videoId } = await media.singleFile({
    videoId: `vid_watch${Date.now().toString(36)}${world.nonce}`,
    gameId: world.ids.game,
    title: 'Watched recording',
    startAt: new Date(Date.now() - 3_600_000).toISOString(),
    seconds: VIDEO_SECONDS
  })
  return {
    gameId: world.ids.game,
    videoId,
    secondId: world.accounts.second.userId,
    token,
    nonce: world.nonce
  }
}

/** The paused viewer's golden: its seed-varying parts and its picture left out. */
async function pausedGolden(
  web: WebSession,
  nonce: string
): Promise<GoldenOptions> {
  const seeded = await seedGolden(web.m, { nonce, ids: ['emblem'] }, web)
  return { ...seeded, mask: [...(seeded.mask ?? []), { css: 'video' }] }
}

/** The full-screen viewer's own address: the video, heard. */
function viewerQuery(videoId: string): string {
  return `angles=${encodeURIComponent(videoId)}&audio=${encodeURIComponent(videoId)}`
}

/** The stored playback, checked against what the viewer did. */
async function expectWatched(
  ctx: HarnessContext,
  options: {
    token: string
    since: string
    app: string
    videoId: string
    viewer: string
    events: readonly string[]
    last: string
    watched: [number, number]
  }
): Promise<void> {
  const rows = await analyticsRowsWhen(
    ctx.stack.origin,
    options.token,
    eventsQuery({
      since: options.since,
      app: options.app,
      videoId: options.videoId
    }),
    all => {
      expect(
        missingEvents(all, [options.last]),
        'the viewing ended'
      ).deep.equals([])
    },
    60_000
  )
  expect(missingEvents(rows, options.events), 'events missing').deep.equals([])
  expect(otherViewers(rows, options.viewer), 'other viewers').deep.equals([])
  expect(playerSessions(rows), 'player sessions').equals(1)
  const ms = watchedMs(rows)
  expect(ms, 'watched ms').within(options.watched[0], options.watched[1])
}

/**
 * Opens the full-screen viewer from the card's top-right square, "Watch full
 * screen". The square is there only once the card's picture can play, and
 * then a press of it while the controls are hidden only shows them; the
 * press that opens comes while they show, which they do for two seconds
 * (`PlayerSurface.tsx`, `pressMayAct`, `CARD_HIDE_MS`). Two separate taps
 * can land more than two seconds apart on a cloud phone, so the two are one
 * maestro-d step, 400 ms apart. Should the viewer still not be up, it is
 * opened by the address the square itself goes to (`angles=` the video,
 * `GameScreen.tsx` `openPlayer`), and the run says so.
 */
async function openFullScreen(
  ctx: HarnessContext,
  m: any,
  opened: () => Promise<boolean>,
  direct: () => Promise<void>
): Promise<void> {
  await m.assertVisible({ id: 'gameVideoOpen', timeout: 30_000 })
  await m.tapOn({ id: 'gameVideoOpen', repeat: 2, delay: 400 })
  if (await opened()) return
  ctx.degrade(
    'Watch full screen did not open the viewer here: it was opened by its address'
  )
  await direct()
  if (!(await opened()))
    throw new Error(
      'The full-screen viewer did not open, by its square or its address'
    )
}

/** The full viewer's `<video>`, read and never acted on. */
async function playerState(
  web: WebSession
): Promise<{ paused: boolean; t: number; ready: number } | null> {
  return await web.page.evaluate(() => {
    const video = [...document.querySelectorAll('video')].find(
      one => one.closest('#root') == null
    )
    return video == null
      ? null
      : { paused: video.paused, t: video.currentTime, ready: video.readyState }
  })
}

async function untilPlayer(
  web: WebSession,
  wanted: (state: { paused: boolean; t: number; ready: number }) => boolean
): Promise<{ paused: boolean; t: number; ready: number }> {
  for (let i = 0; i < 30; i++) {
    const state = await playerState(web)
    if (state != null && wanted(state)) return state
    await wait(500)
  }
  throw new Error('The player did not reach the expected state')
}

async function onWeb(ctx: HarnessContext): Promise<void> {
  const { gameId, videoId, secondId, token, nonce } = await gameWithVideo(ctx)
  const since = new Date(Date.now() - 5000).toISOString()
  const web = await ctx.browser(DESKTOP, { h264: true })
  const { m } = web
  await m.openLink({ link: `${ctx.stack.origin}/sign-in` })
  await ctx.signIn('second')
  await m.openLink({
    link: `${ctx.stack.origin}/games/${gameId}?video=${videoId}`
  })
  await openFullScreen(
    ctx,
    m,
    async () => {
      // The full viewer's own player, outside the page's root.
      for (let i = 0; i < 20; i++) {
        if ((await playerState(web)) != null) return true
        await wait(500)
      }
      return false
    },
    async () => {
      await m.openLink({
        link: `${ctx.stack.origin}/games/${gameId}?${viewerQuery(videoId)}`
      })
    }
  )
  await untilPlayer(web, state => !state.paused && state.ready >= 3)
  await wait(20_000)
  await m.pressKey({ key: 'Space' })
  const stopped = await untilPlayer(web, state => state.paused)
  await wait(5000)
  await ctx.checkpoint('paused-full-screen', {
    expect: [{ text: 'Close' }],
    readBack: async () => {
      const now = await playerState(web)
      expect(now?.paused, 'still paused').equals(true)
      expect(
        Math.abs((now?.t ?? 0) - stopped.t),
        'paused video advanced'
      ).lessThan(0.5)
    },
    // The picture is a test pattern's moving frame; the world's names and
    // emblems differ seed to seed.
    golden: await pausedGolden(web, nonce)
  })
  await m.pressKey({ key: 'Right' })
  await untilPlayer(web, state => state.t > stopped.t + 8)
  await m.pressKey({ key: 'Space' })
  await untilPlayer(web, state => !state.paused && state.ready >= 3)
  await wait(5000)
  await m.pressKey({ key: 'Tab' })
  await m.tapOn({ text: 'Close' })
  await ctx.checkpoint('left-player', {
    expect: [{ text: 'Watch full screen', timeout: 15_000 }],
    readBack: async () => {
      await expectWatched(ctx, {
        token,
        since,
        app: WEB_APP,
        videoId,
        viewer: secondId,
        events: WEB_VIDEO_EVENTS,
        last: 'video_left',
        watched: [23_000, 29_000]
      })
    }
  })
}

/** A node of the phone's hierarchy, as far as the player's controls go. */
interface Node {
  text?: string
  accessibilityText?: string
  type?: string
  bounds?: { x: number; y: number; width: number; height: number }
  children?: Node[]
}

/** The full-screen angles' bounds: the press grid lies on them. */
function anglesOf(node: Node): Array<NonNullable<Node['bounds']>> {
  const label = String(node.text ?? node.accessibilityText ?? '')
  return [
    ...(label.endsWith(' angle') && node.bounds != null ? [node.bounds] : []),
    ...(node.children ?? []).flatMap(anglesOf)
  ]
}

function trackOf(node: Node): Node['bounds'] {
  if (node.text === 'Position in the game' || node.type === 'SeekBar') {
    return node.bounds
  }
  for (const child of node.children ?? []) {
    const found = trackOf(child)
    if (found != null) return found
  }
  return undefined
}

async function onPhone(ctx: HarnessContext): Promise<void> {
  const { gameId, videoId, secondId, token } = await gameWithVideo(ctx)
  const since = new Date(Date.now() - 5000).toISOString()
  const appId = ctx.app(
    ctx.surface === 'ios-app' ? 'teamstation-ios' : 'teamstation-android'
  )
  const m = await ctx.attach('phone', { appId })
  await ctx.signIn('second')
  await openInApp(m, appId, appLink(`games/${gameId}?video=${videoId}`))
  const viewer = async (timeout: number): Promise<boolean> =>
    await m.assertVisible({ id: 'grid-touches', timeout }).then(
      () => true,
      () => false
    )
  await openFullScreen(
    ctx,
    m,
    async () => await viewer(10_000),
    async () => {
      await openInApp(
        m,
        appId,
        appLink(`games/${gameId}?${viewerQuery(videoId)}`)
      )
    }
  )
  await wait(20_000)
  // The centre of the picture toggles playback.
  await m.tapOn({ id: 'grid-touches' })
  await wait(5000)
  await m.tapOn({ id: 'grid-touches' })
  await wait(5000)
  await m.pressKey({ key: 'HOME' })
  await wait(5000)
  // Back through the launcher, which keeps the player and its session.
  await m.launchApp({ appId, stopApp: false })
  await wait(5000)
  // The press grid's bottom row is the scrub line; its top row brings the
  // controls, the ✕ among them.
  const gridRow = async (row: number): Promise<string> => {
    const rects = anglesOf((await m.hierarchy()) as Node)
    if (rects.length === 0) throw new Error('Full-screen angle required')
    const top = Math.min(...rects.map(rect => rect.y))
    const bottom = Math.max(...rects.map(rect => rect.y + rect.height))
    const x = rects[0].x + rects[0].width / 2
    return `${Math.round(x)},${Math.round(top + ((row + 0.5) * (bottom - top)) / 4)}`
  }
  await m.tapOn({ point: await gridRow(3) })
  const track = trackOf((await m.hierarchy()) as Node)
  if (track == null) throw new Error('Visible native transport required')
  await ctx.checkpoint('transport-shown', {
    expect: [{ text: 'Position in the game' }]
  })
  await m.tapOn({
    point: `${Math.round(track.x + track.width * 0.9)},${Math.round(track.y + track.height / 2)}`
  })
  await wait(8000)
  await m.tapOn({ point: await gridRow(0) })
  await m.tapOn({ text: '^Close$' })
  await ctx.checkpoint('left-player', {
    expect: [{ text: 'Watch full screen', timeout: 15_000 }],
    readBack: async () => {
      await expectWatched(ctx, {
        token,
        since,
        app: PHONE_APP,
        videoId,
        viewer: secondId,
        events: PHONE_VIDEO_EVENTS,
        last: 'video_completed',
        watched: [33_000, 39_000]
      })
    }
  })
}

export default defineHarness({
  id: 'platform/analytics/video-watch',
  title:
    'Playing, pausing, seeking, leaving and finishing a game video reach the analytics as the viewer’s watched time',
  kind: 'e2e',
  covers: [
    'src/app/observability/useVideoAnalytics.ts',
    'src/app/observability/watchPlayer.ts',
    'src/common/observability/watch.ts',
    'src/server/observability/analytics.ts'
  ],
  stack: 'isolated',
  fixtures: ['observability-funnel'],
  exclusive: false,
  surfaces: {
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['video'], codecs: ['hevc'] }
    },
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
  minutes: 6,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'video-watch': async ctx => {
      if (ctx.stack.control == null) {
        throw new BlockedError('this stack has no control routes')
      }
      if (ctx.surface === 'web-chromium') await onWeb(ctx)
      else await onPhone(ctx)
    }
  }
})
