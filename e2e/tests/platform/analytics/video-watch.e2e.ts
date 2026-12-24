import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { CARD_HIDE_MS } from '../../../../src/app/player/cardScrub'
import { masonGap } from '../../../core/masonGap'
import { BlockedError } from '../../../core/result'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import type { GoldenOptions } from '../../../core/visual'
import { appLink, openInApp } from '../../../rigs/app/pointAtStack'
import { stackControl, stackMedia } from '../../../rigs/media/stackSpace'
import { scriptLiteral } from '../../../rigs/pageScript'
import {
  analyticsRowsWhen,
  readerToken
} from '../../../rigs/platform/analyticsQuery'
import {
  type AnalyticsRow,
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
import { SEED_VARYING, seedGolden } from '../../../rigs/platform/seedMasks'
import {
  type Bounds,
  holdMs,
  landedReads,
  type Moment,
  newestEvent,
  playbackEvents,
  type PlayPoint,
  REACT_MS,
  reportedBounds,
  type ReportedEvent,
  reportedPositions,
  shownPlayhead,
  stretchBounds,
  tells,
  timed,
  trackOf,
  type Transport,
  transportOf,
  watchWindow
} from '../../../rigs/platform/watchWindow'

/**
 * Watching a game's video reaches the analytics as watched: the second
 * account opens the finished game's 60-second recording full screen, plays
 * it to 20 s and pauses it, then on the web seeks 10 s on, plays 5 s more
 * and leaves; in the apps plays 5 s more, goes to the home screen and back,
 * plays 5 s more and seeks to near the end, which it plays out. The stored
 * rows hold every playback event, all the viewer's and of one player
 * session, and watched time without the pause, the seek's jump or the time
 * away.
 *
 * Every wait is on the player: its playhead read off the page's `<video>` on
 * the web and off the native transport in the apps. The watched time is
 * expected within the play the run measured (`watchWindow.ts`): each stretch
 * between a step that started play and one that stopped it, on the runner's
 * clock, narrowed by the playhead's reads, since a phone in the cloud takes
 * seconds over each step while the video plays on. The pause, and the time
 * away, are held until counting them would show in that window; where the
 * window still ends up wider, the run says so.
 *
 * On an iPhone whose hierarchy holds the viewer but never its transport (it
 * hides `CARD_HIDE_MS` after the tap that shows it, playing or paused, and
 * the dump returns later: a bench iPhone, 2026-12-03), the playhead cannot be
 * read. There each stretch's play is taken from the positions (`pos`, the
 * player's `currentTime`) the app reports on its own playback events, with
 * the runner's clock giving the most; the waits are on those stored events,
 * and the pause standing still is the app's own report of where it paused
 * and resumed. That is app-reported, weaker evidence than a playhead read,
 * and the run is degraded to say so (`watch-window.json` `evidence`).
 *
 * Device Farm: this file and what it imports outside `e2e/core` name no
 * step a cloud phone lacks.
 */

const DESKTOP = { width: 1280, height: 800 }
const VIDEO_SECONDS = 60
/** The take is played to this far into it before the pause. */
const FIRST_PLAY_SECONDS = 20
/** And this far on after the pause, and again after the time away. */
const PLAY_ON_SECONDS = 5
/** A hang guard on each wait for the player, never a budget. */
const GUARD_MS = (VIDEO_SECONDS + 60) * 1000
/** Between reads while waiting on the player. */
const POLL_MS = 250
/** A hang guard on the wait for the controls to hide: they hide 2 s after the last call, then fade for 250 ms. */
const CONTROLS_HIDE_GUARD_MS = 15_000
/** Two reads this far apart show a playing video's clock move. */
const STILL_MS = 1500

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
  // The page holds more than one `<video>`, and a plain `video` mask covers
  // only the first: every drawn one joins the seed mask instead.
  await web.m.evalBrowserScript({
    script: `{ const varying = ${scriptLiteral(SEED_VARYING)}
    for (const video of document.querySelectorAll('video')) {
      const box = video.getBoundingClientRect()
      if (box.width > 0 && box.height > 0 && getComputedStyle(video).visibility === 'visible')
        video.setAttribute(varying, '')
    } }`
  })
  return seeded
}

/** The full-screen viewer's own address: the video, heard. */
function viewerQuery(videoId: string): string {
  return `angles=${encodeURIComponent(videoId)}&audio=${encodeURIComponent(videoId)}`
}

/**
 * The watched time the run measured: its stretches of play together, kept
 * as an artifact. Time the app must not count (`unwatched`, ms surely spent
 * paused or away) is checked to be longer than the window is wide, so that
 * counting it would show; where it is not, the run is degraded with why.
 */
function measuredWindow(
  ctx: HarnessContext,
  stretches: Record<string, Bounds>,
  unwatched: Record<string, number>,
  evidence: Record<string, unknown> = { evidence: 'runner-read playhead' }
): Bounds {
  const window = watchWindow(Object.values(stretches))
  writeFileSync(
    ctx.artifact('watch-window.json'),
    `${JSON.stringify({ ...evidence, stretches, window, unwatched }, null, 2)}\n`
  )
  for (const [what, ms] of Object.entries(unwatched)) {
    if (!tells(window, ms))
      ctx.degrade(
        `Time ${what} (${Math.round(ms)} ms) is no longer than the measured window is wide (${Math.round(window.max - window.min)} ms): this run cannot tell it from play`
      )
  }
  return window
}

/** Whether a hierarchy holds the full-screen viewer's touch layer. */
const holdsViewer = (node: { id?: string; children?: unknown[] }): boolean =>
  node.id === 'grid-touches' ||
  (node.children ?? []).some(child =>
    holdsViewer(child as { id?: string; children?: unknown[] })
  )

/** The hierarchy holds the viewer, but its transport never shows in it. */
class TransportHidden extends Error {
  constructor() {
    super('Visible native transport required')
  }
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
    /** The window, or how to make it of the stored rows. */
    watched: Bounds | ((rows: AnalyticsRow[]) => Bounds)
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
  const watched =
    typeof options.watched === 'function'
      ? options.watched(rows)
      : options.watched
  const ms = watchedMs(rows)
  expect(ms, 'watched ms, against the play the run measured').within(
    Math.floor(watched.min),
    Math.ceil(watched.max)
  )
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

interface PlayerState {
  paused: boolean
  t: number
  ready: number
}

/** The full viewer's `<video>`, read and never acted on. */
async function playerState(web: WebSession): Promise<PlayerState | null> {
  return await web.web.evaluate(() => {
    const video = [...document.querySelectorAll('video')].find(
      one => one.closest('#root') == null
    )
    return video == null
      ? null
      : { paused: video.paused, t: video.currentTime, ready: video.readyState }
  })
}

/**
 * Waits, bounded, until the full viewer's controls have hidden themselves.
 * The pause's key shows them for two seconds (`useMultiCam.ts`
 * `useAutoHide`, `BAR_HIDE_MS`), so a capture that does not wait lands on
 * either side of that deadline by how fast the browser answers. Hidden is
 * the ✕'s layer and the bar, past its 250 ms fade (`MultiCamBar.tsx`), both
 * drawn at opacity 0. A read in the page moves no pointer, so it calls
 * nothing back up.
 */
async function controlsHidden(web: WebSession): Promise<void> {
  await web.web.waitFor(
    () => {
      // The full viewer's own, outside the page's root.
      const viewer = (one: Element): boolean => one.closest('#root') == null
      const exits = [
        ...document.querySelectorAll('[role="button"][aria-label="Close"]')
      ]
        .filter(viewer)
        .map(one => one.parentElement)
      const bars = [...document.querySelectorAll('[role="slider"]')]
        .filter(viewer)
        .map(one => one.closest('[aria-hidden]'))
      const layers = [...exits, ...bars]
      return (
        exits.length > 0 &&
        bars.length > 0 &&
        layers.every(
          layer => layer != null && getComputedStyle(layer).opacity === '0'
        )
      )
    },
    { timeout: CONTROLS_HIDE_GUARD_MS }
  )
}

/** A read of the `<video>`, and when it was taken. */
type PlayerRead = Moment & { state: PlayerState }

/**
 * Reads the full viewer's `<video>` until `wanted` holds; `wanted` may
 * throw, which ends the wait.
 */
async function untilPlayer(
  web: WebSession,
  wanted: (state: PlayerState) => boolean,
  what: string
): Promise<PlayerRead> {
  const end = Date.now() + GUARD_MS
  for (;;) {
    const read = await timed(async () => await playerState(web))
    if (read.value != null && wanted(read.value))
      return { after: read.after, by: read.by, state: read.value }
    if (Date.now() >= end) throw new Error(`The player did not ${what}`)
    await wait(POLL_MS)
  }
}

/** A read of the `<video>` as a point of play: its playhead is exact. */
function exactly(read: PlayerRead): PlayPoint {
  return {
    after: read.after,
    by: read.by,
    playhead: [read.state.t, read.state.t]
  }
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
  const opening = await timed(async () => {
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
  })
  const started = await untilPlayer(
    web,
    state => !state.paused && state.ready >= 3,
    'play'
  )
  const played = await untilPlayer(
    web,
    state => !state.paused && state.t >= FIRST_PLAY_SECONDS,
    `play to ${FIRST_PLAY_SECONDS} s`
  )
  const pause = await timed(async () => await m.pressKey({ key: 'Space' }))
  const stopped = await untilPlayer(web, state => state.paused, 'pause')
  const first = stretchBounds([
    // Play began once the viewer was opened, somewhere from the take's start.
    { after: opening.after, by: opening.by, playhead: [0, Infinity] },
    exactly(started),
    exactly(played),
    {
      after: pause.after,
      by: pause.by,
      playhead: [stopped.state.t, stopped.state.t]
    }
  ])
  // One state on every browser, however fast it answers: the controls hidden.
  await controlsHidden(web)
  await ctx.checkpoint('paused-full-screen', {
    expect: [{ text: 'Close' }],
    readBack: async () => {
      const now = await playerState(web)
      expect(now?.paused, 'still paused').equals(true)
      expect(
        Math.abs((now?.t ?? 0) - stopped.state.t),
        'paused video advanced'
      ).lessThan(0.5)
    },
    // The picture is a test pattern's moving frame; the world's names and
    // emblems differ seed to seed.
    golden: await pausedGolden(web, nonce)
  })
  const holdFor = holdMs([first], 2)
  await untilPlayer(
    web,
    state => {
      if (!state.paused || Math.abs(state.t - stopped.state.t) >= 0.5)
        throw new Error('The paused video moved')
      return Date.now() - pause.by >= holdFor
    },
    'stay paused'
  )
  await m.pressKey({ key: 'Right' })
  const sought = await untilPlayer(
    web,
    state => state.paused && state.t > stopped.state.t + 8,
    'seek on while paused'
  )
  const resume = await timed(async () => await m.pressKey({ key: 'Space' }))
  const resumed = await untilPlayer(
    web,
    state => !state.paused && state.ready >= 3,
    'resume'
  )
  const playedOn = await untilPlayer(
    web,
    state => !state.paused && state.t >= sought.state.t + PLAY_ON_SECONDS,
    `play on ${PLAY_ON_SECONDS} s`
  )
  const leave = await timed(async () => {
    await m.pressKey({ key: 'Tab' })
    await m.tapOn({ text: 'Close' })
  })
  const second = stretchBounds([
    {
      after: resume.after,
      by: resume.by,
      playhead: [sought.state.t, sought.state.t]
    },
    exactly(resumed),
    exactly(playedOn),
    { after: leave.after, by: leave.by }
  ])
  const watched = measuredWindow(
    ctx,
    { first, second },
    { paused: resume.after - pause.by - REACT_MS }
  )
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
        watched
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

/** A read of the native transport, and when it was taken. */
type TransportRead = PlayPoint & { transport: Transport }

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
  const viewerGone = async (timeout: number): Promise<boolean> =>
    await m.assertNotVisible({ id: 'grid-touches', timeout }).then(
      () => true,
      () => false
    )
  const opening = await timed(async () => {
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
  })
  // The press grid lies on the picture, four by four (`pressGrid.ts`): its
  // middle toggles playback, its top-centre squares only bring the controls
  // up, its bottom row is the scrub line, its top-right square the ✕. A
  // press on the last two while the controls are hidden only shows them,
  // for two seconds (`CARD_HIDE_MS`), and on a cloud phone separate steps
  // can take longer than that. So a press that acts waits for the controls
  // to hide (`untilHidden`), then is two taps in one maestro-d step, 400 ms
  // apart: the first shows the controls, the second acts. The picture is the
  // top of the viewer on a phone held upright, not the middle of the screen.
  let grid: {
    top: number
    bottom: number
    left: number
    right: number
  } | null = null
  const gridPoint = async (row: number, column: number): Promise<string> => {
    if (grid == null) {
      const rects = anglesOf((await m.hierarchy()) as Node)
      if (rects.length === 0) throw new Error('Full-screen angle required')
      grid = {
        top: Math.min(...rects.map(rect => rect.y)),
        bottom: Math.max(...rects.map(rect => rect.y + rect.height)),
        left: Math.min(...rects.map(rect => rect.x)),
        right: Math.max(...rects.map(rect => rect.x + rect.width))
      }
    }
    const { top, bottom, left, right } = grid
    return `${Math.round(left + ((column + 0.5) * (right - left)) / 4)},${Math.round(top + ((row + 0.5) * (bottom - top)) / 4)}`
  }
  /** When a press last brought the controls up, on the runner's clock. */
  let shownAt = 0
  const press = async (
    point: string,
    options: Record<string, unknown> = {}
  ): Promise<Moment> => {
    // Never tapped again for a screen that looks the same: a second tap on
    // the middle would undo the first.
    const step = await timed(
      async () =>
        await m.tapOn({ point, retryTapIfNoChange: false, ...options })
    )
    shownAt = step.by
    return { after: step.after, by: step.by }
  }
  /** The transport, called up by a top-centre square, which runs nothing, and read. */
  const read = async (): Promise<TransportRead> => {
    const reveal = await gridPoint(0, 1.5)
    for (let attempt = 1; ; attempt++) {
      await press(reveal)
      const looked = await timed(async () => (await m.hierarchy()) as Node)
      const transport = transportOf(looked.value)
      if (transport != null)
        return {
          after: looked.after,
          by: looked.by,
          playhead: shownPlayhead(transport.at),
          transport
        }
      if (attempt >= 5) {
        // The cloud iPhone's page source can leave the playing full-screen
        // viewer out altogether (run 2026-12-03 06:55: the viewer on screen,
        // the hierarchy the game page under it): no read of it can be made.
        if (!holdsViewer(looked.value))
          throw new BlockedError(
            masonGap(
              'cloud-ios-viewer-source',
              'the hierarchy holds no full-screen viewer (no grid-touches) while it plays: the transport cannot be read'
            )
          )
        // The transport hides 2 s after the tap that shows it (`useAutoHide`,
        // `CARD_HIDE_MS`), playing or paused, and leaves the hierarchy; a
        // dump can return after that (bench iPhone, 2026-12-03).
        throw new TransportHidden()
      }
      await wait(POLL_MS)
    }
  }
  /** Reads the transport until `wanted` holds of it; every read, in order. */
  const until = async (
    wanted: (transport: Transport) => boolean,
    what: string
  ): Promise<TransportRead[]> => {
    const end = Date.now() + GUARD_MS
    const reads: TransportRead[] = []
    for (;;) {
      const one = await read()
      reads.push(one)
      if (wanted(one.transport)) return reads
      if (Date.now() >= end) throw new Error(`The playhead did not ${what}`)
      await wait(POLL_MS)
    }
  }
  /** The video stopped: its clock stood still across reads `STILL_MS` apart. */
  const untilStill = async (what: string): Promise<TransportRead> => {
    const end = Date.now() + GUARD_MS
    let from = await read()
    for (;;) {
      await wait(POLL_MS)
      const next = await read()
      if (next.transport.at !== from.transport.at) from = next
      else if (next.after - from.by >= STILL_MS) return next
      if (Date.now() >= end) throw new Error(`The video did not ${what}`)
    }
  }
  /**
   * The controls gone again, for a press that must first show them: read off
   * the hierarchy where it drops the hidden transport, and where it keeps it,
   * the app's own hide, `CARD_HIDE_MS` after the press that showed them.
   */
  const untilHidden = async (byTimeOnly = false): Promise<void> => {
    for (;;) {
      if (Date.now() - shownAt > CARD_HIDE_MS + REACT_MS) return
      if (!byTimeOnly && trackOf((await m.hierarchy()) as Node) == null) return
      await wait(POLL_MS)
    }
  }

  /**
   * The same viewing where the transport cannot be read: every wait is on
   * the playback events the app stores, each stretch's play is the move of
   * the positions it reports on them, at most the runner's time across it.
   * The video is paused before its seek, so that stretch, too, ends on a
   * reported pause.
   */
  const byReportedPositions = async (): Promise<void> => {
    ctx.degrade(
      'The transport hides before the hierarchy returns here, so the play is measured by the positions the app reports on its own playback events: app-reported, weaker evidence than a playhead read'
    )
    const query = eventsQuery({ since, app: PHONE_APP, videoId })
    /** Waits until the stored playback answers `wanted`; its newest event, and when it was seen. */
    const untilStored = async (
      wanted: (events: ReportedEvent[]) => boolean,
      what: string
    ): Promise<Moment & { events: ReportedEvent[] }> => {
      const after = Date.now()
      const rows = await analyticsRowsWhen(
        ctx.stack.origin,
        token,
        query,
        all => {
          if (!wanted(playbackEvents(all)))
            throw new Error(`The stored playback did not show ${what}`)
        },
        GUARD_MS
      )
      return { after, by: Date.now(), events: playbackEvents(rows) }
    }
    const newest =
      (name: string, also: (one: ReportedEvent) => boolean = () => true) =>
      (events: ReportedEvent[]): boolean => {
        const one = newestEvent(events)
        return one?.event === name && also(one)
      }
    /** Play or a pause held to `at` on the runner's clock: the scenario's own action. */
    const holdUntil = async (at: number): Promise<void> => {
      while (Date.now() < at) await wait(Math.min(1000, at - Date.now()))
    }

    const started = await untilStored(
      events => events.some(one => one.event === 'video_started'),
      'the video starting'
    )
    const startedAt =
      started.events.find(one => one.event === 'video_started')?.pos ?? 0
    await holdUntil(opening.by + FIRST_PLAY_SECONDS * 1000)
    // The centre of the picture toggles playback, hidden controls or not.
    const centre = await gridPoint(1.5, 1.5)
    const pause = await press(centre)
    const paused = newestEvent(
      (await untilStored(newest('video_paused'), 'the pause')).events
    )
    if (paused == null) throw new Error('The stored playback has no pause')
    const first = reportedBounds(
      startedAt,
      paused.pos,
      pause.by - opening.after
    )
    const holdFor = holdMs([first], 3)
    await holdUntil(pause.by + holdFor)
    const resume = await press(centre)
    await untilStored(newest('video_resumed'), 'the resume')
    await holdUntil(resume.by + PLAY_ON_SECONDS * 1000)
    const home = await timed(async () => await m.pressKey({ key: 'HOME' }))
    // Away while the viewer is off the screen, held as the pause was.
    let shownAway = false
    for (;;) {
      if (!(await viewerGone(5000)) && !shownAway) {
        shownAway = true
        ctx.degrade('The viewer still showed to the driver after Home')
      }
      if (Date.now() - home.by >= holdFor) break
      await wait(POLL_MS)
    }
    // Back through the launcher, which keeps the player and its session.
    const back = await timed(
      async () => await m.launchApp({ appId, stopApp: false })
    )
    if (!(await viewer(10_000)))
      throw new Error('The full-screen viewer did not come back')
    await holdUntil(back.by + PLAY_ON_SECONDS * 1000)
    const pauseForSeek = await press(centre)
    await untilStored(
      newest('video_paused', one => one.pos > paused.pos + 1),
      'the pause before the seek'
    )
    // Near the end of the take, by the scrub line three quarters of the way
    // along the picture (the track itself is not to be read here), paused;
    // the first tap shows the controls once they have hidden, the second
    // seeks.
    await untilHidden(true)
    await press(await gridPoint(3, 2.5), { repeat: 2, delay: 400 })
    await untilStored(newest('video_seeked'), 'the seek')
    const playOut = await press(centre)
    const completed = await untilStored(
      events => events.some(one => one.event === 'video_completed'),
      'the take played out'
    )
    // Out through the ✕: one tap if the controls are up, else two once
    // they have hidden.
    const corner = await gridPoint(0, 3)
    await press(corner)
    if (!(await viewerGone(3000))) {
      await untilHidden(true)
      await press(corner, { repeat: 2, delay: 400 })
    }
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
          watched: rows => {
            const at = reportedPositions(playbackEvents(rows))
            expect(
              Math.abs(at.resumed - at.paused),
              'the paused playhead stood still across the hold, as the app reports it'
            ).lessThan(0.5)
            return measuredWindow(
              ctx,
              {
                first: reportedBounds(
                  at.started,
                  at.paused,
                  pause.by - opening.after
                ),
                // From the resume to the pause before the seek, home and
                // back between: less what the playhead may have moved away.
                middle: reportedBounds(
                  at.resumed,
                  at.beforeSeek,
                  home.by -
                    resume.after +
                    (pauseForSeek.by - back.after) +
                    REACT_MS,
                  back.by - home.after
                ),
                last: reportedBounds(
                  at.resumedAfterSeek,
                  at.completed,
                  completed.by - playOut.after
                )
              },
              {
                paused: resume.after - pause.by - REACT_MS,
                away: back.after - home.by - REACT_MS
              },
              { evidence: 'app-reported pos', positions: at }
            )
          }
        })
      }
    })
  }

  // The first read says which evidence this phone allows: an iPhone whose
  // hierarchy never shows the transport is measured by the app's reports.
  const firstRead = await read().catch((error: unknown) => {
    if (error instanceof TransportHidden && ctx.surface === 'ios-app')
      return null
    throw error
  })
  if (firstRead == null) {
    await byReportedPositions()
    return
  }
  const toFirst =
    firstRead.transport.at >= FIRST_PLAY_SECONDS
      ? [firstRead]
      : [
          firstRead,
          ...(await until(
            transport => transport.at >= FIRST_PLAY_SECONDS,
            `reach ${FIRST_PLAY_SECONDS} s`
          ))
        ]
  // The centre of the picture toggles playback, hidden controls or not.
  const centre = await gridPoint(1.5, 1.5)
  const pause = await press(centre)
  const paused = await untilStill('pause')
  const first = stretchBounds([
    // Play began once the viewer was opened, somewhere from the take's start.
    { after: opening.after, by: opening.by, playhead: [0, Infinity] },
    ...toFirst,
    { after: pause.after, by: pause.by, playhead: paused.playhead }
  ])
  // Held while every read finds it still paused.
  const holdFor = holdMs([first], 4)
  for (;;) {
    const now = await read()
    if (now.transport.at !== paused.transport.at)
      throw new Error(
        `The paused video moved from ${paused.transport.at} s to ${now.transport.at} s`
      )
    if (Date.now() - pause.by >= holdFor) break
    await wait(POLL_MS)
  }
  const resume = await press(centre)
  const playedOn = await until(
    transport => transport.at >= paused.transport.at + PLAY_ON_SECONDS,
    `play on ${PLAY_ON_SECONDS} s after the pause`
  )
  const home = await timed(async () => await m.pressKey({ key: 'HOME' }))
  const second = stretchBounds([
    { after: resume.after, by: resume.by, playhead: paused.playhead },
    ...playedOn,
    { after: home.after, by: home.by }
  ])
  // Away while the viewer is off the screen, held as the pause was.
  const awayFor = holdMs([first, second], 4)
  let shownAway = false
  for (;;) {
    if (!(await viewerGone(5000)) && !shownAway) {
      shownAway = true
      ctx.degrade('The viewer still showed to the driver after Home')
    }
    if (Date.now() - home.by >= awayFor) break
    await wait(POLL_MS)
  }
  // Back through the launcher, which keeps the player and its session.
  const back = await timed(
    async () => await m.launchApp({ appId, stopApp: false })
  )
  const returned = await read()
  const playedBack = [
    returned,
    ...(await until(
      transport => transport.at >= returned.transport.at + PLAY_ON_SECONDS,
      `play on ${PLAY_ON_SECONDS} s after the return`
    ))
  ]
  // Near the end of the take, which it then plays out: the scrub line, on
  // the track as last read.
  const beforeSeek = playedBack[playedBack.length - 1]
  const { track } = beforeSeek.transport
  await untilHidden()
  const seek = await press(
    `${Math.round(track.x + track.width * 0.9)},${Math.round(track.y + track.height / 2)}`,
    { repeat: 2, delay: 400 }
  )
  const third = stretchBounds([
    { after: back.after, by: back.by },
    ...playedBack,
    seek
  ])
  // Played out: at the take's end, give or take the clock's rounding, and
  // standing there.
  const toEnd = await until(
    transport => transport.at >= transport.length - 1,
    'reach the end of the take'
  )
  const ended = await untilStill('stop at the end of the take')
  // Only reads that show the seek landed: one still showing the old place,
  // and the jump from it, is no play.
  const landed = landedReads([...toEnd, ended], beforeSeek)
  const fourth = stretchBounds(
    landed.length > 0
      ? [seek, ...landed]
      : [seek, { after: ended.after, by: ended.by }]
  )
  const watched = measuredWindow(
    ctx,
    { first, second, third, fourth },
    {
      paused: resume.after - pause.by - REACT_MS,
      away: back.after - home.by - REACT_MS
    }
  )
  // Out through the ✕: the take's end may leave the controls up, when one
  // tap is enough.
  const corner = await gridPoint(0, 3)
  await press(corner)
  if (!(await viewerGone(3000))) {
    await untilHidden()
    await press(corner, { repeat: 2, delay: 400 })
  }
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
        watched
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
