import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { expect } from 'chai'

import { CARD_HIDE_MS } from '../../../../src/app/player/cardScrub'
import type { FixtureManifest } from '../../../../src/server/dev/fixtures/accounts'
import { signedInName } from '../../../core/accountSession'
import { masonCannot } from '../../../core/masonCannot'
import { masonGap } from '../../../core/masonGap'
import { BlockedError } from '../../../core/result'
import { noteOf } from '../../../core/signedInHere'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  recordScreen,
  stillFrames,
  videoSeconds,
  videoSize
} from '../../../core/video'
import { endLiveStream } from '../../../rigs/media/liveCamera'
import { stackApi, stackControl } from '../../../rigs/media/stackSpace'
import {
  ChromePage,
  framesOver,
  type VideoFrames
} from '../../../rigs/playback/chrome'
import {
  cleanReadings,
  countedRules,
  type CounterReading,
  endsWithinReadings,
  firstShowing,
  judgeCounter,
  landedAtEnd,
  namesAngle,
  readCounter,
  readLabel,
  stoppedAtEnd,
  takeEndAt,
  takeEndRules
} from '../../../rigs/playback/counter'
import {
  centre,
  chipFor,
  chipRowClip,
  chipRowOf,
  chromePageBottom,
  type DeviceDriver,
  dragAlong,
  findExact,
  flatten,
  type Found,
  type HierarchyNode,
  knobFraction,
  playerRect,
  playerZones,
  pngHeight,
  pngWidth,
  sampleScreens,
  scrollToFit,
  type Shot,
  statusBarBottomOf,
  takeLength,
  toPixels
} from '../../../rigs/playback/device'
import { fromGridStart } from '../../../rigs/playback/gridStart'
import {
  barEdgeNote,
  type LandingEvidence,
  stepLiveLanding
} from '../../../rigs/playback/landing'
import {
  CALL_WITHIN_MS,
  endCameras,
  liveBeforeStart,
  type MadeCamera,
  NoAnswer,
  openCameras,
  ownTake,
  waitNoneLive,
  withinTime
} from '../../../rigs/playback/liveIsolation'
import {
  analyzeMotion,
  CAMERA_MOTION_RULES,
  diffSeries,
  judgedShots,
  MOTION_RULES,
  playWindow,
  type Rect,
  samplesOf
} from '../../../rigs/playback/motion'
import {
  anglesShown,
  angleTour,
  BAR_HIDDEN_MARGIN_MS,
  barAttempt,
  barNote,
  type BarTry,
  CARD_RECHECK_MS,
  CARD_SWIPE,
  checkLiveAngles,
  chipRowSwipe,
  chipSearch,
  closeAttempt,
  counterCovered,
  filmStart,
  liveCardNotes,
  type LiveListing,
  missedLanding,
  openingTile,
  readoutOverlay,
  readoutSource,
  revealThenOpen,
  scrollForCard,
  SCRUB_DRAG_MS,
  scrubAttempt,
  scrubNote,
  tileAboveBar,
  waitListedLive
} from '../../../rigs/playback/phoneSteps'
import {
  judgeReadout,
  parseReadout,
  type Readout,
  readoutLines,
  readoutStart
} from '../../../rigs/playback/readout'
import { type RunReport, writeReport } from '../../../rigs/playback/report'
import {
  COUNTED_AFTER_FILM_MS,
  countsAfterFilm,
  filmsStep,
  type PhoneSampling,
  phoneSampling
} from '../../../rigs/playback/sampling'
import {
  ANGLES,
  contentRect,
  counterBox,
  DURATION_SEC,
  labelBox,
  PATTERN_FPS
} from '../../../rigs/playback/testPattern'
import {
  type Content,
  judgeStep,
  scenarioOutcome,
  STEP_RULES,
  type StepVerdict,
  type TileEvidence,
  unmeasuredBlock
} from '../../../rigs/playback/verdict'

/**
 * Playback reliability on a phone, through its real UI: real taps and real
 * drags, nothing driving the player from behind. Safari on an iPhone,
 * Chrome on an Android phone, or the app on either, each a hub phone.
 *
 * Every start — the home card, Watch, each angle, full screen and each scrub
 * landing — must move within 4 s and then play 10 s clean (`verdict.ts`).
 * A failing step is recorded, not thrown, so one hang does not hide the
 * rest: the scenario fails at its end if any step did.
 *
 * The game is the `production-shape` world's: a finished, scored game whose
 * four program angles are moving test pattern made on the stack, each
 * frame's number, the angle's name and the wall clock burned in, so a
 * frozen or repeated frame is beyond doubt. A live scenario watches the
 * world's live game instead: home's "Live now" card, and only the cameras
 * sending to it, the first `count` angles of the pattern sent live.
 */

const PLAY_MS = STEP_RULES.playMs
const SAMPLE_MS = 400
/** How often Chrome's page is asked for the readout while a step plays. */
const READOUT_POLL_MS = 250
/** Screen fractions of the scrub track: three forward moves, three back. */
const SCRUBS = [0.25, 0.7, 0.4, 0.9, 0.1, 0.55]
/** The take's very end and start. */
const END_SCRUBS = [0.997, 0, 0.997, 0]
/** The recorded take's last frame, where the player stops (`isFinished`). */
const LAST_FRAME = Math.round(DURATION_SEC * PATTERN_FPS) - 1
/** A recording's pictures a second, when the phone is filmed for a step. */
const FILM_FPS = 10
/** How long a live angle is sent for: longer than any scenario plays it. */
const LIVE_SECONDS = 3600
/** The pattern, test pattern with the real game's structure (plays, box score). */
const CONTENT: Content = 'tp+'

type Device = DeviceDriver & {
  /** One unbroken held stroke through `points`, as Mason draws it. */
  dragPath: (args: Record<string, unknown>) => Promise<unknown>
  startRecording: (options: { path: string }) => Promise<unknown>
  stopRecording: (options: { path: string }) => Promise<unknown>
  artifact: (file: string) => Promise<Uint8Array>
}

interface Options {
  count: number
  live: boolean
  /**
   * `recording` films the phone with maestro-d for every step instead of
   * taking screenshots: a screenshot makes the phone stop and copy its own
   * screen, which on a Pixel 10 knocked a tile of a four-angle grid behind
   * for good.
   */
  sampling: PhoneSampling
  scrubs: number[]
}

const pause = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/** A remux action the stack does not have yet: blocked, naming it. */
async function remux(
  ctx: HarnessContext,
  body: Record<string, unknown>
): Promise<any> {
  try {
    return await naming(
      `the stack's remux ${String(body.action)}`,
      async () => await stackControl(ctx).remux(body)
    )
  } catch (error) {
    if (String(error).includes('action is one of')) {
      throw new BlockedError(
        `the stack's remux route has no "${String(body.action)}" action: it makes no test-pattern media (a burned-in frame counter, the angle's name and the wall clock, rigs/playback/testPattern.ts patternArgs)`
      )
    }
    throw error
  }
}

/**
 * The finished game's four angles of test pattern, made on the stack at the
 * uploads' length and shape, and put under the game as its program videos.
 */
async function recordedAngles(
  ctx: HarnessContext,
  world: FixtureManifest
): Promise<void> {
  for (const label of ANGLES) {
    await remux(ctx, {
      action: 'test-pattern',
      gameId: world.ids.playedGame,
      title: label,
      label,
      startAt: world.ids.playedStartAt,
      seconds: DURATION_SEC
    })
  }
}

/**
 * `step`, with a fetch that never got an answer named: Node's own error says
 * only "fetch failed", its reason in `cause`.
 */
async function naming<T>(step: string, action: () => Promise<T>): Promise<T> {
  try {
    return await action()
  } catch (error) {
    if (error instanceof TypeError && error.message === 'fetch failed') {
      const cause = (error as { cause?: unknown }).cause
      throw new Error(
        `${step}: fetch failed (${cause instanceof Error ? cause.message : String(cause)})`
      )
    }
    throw error
  }
}

/**
 * `call` bounded by `CALL_WITHIN_MS` (`withinTime`); a call cut by the
 * bound throws naming `step`.
 */
async function bounded<T>(
  step: string,
  call: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  try {
    return await withinTime(CALL_WITHIN_MS, call)
  } catch (error) {
    if (error instanceof NoAnswer) throw new Error(`${step}: ${error.message}`)
    throw error
  }
}

/**
 * A live row's cameras, filled in as they are made, so the scenario's
 * `finally` ends every one made before a throw: the scorer's token, each
 * camera once the server answered 201, each broadcast once it started, and
 * when the first one did (ms since the epoch; 0 until then).
 */
interface LiveSetup {
  token: string
  made: MadeCamera[]
  sending: string[]
  sendingSince: number
}

/**
 * `GET /games/:id/live-streams` and `GET /live`, as one read for
 * `waitNoneLive`, both cut by `signal`.
 */
async function liveState(
  ctx: HarnessContext,
  world: FixtureManifest,
  token: string,
  viewer: { token: string },
  signal: AbortSignal
): Promise<{ cameras: unknown; live: unknown }> {
  return {
    cameras: await liveCameras(ctx, world, token, signal),
    live: await liveList(ctx, world, viewer, signal)
  }
}

/** A camera's /end, cut by `signal`: `endCameras` bounds each one. */
async function endCamera(
  api: string,
  token: string,
  gameId: string,
  id: string,
  signal: AbortSignal
): Promise<number> {
  return await naming(
    `ending camera ${id} at ${api}`,
    async () =>
      await endLiveStream(
        api,
        token,
        gameId,
        { streamId: id },
        async (url, init) => await fetch(url, { ...init, signal })
      )
  )
}

/**
 * The first `count` angles of the pattern sent live to the live game, as
 * cameras of the scorer's, recorded in `setup` as they are made. First,
 * every camera already open on the live game is ended (the scorer films the
 * home team, so it may), and `GET /live` must show the viewer nothing live:
 * the phone can then open only this run's take. Answers the sweep's note
 * for the home card step.
 */
async function liveAngles(
  ctx: HarnessContext,
  world: FixtureManifest,
  count: number,
  setup: LiveSetup,
  viewer: { token: string }
): Promise<string> {
  const { signInTestAccount } =
    await import('../../../../src/test/passwordFixtures')
  const api = stackApi(ctx)
  const gameId = world.ids.liveGame
  setup.token = await naming(
    `signing the scorer in at ${api}`,
    async () => await signInTestAccount(api, world.accounts.scorer)
  )
  const token = setup.token
  // Before anything sends: whatever is already open on the live game ends.
  // Every call here is bounded, so a stack that never answers fails the row
  // in seconds rather than holding the phone for the network's minutes.
  const already = openCameras(
    await bounded(
      `listing the live game's cameras at ${api}`,
      async signal => await liveCameras(ctx, world, token, signal)
    )
  ).map(camera => camera.id)
  if (already.length > 0) {
    const swept = await endCameras(
      already,
      async (id, signal) => await endCamera(api, token, gameId, id, signal)
    )
    const left = await waitNoneLive(
      async signal => await liveState(ctx, world, token, viewer, signal),
      already,
      gameId
    )
    const problems = [...swept.problems, ...left]
    if (problems.length > 0) {
      throw new Error(
        `the live game's cameras from before this run did not end: ${problems.join('; ')}`
      )
    }
  }
  const before = liveBeforeStart(
    await bounded(
      `listing what is live at ${api}`,
      async signal => await liveList(ctx, world, viewer, signal)
    ),
    gameId
  )
  if (before != null) throw new Error(before)
  for (const label of ANGLES.slice(0, count)) {
    const made = await naming(
      `making a camera for ${label} at ${api}`,
      async () =>
        await fetch(`${api}/games/${encodeURIComponent(gameId)}/live-streams`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${token}`,
            'content-type': 'application/json'
          },
          body: JSON.stringify({ label })
        })
    )
    expect(made.status, `a camera for ${label}`).equals(201)
    const { id, videoId, url } = (await made.json()) as {
      id: string
      videoId: string
      url: string
    }
    setup.made.push({ streamId: id, videoId, label })
    const sent = (await remux(ctx, {
      action: 'test-pattern-live',
      url,
      label,
      seconds: LIVE_SECONDS
    })) as { id: string }
    if (setup.sending.length === 0) setup.sendingSince = Date.now()
    setup.sending.push(sent.id)
  }
  return `${already.length} camera${already.length === 1 ? '' : 's'} already on the live game`
}

/**
 * The end of a live row, in its `finally`: every broadcast stopped, every
 * camera it made ended, and a wait until none is live and `GET /live` no
 * longer lists the game. Answers how many ended and a line for each thing
 * that failed or stayed live; nothing is swallowed.
 */
async function endLiveSetup(
  ctx: HarnessContext,
  world: FixtureManifest,
  setup: LiveSetup,
  viewer: { token: string }
): Promise<{ ended: number; problems: string[] }> {
  const problems: string[] = []
  // Each stop bounded like /end: the control client would wait out remux's
  // 21 min on a stack that takes the request and never answers, before the
  // report is written.
  for (const id of setup.sending) {
    try {
      await withinTime(
        CALL_WITHIN_MS,
        async () => await remux(ctx, { action: 'broadcast-stop', id })
      )
    } catch (error) {
      problems.push(
        `broadcast ${id}: ${error instanceof Error ? error.message : String(error)}`
      )
    }
  }
  const ids = setup.made.map(camera => camera.streamId)
  // No camera made, no call: the setup threw before the first one.
  if (ids.length === 0) return { ended: 0, problems }
  const api = stackApi(ctx)
  const gameId = world.ids.liveGame
  const ended = await endCameras(
    ids,
    async (id, signal) => await endCamera(api, setup.token, gameId, id, signal)
  )
  const left = await waitNoneLive(
    async signal => await liveState(ctx, world, setup.token, viewer, signal),
    ids,
    gameId
  )
  return {
    ended: ended.ended,
    problems: [...problems, ...ended.problems, ...left]
  }
}

/** The live game's cameras, as the scorer is shown them; cut by `signal`. */
async function liveCameras(
  ctx: HarnessContext,
  world: FixtureManifest,
  token: string,
  signal?: AbortSignal
): Promise<unknown> {
  const api = stackApi(ctx)
  const listed = await naming(
    `listing the live game's cameras at ${api}`,
    async () =>
      await fetch(
        `${api}/games/${encodeURIComponent(world.ids.liveGame)}/live-streams`,
        { headers: { authorization: `Bearer ${token}` }, signal }
      )
  )
  return listed.ok
    ? await listed.json()
    : { status: listed.status, body: await listed.text() }
}

/**
 * What the server lists as live right now (`GET /live`), as the viewer
 * signed in on the phone is shown it: the list Home's "Live now" card is
 * drawn from.
 */
async function liveList(
  ctx: HarnessContext,
  world: FixtureManifest,
  viewer: { token: string },
  signal?: AbortSignal
): Promise<unknown> {
  const api = stackApi(ctx)
  if (viewer.token === '') {
    const { signInTestAccount } =
      await import('../../../../src/test/passwordFixtures')
    viewer.token = await naming(
      `signing the viewer in at ${api}`,
      async () => await signInTestAccount(api, world.accounts.viewer)
    )
  }
  const listed = await naming(
    `listing what is live at ${api}`,
    async () =>
      await fetch(`${api}/live`, {
        headers: { authorization: `Bearer ${viewer.token}` },
        signal
      })
  )
  return listed.ok
    ? await listed.json()
    : { status: listed.status, body: await listed.text() }
}

async function playbackReliability(
  ctx: HarnessContext,
  options: Options
): Promise<void> {
  const { count, live, sampling } = options
  const browserSurface =
    ctx.surface === 'web-safari-ios' || ctx.surface === 'web-chrome-android'
  const platform =
    ctx.surface === 'web-safari-ios' || ctx.surface === 'ios-app'
      ? 'ios'
      : 'android'
  const appKind = platform === 'ios' ? 'teamstation-ios' : 'teamstation-android'
  const world = await ctx.fixture('production-shape')
  if (!live) await recordedAngles(ctx, world)
  /** A live row's cameras, for the `finally` to end; a recorded row makes none. */
  const setup: LiveSetup = { token: '', made: [], sending: [], sendingSince: 0 }
  /** The viewer's API session, for `GET /live` as the phone is shown it. */
  const viewer = { token: '' }
  const origin = ctx.stack.origin.replace(/\/+$/, '')
  const artifacts = ctx.artifact('reliability')
  mkdirSync(artifacts, { recursive: true })
  const steps: Array<StepVerdict & { evidence?: unknown }> = []
  const startedAt = new Date().toISOString()

  const device: Device = browserSurface
    ? await ctx.mobileBrowser('phone', `${origin}/?debug=1`)
    : ctx.attached('phone')
  let screenWidth = 0
  let screenHeight = 0
  /** Chrome's own page on Android, which the accessibility tree cannot be trusted for. */
  let page: ChromePage | undefined
  /** Where Chrome's page ends on the screen with its toolbar showing. */
  let contentBottom = 0
  /** The bottom of the status bar: the highest Chrome's page can start. */
  let pageTop = 0

  /**
   * The screen's nodes with text, and the raw tree they came from where
   * there is one: Chrome's page on Android has none.
   */
  const look = async (): Promise<{
    nodes: Found[]
    root?: HierarchyNode
  }> => {
    if (page != null) return { nodes: await page.nodes(contentBottom, pageTop) }
    const root = await device.hierarchy()
    // An iPhone's root has the screen's size in points, and Safari's full
    // screen turns it to landscape: kept from every read, not only the
    // first. On Android the screenshot's size stands.
    if (
      platform === 'ios' &&
      (root.bounds?.width ?? 0) > 0 &&
      (root.bounds?.height ?? 0) > 0
    ) {
      screenWidth = root.bounds!.width
      screenHeight = root.bounds!.height
    }
    return { nodes: flatten(root), root }
  }

  const tree = async (): Promise<Found[]> => (await look()).nodes

  const tapNode = async (node: Found): Promise<void> => {
    const at = centre(
      node.rect,
      screenWidth > 0 ? { width: screenWidth, height: screenHeight } : undefined
    )
    await device.tapOn({ point: `${at.x},${at.y}` })
  }

  /** The one node whose text is exactly this, waiting for it to appear. */
  const waitFor = async (
    text: string | RegExp,
    type?: string,
    timeoutMs = 15_000
  ): Promise<Found> => {
    const until = Date.now() + timeoutMs
    for (;;) {
      const nodes = await tree()
      const found = findExact(nodes, text, type)
      if (found.length > 0) return found[0]
      if (Date.now() > until) {
        // What the screen was, for whoever reads the failure.
        const base = join(artifacts, `missing-${Date.now()}`)
        writeFileSync(`${base}.png`, await device.screenshot())
        writeFileSync(
          `${base}.txt`,
          nodes
            .map(
              node =>
                `${node.type} ${JSON.stringify(node.text)} ${JSON.stringify(node.rect)}`
            )
            .join('\n')
        )
        throw new Error(`no ${String(text)} on screen (see ${base}.png)`)
      }
      await pause(500)
    }
  }

  const open = async (path: string): Promise<void> => {
    if (!browserSurface) {
      // The app has no addresses to open; home is where it starts.
      if (path !== '/') throw new Error(`the app cannot open ${path}`)
      await device.stopApp({ appId: ctx.app(appKind) })
      await device.launchApp({ appId: ctx.app(appKind) })
      await pause(5000)
      return
    }
    // The readout is remembered per tab, and a link can land in a new one.
    const url = `${origin}${path}${path.includes('?') ? '&' : '?'}debug=1`
    await device.openLink({ link: url, browser: true })
    await pause(4000)
  }

  /**
   * Does `action`, then watches `regions` (screen points) for the start
   * budget and a play window, and records the step's verdict.
   */
  const watch = async (
    name: string,
    regions: () => Promise<
      Array<{
        tile: string
        rect: Rect
        /**
         * The whole picture, where the pattern draws its counter and name,
         * when `rect` (where motion is measured) is cut short of it.
         */
        picture?: Rect
        counter: boolean
        /**
         * The picture is the one player on the page, its burned-in name
         * clear to read (a grid tile's name sits under the app's own), and it
         * must show this tile's angle.
         */
        named?: boolean
      }>
    >,
    action: () => Promise<void>,
    /**
     * For a scrub: where on the bar's clock it should land, in seconds, and
     * how close; or, for a live take on a browser, where along the track it
     * was let go, so the bar's total is read from the readout's live edge at
     * the release (`liveLanding`).
     */
    landing?:
      | { wantSec: number; toleranceSec: number }
      | { live: { fraction: number; trackWidthPt: number } },
    /** The action is a touch, whose lifting the page will report. */
    expectsPointer = true,
    /**
     * The take's last frame, for a recorded game's scrub: a play that
     * reaches it before the step's last picture (`endsWithinReadings`)
     * plays only to there, and must stop there.
     */
    lastFrame?: number
  ): Promise<StepVerdict> => {
    const slug = `${steps.length + 1}-${name.replace(/[^A-Za-z0-9]+/g, '-')}`
    const dir = join(artifacts, 'shots', slug)
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
    // Filmed: the phone's own recording runs from before the action to the
    // end of the play window. Under `recordingScrubs` only a scrub, which
    // has a landing to date its start by (`filmsStep`).
    const filming = filmsStep(sampling, landing != null)
    // Asked for before the call: the recording runs from about then, and
    // the call can take a second or two to answer (`filmStart`).
    const filmAskedMs = Date.now()
    let filmAnsweredMs = 0
    if (filming) {
      await device.startRecording({ path: slug })
      filmAnsweredMs = Date.now()
    }
    // Empties (and on first use installs) the page's pointer log.
    if (page != null) await page.pointers()
    await action()
    // maestro-d's swipe on Android returns before the finger has lifted on
    // the phone: the release is when the page says so, not when the call
    // came back.
    const pointers: unknown[] = []
    if (page != null && expectsPointer) {
      const until = Date.now() + 3000
      while (Date.now() < until) {
        const seen = (await page.pointers()) as Array<[string, ...number[]]>
        pointers.push(...seen)
        if (
          seen.some(
            ([type]) => type === 'pointerup' || type === 'pointercancel'
          )
        ) {
          break
        }
        await pause(50)
      }
    }
    const releaseAtMs = Date.now()
    // The browser's own frame counts, from the release to the window's end.
    const framesBefore =
      page != null ? ((await page.videos()) as VideoFrames[]) : null
    // What each player held and could reach a moment after the release: a
    // slow start is the wait between this and the play.
    const early = page != null ? await page.videos() : undefined
    const deadline = releaseAtMs + STEP_RULES.startBudgetMs + PLAY_MS
    const snapshots: Readout[] = []
    // Stamped at the middle of the read: an iPhone's tree takes a second or
    // two to come back, and the end of that is not when it was seen.
    const readReadout = async (): Promise<void> => {
      const asked = Date.now()
      const lines = readoutLines(
        page != null ? await page.readout() : (await tree()).map(n => n.text)
      )
      const seenAt = Math.round((asked + Date.now()) / 2)
      if (lines.length > 0)
        snapshots.push({ ...parseReadout(lines, seenAt), askedMs: asked })
    }
    // Where reading the page is cheap (Chrome's page) the readout is read
    // alongside the pictures, four times a second, so a start is seen where
    // it happens and not at the next picture; where it is a browser's system
    // tree, between batches of pictures; the app has none to read, and its
    // tree is not read at all, so the pictures keep their pace.
    const source = readoutSource(ctx.surface, page != null)
    const polling =
      source !== 'page'
        ? null
        : (async () => {
            while (Date.now() < deadline) {
              await readReadout()
              await pause(READOUT_POLL_MS)
            }
          })()
    let shots: Shot[] = []
    let rounds = 0
    if (filming) {
      while (Date.now() < deadline) {
        await pause(200)
        rounds++
      }
    } else {
      while (Date.now() < deadline) {
        shots.push(
          ...(await sampleScreens(
            device,
            dir,
            Math.min(deadline, Date.now() + (page != null ? PLAY_MS : 1600)),
            SAMPLE_MS,
            shots.length + 1
          ))
        )
        rounds++
        if (source === 'tree') await readReadout()
      }
    }
    await polling
    /** The filmed pictures' size over the screen's, when filmed. */
    let filmScale = 0
    let filmNote: string | null = null
    let filmSpreadMs: number | undefined
    /** Screenshots right after a filmed scrub, for its counter. */
    let countedShots: Shot[] = []
    if (filming) {
      const stopAskedMs = Date.now()
      const stopped = (await device.stopRecording({ path: slug })) as {
        data?: unknown
      } | null
      const stopAnsweredMs = Date.now()
      // In their own folder: the motion series runs over the film's.
      if (countsAfterFilm(sampling, landing != null)) {
        countedShots = await sampleScreens(
          device,
          join(dir, 'counted'),
          Date.now() + COUNTED_AFTER_FILM_MS,
          SAMPLE_MS
        )
      }
      const video = join(dir, 'step.mp4')
      writeFileSync(
        video,
        await device.artifact(
          typeof stopped?.data === 'string' && stopped.data !== ''
            ? stopped.data
            : `recordings/${slug}.mp4`
        )
      )
      // Every picture, as the motion series runs over every file in the
      // folder; each is timed, and the start is measured from the release.
      const film = filmStart({
        askedMs: filmAskedMs,
        answeredMs: filmAnsweredMs,
        stopAskedMs,
        stopAnsweredMs,
        videoSec: videoSeconds(video)
      })
      filmNote = film.note
      filmSpreadMs = film.spreadMs
      shots = stillFrames(video, dir, FILM_FPS).map(still => ({
        file: still.file,
        atMs: film.fromMs + Math.round(still.atSec * 1000)
      }))
      filmScale = videoSize(video).width / screenWidth
    }
    const frames =
      page != null && framesBefore != null
        ? framesOver(framesBefore, (await page.videos()) as VideoFrames[])
        : undefined
    if (shots.length === 0) throw new Error(`${name}: no pictures`)
    const scale = filming
      ? filmScale
      : pngWidth(readFileSync(shots[0].file)) / screenWidth
    const countedScale =
      countedShots.length === 0
        ? 0
        : pngWidth(readFileSync(countedShots[0].file)) / screenWidth
    const tiles: TileEvidence[] = []
    const watched = await regions()
    if (watched.length === 0) {
      // Nothing to judge is a failure, never a pass.
      const verdict: StepVerdict = {
        step: name,
        pass: false,
        startMs: null,
        reasons: ['no picture on screen to watch'],
        notes: []
      }
      writeFileSync(join(dir, 'nothing.png'), await device.screenshot())
      steps.push(verdict)
      return verdict
    }
    // A filmed step's pictures judge motion, as the bench camera's did; the
    // browser's own frame counts and the readout judge the playing. Its
    // frames are the screen's own pixels, so a single player's name is read
    // on them, only to start the play where the new angle shows.
    const namedOnFilm = new Set<string>()
    if (filming) {
      for (const region of watched) {
        if (region.named === true) namedOnFilm.add(region.tile)
        region.counter = false
        region.named = false
      }
    }
    /** Where each tile's scrub reaches the take's end, for the takeEnds evidence. */
    const takeEnds: Array<{
      tile: string
      problem: string | null
      atMs: number
    }> = []
    for (const region of watched) {
      const rect = toPixels(region.rect, scale)
      const picture = toPixels(region.picture ?? region.rect, scale)
      const diffs = await diffSeries({ pattern: join(dir, '%06d.png') }, rect)
      const samples = samplesOf(
        shots.map(shot => shot.atMs),
        diffs
      )
      const rules = filming ? CAMERA_MOTION_RULES : MOTION_RULES
      // A filmed angle switch: the start is no earlier than the first frame
      // showing the new angle's name (`firstShowing`), read frame by frame
      // from the release until one does.
      let filmedAngle: TileEvidence['angle']
      let notBeforeMs: number | undefined
      if (namedOnFilm.has(region.tile)) {
        const judged = judgedShots(shots, releaseAtMs)
        const names = new Map<string, string | null>()
        const nameOf = async (shot: {
          file: string
        }): Promise<string | null> => {
          if (!names.has(shot.file)) {
            const text = await readLabel(
              shot.file,
              labelBox(contentRect(picture)),
              `${shot.file}.${region.tile.replace(/[^A-Za-z0-9]+/g, '-')}.label.png`
            )
            names.set(shot.file, namesAngle(text, [...ANGLES]))
          }
          return names.get(shot.file) ?? null
        }
        const seen: Array<{ atMs: number; angle: string | null }> = []
        for (const shot of judged) {
          seen.push({ atMs: shot.atMs, angle: await nameOf(shot) })
          if (firstShowing(seen, region.tile) != null) break
        }
        notBeforeMs = firstShowing(seen, region.tile) ?? undefined
        // The step's last three pictures, as the screenshots' check takes:
        // a switch that showed the new angle and went back to the old one
        // ends on the old one's name.
        const last: Array<string | null> = []
        for (const shot of judged.slice(-3)) last.push(await nameOf(shot))
        filmedAngle = { want: region.tile, seen: last }
      }
      let motion = analyzeMotion(samples, releaseAtMs, rules, [], PATTERN_FPS, {
        notBeforeMs
      })
      let counter: TileEvidence['counter']
      const readings: CounterReading[] = []
      let cleaned: CounterReading[] | undefined
      if (region.counter) {
        const box = counterBox(contentRect(picture))
        // Each tile's crop kept beside the picture, named for the tile.
        const crop = region.tile.replace(/[^A-Za-z0-9]+/g, '-')
        // Every picture the start and freeze checks judge, from the
        // release to the step's end (`judgedShots`).
        for (const shot of judgedShots(shots, releaseAtMs)) {
          readings.push({
            atMs: shot.atMs,
            askedMs: shot.askedMs,
            returnedMs: shot.returnedMs,
            capturedMs: shot.capturedMs,
            frame: await readCounter(
              shot.file,
              box,
              `${shot.file}.${crop}.counter.png`
            )
          })
        }
        // Misreads thrown out once, over the whole step: the start, the
        // freeze check and the counter's judge all go by the same readings.
        const clean = cleanReadings(readings)
        cleaned = clean
        // Where the counter says the play began, and pictures too alike for
        // the luma over which it moved on at real speed: no freeze there.
        motion = analyzeMotion(samples, releaseAtMs, rules, clean)
        // A scrub that landed on the take's end itself has nothing to play:
        // the app shows the last frame and says every angle has ended. Its
        // pictures never move; showing the end is its start, and it must
        // stay there.
        const endLanding =
          motion.startMs == null && lastFrame != null
            ? landedAtEnd(clean, releaseAtMs, lastFrame)
            : null
        if (endLanding != null && lastFrame != null) {
          motion = { ...motion, startMs: endLanding - releaseAtMs }
          takeEnds.push({
            tile: region.tile,
            problem: stoppedAtEnd(clean, endLanding, lastFrame),
            atMs: endLanding
          })
        } else if (motion.startMs != null) {
          const from = releaseAtMs + motion.startMs
          // A landing that reaches the take's end before the step's last
          // picture plays to there and stops, as the app should
          // (`isFinished`).
          const endAt =
            lastFrame == null ? null : takeEndAt(clean, from, lastFrame)
          const stops = endsWithinReadings(clean, endAt)
          if (stops && lastFrame != null) {
            motion = analyzeMotion(
              samples,
              releaseAtMs,
              rules,
              clean,
              PATTERN_FPS,
              { stopsAtMs: endAt }
            )
            takeEnds.push({
              tile: region.tile,
              problem: stoppedAtEnd(clean, endAt, lastFrame),
              atMs: endAt
            })
          }
          // The rate over the play window alone, never its tail; every
          // reading after the start for its freezes and steps back, but
          // none after the take's end, where it should stand still.
          counter = judgeCounter(
            stops
              ? playWindow(clean, from, endAt - from)
              : clean.filter(one => one.atMs >= from),
            stops ? takeEndRules(readings, from, endAt) : undefined,
            PATTERN_FPS,
            { cleaned: true, rateUntilMs: from + PLAY_MS }
          )
        }
      }
      // A filmed scrub's counter, off the screenshots after its film: where
      // it landed, by the last reading less the time since the start, and
      // that it plays on forward at real speed.
      if (countedShots.length > 0) {
        const box = counterBox(
          contentRect(toPixels(region.picture ?? region.rect, countedScale))
        )
        const crop = region.tile.replace(/[^A-Za-z0-9]+/g, '-')
        for (const shot of countedShots) {
          readings.push({
            atMs: shot.atMs,
            askedMs: shot.askedMs,
            returnedMs: shot.returnedMs,
            capturedMs: shot.capturedMs,
            frame: await readCounter(
              shot.file,
              box,
              `${shot.file}.${crop}.counter.png`
            )
          })
        }
        const clean = cleanReadings(readings)
        cleaned = clean
        counter = judgeCounter(
          clean,
          countedRules(countedShots.length),
          PATTERN_FPS,
          { cleaned: true }
        )
      }
      // Which angle the last pictures of the window show, by the name the
      // pattern draws on it: the tile's own name is the one it should.
      let angle: TileEvidence['angle']
      if (region.named === true && motion.startMs != null) {
        const seen: Array<string | null> = []
        for (const shot of shots.slice(-3)) {
          const text = await readLabel(
            shot.file,
            labelBox(contentRect(picture)),
            `${shot.file}.${region.tile.replace(/[^A-Za-z0-9]+/g, '-')}.label.png`
          )
          seen.push(namesAngle(text, [...ANGLES]))
        }
        angle = { want: region.tile, seen }
      }
      angle ??= filmedAngle
      tiles.push({
        tile: region.tile,
        motion,
        counter,
        ...(readings.length > 0 ? { readings } : {}),
        ...(cleaned == null ? {} : { cleaned }),
        ...(angle == null ? {} : { angle })
      })
    }
    // When the player itself first said it was playing, not held, dated as
    // early as the last read that said it was not allows (`readoutStart`):
    // on an iPhone the tree takes three seconds a read, and its lines can be
    // a second older still. The span goes into the notes when it is wide.
    const {
      startMs: readoutStartMs,
      heldUntilMs,
      playingByMs
    } = readoutStart(snapshots, releaseAtMs, STEP_RULES.startBudgetMs + 2000)
    // A filmed grid is judged from the grid's start: the app's own UI moving
    // over a tile that holds its landing frame dates a false start, and the
    // hold until every tile plays together is not a stall.
    const redateNotes: string[] = []
    if (filming) {
      const judged = fromGridStart(
        tiles,
        releaseAtMs,
        CAMERA_MOTION_RULES.freezeMs
      )
      tiles.splice(0, tiles.length, ...judged.tiles)
      for (const redate of judged.redates) {
        redateNotes.push(
          `${redate.tile}: start re-dated from ${redate.fromMs} ms to ${redate.toMs} ms (it stood still right after its first change, before the grid played)`
        )
      }
    }
    const startMs = Math.max(
      ...tiles.map(tile => tile.motion.startMs ?? 0),
      readoutStartMs ?? 0
    )
    // Where it landed: the bar's clock at the end of the play window, less
    // the time it has played since it started. A read near the start can
    // still be the readout from before the seek, while the last one cannot.
    const last = snapshots.findLast(snapshot => snapshot.clock != null)
    // Without a readout (the app has none), the pattern's own frame number
    // says where the pictures are: its frames count the game's seconds.
    // Played to the take's end and stopped, the last reading says nothing of
    // the landing: the first after the start does. Misreads thrown out
    // first, as the counter's judge has them: one wrong digit is no landing.
    const counted = tiles
      .map(tile => {
        const readings = tile.cleaned ?? tile.readings
        return takeEnds.length > 0
          ? readings?.find(
              reading =>
                reading.frame != null && reading.atMs >= releaseAtMs + startMs
            )
          : readings?.findLast(reading => reading.frame != null)
      })
      .filter(
        (reading): reading is { atMs: number; frame: number } =>
          reading?.frame != null
      )
      .map(
        reading =>
          reading.frame / PATTERN_FPS -
          (reading.atMs - (releaseAtMs + startMs)) / 1000
      )
    const gotSec =
      last?.clock != null
        ? last.clock.clockSec - (last.atMs - (releaseAtMs + startMs)) / 1000
        : counted.length > 0
          ? counted.sort((a, b) => a - b)[Math.floor(counted.length / 2)]
          : null
    // A live take on a browser: the bar's total at the release, read from
    // the readout's live edge, and the tolerance the live bar can resolve.
    let judged: { wantSec: number; toleranceSec: number } | undefined
    let onBar: LandingEvidence | undefined
    let unread: string | undefined
    if (landing != null && 'live' in landing) {
      const resolved = stepLiveLanding(
        {
          ...landing.live,
          snapshots,
          releaseAtMs,
          heldUntilMs,
          playingByMs,
          playFromMs: releaseAtMs + startMs
        },
        { filming, gotSec }
      )
      // Null when filmed with no readout: noted below as not measured.
      if (resolved != null && 'reason' in resolved) unread = resolved.reason
      else if (resolved != null) {
        judged = resolved
        onBar = { ...resolved, gotSec }
      }
    } else judged = landing
    // The play window, ended at the first take's end where a scrub landed
    // near it.
    const windowed = snapshots.filter(
      s =>
        s.atMs >= releaseAtMs + startMs &&
        s.atMs <=
          Math.min(
            releaseAtMs + startMs + PLAY_MS,
            ...takeEnds.map(end => end.atMs)
          )
    )
    const verdict = judgeStep({
      step: name,
      content: CONTENT,
      tiles,
      readout:
        windowed.length >= 2
          ? judgeReadout(windowed, undefined, landing != null)
          : undefined,
      readoutStartMs,
      frames,
      ...(takeEnds.length === 0
        ? {}
        : {
            takeEnds: takeEnds.map(({ tile, problem }) => ({ tile, problem }))
          }),
      // Filmed with no readout (the app), the counter is not read from the
      // film. Under `recordingScrubs` the screenshots after it say where the
      // scrub landed, and a landing they cannot read fails; where every step
      // is filmed nothing can say, and it is not judged, and said so.
      landing:
        judged == null ||
        (filming && gotSec == null && countedShots.length === 0)
          ? undefined
          : {
              wantSec: judged.wantSec,
              toleranceSec: judged.toleranceSec,
              gotSec
            },
      ...(filmSpreadMs == null ? {} : { filmSpreadMs })
    })
    if (filmNote != null) verdict.notes.push(filmNote)
    verdict.notes.push(...redateNotes)
    if (unread != null) {
      // Never the old tolerance in its place: the step fails, saying why.
      verdict.reasons.push(unread)
      verdict.pass = false
    }
    if (onBar != null) {
      const { terms } = onBar
      verdict.notes.push(
        `landing: want ${onBar.wantSec.toFixed(1)} s within ${onBar.toleranceSec.toFixed(1)} s (track ${terms.trackSec.toFixed(2)} + edge ${terms.edgeSec.toFixed(2)} + read ${terms.readSec.toFixed(2)} + window ${terms.windowSec.toFixed(2)} s; edge read ${(onBar.edgeAgeMs / 1000).toFixed(1)} s from the release)`
      )
    } else if (landing != null && live && source === 'none') {
      verdict.notes.push(
        'landing judged loosely: the app has no readout to read the live bar from'
      )
    }
    if (
      landing != null &&
      filming &&
      gotSec == null &&
      countedShots.length === 0
    ) {
      verdict.notes.push(
        'where the scrub landed was not measured (filmed, no readout)'
      )
    }
    if (playingByMs != null && playingByMs - heldUntilMs > 1000) {
      verdict.notes.push(
        `the player said it was playing between ${Math.round(heldUntilMs)} and ${Math.round(playingByMs)} ms`
      )
    }
    steps.push({
      ...verdict,
      evidence: {
        tiles,
        readout: snapshots,
        ...(onBar == null ? {} : { landing: onBar }),
        rounds,
        shots: shots.length,
        videos: !verdict.pass && page != null ? await page.videos() : undefined,
        early: !verdict.pass ? early : undefined,
        pointers:
          page != null
            ? [...pointers, ...((await page.pointers()) as unknown[])]
            : undefined
      }
    })
    return verdict
  }

  /** The full-screen tiles, by their accessible names. */
  const tileRegions = async (): Promise<
    Array<{ tile: string; rect: Rect; counter: boolean }>
  > =>
    findExact(await tree(), / angle$/).map(node => ({
      tile: node.text.replace(/ angle$/, ''),
      rect: node.rect,
      counter: true
    }))

  /**
   * The press grid lies on the block of videos: from the top of the topmost
   * angle to the bottom of the bottommost. `row` is its row, 0 to 3, and the
   * point is that row's middle, across the screen's middle.
   */
  const gridRow = async (row: number): Promise<string> => {
    const rects = (await tileRegions()).map(region => region.rect)
    const top = Math.min(...rects.map(rect => rect.y))
    const bottom = Math.max(...rects.map(rect => rect.y + rect.h))
    const y = top + ((row + 0.5) * (bottom - top)) / 4
    return `${Math.round(screenWidth / 2)},${Math.round(y)}`
  }

  /**
   * A point of the press grid over the block of videos, 4 columns by 4 rows:
   * `column` and `row` from 0, the point the square's middle.
   */
  const gridPoint = async (
    column: number,
    row: number
  ): Promise<{ x: number; y: number }> => {
    const rects = (await tileRegions()).map(region => region.rect)
    const left = Math.min(...rects.map(rect => rect.x))
    const right = Math.max(...rects.map(rect => rect.x + rect.w))
    const top = Math.min(...rects.map(rect => rect.y))
    const bottom = Math.max(...rects.map(rect => rect.y + rect.h))
    return {
      x: Math.round(left + ((column + 0.5) * (right - left)) / 4),
      y: Math.round(top + ((row + 0.5) * (bottom - top)) / 4)
    }
  }

  /** The press grid's row through a tile's middle, above the scrub row. */
  const rowThrough = async (rect: Rect): Promise<number> => {
    const rects = (await tileRegions()).map(region => region.rect)
    const top = Math.min(...rects.map(one => one.y))
    const bottom = Math.max(...rects.map(one => one.y + one.h))
    const middle = rect.y + rect.h / 2
    return Math.min(
      2,
      Math.max(0, Math.floor(((middle - top) / (bottom - top)) * 4))
    )
  }

  /**
   * The bottom row of the grid is the scrub line's: a tap there calls the
   * controls up together; only a later visible gesture can seek.
   */
  const callBar = async (): Promise<void> => {
    await device.tapOn({ point: await gridRow(3) })
  }

  /**
   * A top-centre square calls the controls above the line up, the ✕ among
   * them, and does nothing else. Resolves to when the tap was asked for.
   */
  const callControls = async (): Promise<number> => {
    const point = await gridRow(0)
    const askedAt = Date.now()
    await device.tapOn({ point })
    return askedAt
  }

  /**
   * The bar, with the tree it was found in: the bar hides again before an
   * iPhone's tree can be read a second time, so what sits beside it (the
   * take's length, the knob's time) is read from this same tree.
   */
  const showBar = async (): Promise<{ bar: Found; nodes: Found[] }> => {
    // The bar hides CARD_HIDE_MS after the tap that calls it up, and a tap
    // can be lost (iPhone Safari's "Swipe up for full screen" hint takes
    // the first touch after full screen): every read gets its own tap
    // right before it, and each read is timed against the bar's time up.
    // A tap on the scrub row while the bar is up seeks, so after a miss the
    // next tap waits until the bar has surely hidden (`barAttempt`).
    const tries: BarTry[] = []
    for (;;) {
      const tapAt = Date.now()
      await callBar()
      const readFrom = Date.now()
      const nodes = await tree()
      // The browser names the slider; Android's app tree gives a SeekBar its
      // value as text instead, so there it is found by what it is.
      const bar =
        findExact(nodes, 'Position in the game')[0] ??
        nodes.find(node => node.type === 'SeekBar' && node.rect.w > 0)
      const now = Date.now()
      tries.push({
        readMs: now - readFrom,
        sinceTapMs: now - tapAt,
        found: bar != null
      })
      const next = barAttempt(tries, CARD_HIDE_MS, platform, barTries)
      if (next.action === 'found') {
        if (bar == null) throw new Error('a found scrub bar with no node')
        barTries.push(...tries)
        barNotes.push(barNote(tries, CARD_HIDE_MS))
        return { bar, nodes }
      }
      if (next.action === 'tap') {
        await pause(next.waitMs)
        continue
      }
      const shot = join(artifacts, `missing-bar-${Date.now()}.png`)
      writeFileSync(shot, await device.screenshot())
      if (next.action === 'blocked') {
        throw new BlockedError(`${next.reason} (see ${shot})`)
      }
      throw new Error(`${next.reason} (see ${shot})`)
    }
  }
  /** How each call for the scrub bar went, noted on the first scrub. */
  const barNotes: string[] = []
  /** Every tap-then-read of this run's earlier calls for the bar. */
  const barTries: BarTry[] = []
  /** Scrubs whose every drag may have come after the controls had hidden. */
  const lateScrubs: string[] = []

  /** Android's own "Viewing full screen" card, which sits over the grid until dismissed. */
  const dismissSystemCards = async (): Promise<void> => {
    const card = findExact(await tree(), 'Got it')
    if (card.length > 0) await tapNode(card[0])
  }

  /** What the inline player's picture was last measured from, for the run's notes. */
  let playerFrom = ''

  /**
   * The inline player's picture, waiting for it to show: never the "Watch
   * full screen" node itself, which is only the player's corner button. With
   * it, the screen's nodes it was found among.
   */
  const playerOnScreen = async (
    timeoutMs = 15_000
  ): Promise<{ rect: Rect; nodes: Found[] }> => {
    const until = Date.now() + timeoutMs
    for (;;) {
      const { nodes, root } = await look()
      const rect = playerRect(root, findExact(nodes, 'Watch full screen')[0])
      if (rect != null) {
        playerFrom =
          root != null && playerZones(root) != null
            ? 'its gameVideoZones layer'
            : 'four times its Watch full screen button'
        return { rect, nodes }
      }
      if (Date.now() > until) {
        const base = join(artifacts, `missing-${Date.now()}`)
        writeFileSync(`${base}.png`, await device.screenshot())
        throw new Error(`no player on screen (see ${base}.png)`)
      }
      await pause(500)
    }
  }

  /**
   * Why the inline player's counter was not judged on the last step that
   * looked at it, for that step's notes; null when it was.
   */
  let counterSkipped: string | null = null

  /**
   * The inline player as a step's region. Its counter is judged unless the
   * `?debug=1` readout overlay, drawn along the bottom of the inline player,
   * is on screen over the counter's box (Safari on an iPhone, where its lines
   * wrap): the overlay's own lines in the tree say where it is. There the
   * overlay's own first line, the element's position (`parseReadout`), is
   * judged for rate and freezes instead.
   */
  const inlineRegion = (
    found: { rect: Rect; nodes: Found[] },
    tile: string,
    named: boolean
  ): { tile: string; rect: Rect; counter: boolean; named: boolean } => {
    const overlay = readoutOverlay(found.nodes, found.rect)
    const covered = counterCovered(counterBox(contentRect(found.rect)), overlay)
    counterSkipped = covered
      ? `${tile}: the counter was not judged, the debug readout covers it (${JSON.stringify(overlay)}); the readout's own position was judged instead`
      : null
    return { tile, rect: found.rect, counter: !covered, named }
  }

  /** A step on the inline player, with why its counter was not judged noted. */
  const noteSkipped = (verdict: StepVerdict): void => {
    if (counterSkipped != null) verdict.notes.push(counterSkipped)
    counterSkipped = null
  }

  /** Every chip the angle row can hold: any of them marks the row. */
  const rowLabels: readonly string[] = [...ANGLES, 'All angles']

  /** The game page's player and its angle chips, scrolled to where both show. */
  const revealPlayer = async (): Promise<Found> => {
    for (let tries = 0; tries < 5; tries++) {
      const { nodes, root } = await look()
      const player = findExact(nodes, 'Watch full screen')[0]
      const picture = playerRect(root, player)
      const row = chipRowOf(nodes, rowLabels)
      if (player != null && picture != null && row != null) {
        const swipe = scrollToFit(
          picture.y,
          row.rowY + row.rowH / 2,
          screenHeight,
          picture.y + picture.h
        )
        if (swipe == null) return player
        await device.swipe(swipe)
        await pause(1200)
      } else {
        // Scrolled past it — the browser keeps a page's scroll across a
        // reload — the player sticks to the top and drops out of Android's
        // tree; scroll back towards the top and look again.
        await device.swipe({ start: '50%,30%', end: '50%,75%', duration: 600 })
        await pause(1000)
      }
    }
    return await waitFor('Watch full screen')
  }

  const chip = async (label: string): Promise<Found> => {
    await revealPlayer()
    const nodes = await tree()
    const row = chipRowOf(nodes, rowLabels)
    const found = row == null ? null : chipFor(nodes, label, row)
    if (found != null) return found
    // Off the screen: the glass tab strip opens scrolled to the selected
    // chip, so the chip looked for lies the way the row is cut by the
    // screen's edge. The row is swiped sideways at its own height as
    // chipSearch orders it, read after every swipe, until the chip shows.
    // A swipe can carry the anchoring chip off the screen, and Android's
    // tree with it, so the row is the one read before the first swipe.
    if (row != null) {
      const clip = chipRowClip(nodes, row, rowLabels, screenWidth)
      for (const back of chipSearch(clip)) {
        await device.swipe(chipRowSwipe(row, screenHeight, back))
        await pause(800)
        const after = chipFor(await tree(), label, row)
        if (after != null) return after
      }
    }
    throw new Error(`no ${label} chip in the angle row`)
  }

  /** Whether the body ran to its end: a teardown failure then fails the run. */
  let bodyFinished = false
  try {
    /** The home card step's notes: the sweep, the sign-in, what the run saw of a live card. */
    const cardNotes: string[] = []
    let listing: LiveListing | null = null
    if (live) {
      cardNotes.push(await liveAngles(ctx, world, count, setup, viewer))
      // Before Home opens: when the server first lists the game as live to
      // the viewer, so a missing "Live now" card can be put down to the app
      // or the stack (`liveCardNotes`). Not listed is noted, not thrown.
      listing = await waitListedLive(
        async signal => await liveList(ctx, world, viewer, signal),
        world.ids.liveGame
      )
    }
    if (!browserSurface) await open('/')
    if (platform === 'android') {
      // An Android root has no bounds: the screen is the screenshot's size,
      // in the same pixels the taps are given in.
      const shot = await device.screenshot()
      screenWidth = pngWidth(shot)
      screenHeight = pngHeight(shot)
    }
    if (ctx.surface === 'web-chrome-android') {
      // Read the page from here on. Where Chrome's page ends, and where the
      // status bar does, come from the system tree, once.
      const root = await device.hierarchy()
      const bottom = chromePageBottom(root)
      if (bottom == null) throw new Error('no Chrome page on screen')
      contentBottom = bottom
      pageTop = statusBarBottomOf(root)
      page = new ChromePage(device as never)
    }
    if (ctx.surface === 'web-safari-ios') {
      // Safari keeps an earlier run's session, whose world's game can be
      // live too: this world's viewer is signed in every time, and who
      // Safari held before is noted (by name and nonce: every world's
      // viewer has the same name, and addresses stay out of the notes).
      const held = await signedInName(device, 10_000)
      // `ctx.signIn` keeps a session only when this process signed this
      // viewer in on Safari (`noteOf`) and the account button still names
      // the viewer (`signedOutUnlessAs`); every other session is signed out.
      const viewerAccount = world.accounts.viewer
      const kept =
        held !== undefined &&
        noteOf(device) === viewerAccount.email &&
        held === viewerAccount.displayName
      await ctx.signIn('viewer', device)
      const now = await signedInName(device, 10_000)
      if (now === undefined)
        throw new Error('Safari is not signed in after ctx.signIn')
      const named = (name: string): string =>
        name === '' ? 'an unnamed account' : name
      cardNotes.push(
        `Safari held ${held === undefined ? 'no session; nothing to sign out' : `a session (${named(held)}); ${kept ? 'kept' : 'signed out'}`}; signed in as this world's viewer ${named(now)} (world ${world.nonce})`
      )
    } else if (findExact(await tree(), /^E-MAIL ADDRESS$/i).length > 0) {
      await ctx.signIn('viewer', device)
    }

    const first = steps.length
    const cardLabel = live ? /^live now$/i : /^RECENT GAME$/i
    const cardButton = live ? /(^|\s)Watch live$/ : /(^|\s)Watch$/
    // The home card, then Watch, from home every time.
    await open('/')
    if (listing != null) {
      // At load, and once more after a fixed wait with no swipe: whether the
      // card was late, missing, or only below the screen (`liveCardNotes`).
      const atLoad = findExact(await tree(), cardLabel).length > 0
      let later: boolean | null = null
      if (!atLoad) {
        await pause(CARD_RECHECK_MS)
        later = findExact(await tree(), cardLabel).length > 0
      }
      cardNotes.push(...liveCardNotes(listing, { atLoad, later }))
    }
    try {
      // The cards sit below the teams, and a browser's tree leaves out what
      // is below the screen: Home scrolled on until the card shows, up to
      // three times.
      for (let swipes = 0; ; swipes++) {
        const until = Date.now() + (swipes === 0 ? 15_000 : 2000)
        let seen = false
        for (;;) {
          seen = findExact(await tree(), cardLabel).length > 0
          if (seen || Date.now() > until) break
          await pause(500)
        }
        const next = scrollForCard(seen, swipes)
        if (next === 'found') {
          if (listing != null && swipes > 0) {
            cardNotes.push(
              `the card was found below the screen after ${swipes} swipes`
            )
          }
          break
        }
        // Records what the screen was, and fails naming the card.
        if (next === 'missing') await waitFor(cardLabel, undefined, 0)
        await device.swipe(CARD_SWIPE)
        await pause(1000)
      }
      // The browser can bring a page back where it was last scrolled to: the
      // card and its Watch button, on screen first.
      for (let tries = 0; tries < 4; tries++) {
        const label = await waitFor(cardLabel)
        const button = await waitFor(cardButton)
        const swipe = scrollToFit(
          label.rect.y,
          button.rect.y + button.rect.h,
          screenHeight
        )
        if (swipe == null) break
        await device.swipe(swipe)
        await pause(1000)
      }
    } catch (error) {
      // Blocked (Mason refused a swipe, say): no step failed.
      if (error instanceof BlockedError) throw error
      // The card never showed: the step fails, with what the server listed.
      steps.push({
        step: `${count}: home card`,
        pass: false,
        startMs: null,
        reasons: [error instanceof Error ? error.message : String(error)],
        notes: cardNotes
      })
      throw error
    }
    const card = await waitFor(cardLabel)
    const watchButton = await waitFor(cardButton)
    const cardStep = await watch(
      `${count}: home card`,
      async () => [
        {
          tile: 'card',
          rect: {
            x: 0,
            y: card.rect.y + card.rect.h,
            w: screenWidth,
            h: watchButton.rect.y - card.rect.y - card.rect.h
          },
          counter: false
        }
      ],
      async () => undefined,
      undefined,
      false
    )
    cardStep.notes.push(...cardNotes)
    /** The angles this run plays: every one recorded, or the first `count` sent live. */
    const sent: string[] = live ? ANGLES.slice(0, count) : [...ANGLES]
    /** The angle the game page opened on, read from its chips; null when unread. */
    let opening: string | null = null
    const watchStep = await watch(
      `${count}: Watch`,
      async () => {
        if (live) {
          // Before the picture is judged: a chip for an angle this run did
          // not send is named, with the live game's cameras.
          const extra = await checkLiveAngles(
            anglesShown(await tree(), ANGLES),
            ANGLES.slice(0, count),
            async () => await liveCameras(ctx, world, setup.token)
          )
          if (extra != null) throw new Error(extra)
        }
        // The game opens on its first video, whose chip comes first: the
        // recorded angles all start together, so which that is is the
        // server's order, read off the screen rather than assumed.
        const found = await playerOnScreen()
        const first = openingTile(found.nodes, sent)
        opening = first.named ? first.tile : null
        return [inlineRegion(found, first.tile, first.named)]
      },
      async () => {
        await tapNode(watchButton)
      }
    )
    noteSkipped(watchStep)
    // Which way the player was found: the app's tree and Safari's can differ.
    watchStep.notes.push(`the player was measured from ${playerFrom}`)
    if (sent.length > 1 && opening == null) {
      watchStep.notes.push(
        "no angle's chip was on screen: which angle opened was not judged"
      )
    }
    // Each other angle on the game page, then back to the one it opened on.
    // A live game has a chip for each camera sending, and none for one alone.
    for (const label of angleTour(sent, opening)) {
      const target = await chip(label)
      const step = await watch(
        `${count}: angle ${label}`,
        async () => [inlineRegion(await playerOnScreen(), label, true)],
        async () => {
          await tapNode(target)
        }
      )
      noteSkipped(step)
    }
    // Full screen: the picture itself for one angle; every angle for more.
    let grid = true
    if (count === 1) {
      const player = await revealPlayer()
      await watch(`${count}: full screen`, tileRegions, async () => {
        // A tap that lands while the inline player is still answering a
        // scroll is taken as the player's own; the grid opens on a second.
        const gridOpen = async (): Promise<boolean> =>
          findExact(await tree(), / angle$/).length > 0
        for (let tries = 0; tries < 3; tries++) {
          // Opened after the last try's wait: tapping again would land on
          // the open grid's own controls.
          if (tries > 0 && (await gridOpen())) break
          // The first tap only shows the hidden controls, which hide again
          // two seconds later; reading an iPhone's tree takes longer than
          // that, so there the second tap follows at once, with nothing
          // read between. Android's reads fast enough to ask first whether
          // the first tap already opened the grid.
          await revealThenOpen(
            async () => {
              await tapNode(player)
            },
            pause,
            platform === 'android' ? gridOpen : undefined
          )
          await pause(1000)
          await dismissSystemCards()
          const opened = await waitFor(/ angle$/, undefined, 3000).then(
            () => true,
            () => false
          )
          if (opened) break
        }
        // The grid's tiles, before anything is measured.
        await waitFor(/ angle$/, undefined, 2000)
      })
    } else {
      await tapNode(await chip('All angles'))
      await pause(1500)
      const refused = findExact(
        await tree(),
        /Multi-camera viewing is unavailable in this browser/
      )
      if (refused.length > 0) {
        steps.push({
          step: `${count}: ${count} angles`,
          pass: true,
          startMs: null,
          reasons: [],
          notes: ['this browser offers no multi-camera view (expected)']
        })
        await tapNode(await waitFor('OK'))
        grid = false
      } else {
        // The picker starts with every angle on: keep the first `count`.
        await waitFor(/^Choose up to four angles$/)
        const switches = (await tree())
          .filter(
            node =>
              node.type.toLowerCase() === 'switch' &&
              node.rect.w > 0 &&
              node.rect.h > 0
          )
          .sort((a, b) => a.rect.y - b.rect.y)
        for (const extra of switches.slice(count)) {
          await tapNode(extra)
          await pause(300)
        }
        // Chrome's page also holds the Watch label on the page behind the
        // picker. Use the visible dialog label, not that offscreen one.
        const go =
          page == null
            ? await waitFor('Watch', 'Button')
            : findExact(await tree(), 'Watch').findLast(
                node =>
                  node.rect.y >= 0 && node.rect.y + node.rect.h <= screenHeight
              )
        if (go == null) throw new Error('no visible Watch action in the picker')
        await watch(`${count}: ${count} angles`, tileRegions, async () => {
          await tapNode(go)
          await pause(1000)
          await dismissSystemCards()
          await waitFor(/ angle$/, undefined, 3000)
        })
      }
    }
    if (grid) {
      // Real drags along the scrub bar, forward and back, each played 10 s.
      // The track and the game's length are read once: the bar hides two
      // seconds after it is called up, and reading an iPhone's screen takes
      // longer than that, so each drag follows its tap at once.
      let shown = await showBar()
      let track = shown.bar.rect
      /**
       * Each tile above the scrub line: the line is drawn on the bottom of
       * the pictures, and its moving playhead and clock are not the picture
       * moving.
       */
      const pictureAboveBar = async (): Promise<
        Array<{ tile: string; rect: Rect; picture: Rect; counter: boolean }>
      > =>
        (await tileRegions()).map(region => ({
          ...region,
          ...tileAboveBar(region.rect, track)
        }))
      // The bar shows 0:00 until the player has the take's length: call it
      // up again, once the controls have hidden, and fail when it never comes.
      let read = takeLength(shown.nodes, track)
      for (let tries = 0; 'reason' in read && tries < 3; tries++) {
        await pause(2500)
        shown = await showBar()
        track = shown.bar.rect
        read = takeLength(shown.nodes, track)
      }
      if ('reason' in read)
        throw new Error(`the take's length could not be read: ${read.reason}`)
      const total = read.seconds
      let from = knobFraction(shown.nodes, track) ?? 0
      // A live game's bar runs to now, so it grows as the steps go.
      const totalReadAt = Date.now()
      if (live) {
        // The bar must be this run's take, or every scrub after would be
        // measured on another run's: as long as this run's first camera
        // has been sending.
        const sendingFor = (totalReadAt - setup.sendingSince) / 1000
        const wrong = ownTake(total, sendingFor)
        // The readout's snapshots of the step watched just before.
        const before = steps.at(-1)?.evidence as { readout?: Readout[] } | null
        const watchedBefore = before?.readout ?? []
        // Read before the step is built, and never thrown: the step is
        // always pushed, and the wrong-take reason is what the row throws.
        const cameras =
          wrong == null
            ? undefined
            : await bounded(
                `listing the live game's cameras at ${stackApi(ctx)}`,
                async signal =>
                  await liveCameras(ctx, world, setup.token, signal)
              ).catch((error: unknown) => ({
                unread: error instanceof Error ? error.message : String(error)
              }))
        steps.push({
          step: `${count}: own take`,
          pass: wrong == null,
          startMs: null,
          reasons: wrong == null ? [] : [wrong],
          notes: [
            `total ${total.toFixed(1)} s from ${read.from}; this run's first camera has sent for ${sendingFor.toFixed(1)} s`,
            // A browser's readout has the live edge: the bar's total is
            // checked against it, from the step watched just before.
            ...(browserSurface
              ? [
                  barEdgeNote({
                    totalSec: total,
                    from: read.from,
                    totalReadAt,
                    snapshots: watchedBefore
                  })
                ]
              : [])
          ],
          ...(cameras === undefined ? {} : { evidence: { cameras } })
        })
        if (wrong != null) throw new Error(wrong)
      }
      const totalNow = (): number =>
        total + (live ? (Date.now() - totalReadAt) / 1000 : 0)
      for (const [index, target] of options.scrubs.entries()) {
        /** The latest each try's drag can have come down after its reveal. */
        const lateBy: number[] = []
        const scrubOnce = async (): Promise<StepVerdict> =>
          await watch(
            `${count}: scrub ${index + 1} to ${Math.round(target * 100)} %`,
            pictureAboveBar,
            // Reveal immediately before the drag; a hidden drag only reveals.
            async () => {
              const revealedAt = await callControls()
              // The reveal's pointer-up is not the drag's release. Android's
              // swipe returns early, so watch must wait for the new release.
              if (page != null) await page.pointers()
              await device.swipe(
                dragAlong(
                  track,
                  from,
                  target,
                  { width: screenWidth, height: screenHeight },
                  SCRUB_DRAG_MS
                )
              )
              lateBy.push(Date.now() - SCRUB_DRAG_MS - revealedAt)
            },
            // A browser reads the live bar's total from its readout at the
            // drag. The app has no readout: its live total is modelled from
            // the one read above, at max(60 s, 2 %), and noted as loose.
            live && browserSurface
              ? { live: { fraction: target, trackWidthPt: track.w } }
              : {
                  wantSec: target * totalNow(),
                  toleranceSec: Math.max(60, totalNow() * 0.02)
                },
            true,
            // A recorded take ends; a live one runs on.
            live ? undefined : LAST_FRAME
          )
        // Mason's tap and swipe can together outlast the controls' time up;
        // the drag then only shows them again, and is made again.
        for (;;) {
          const verdict = await scrubOnce()
          const next = scrubAttempt(
            lateBy,
            verdict.reasons.some(missedLanding),
            CARD_HIDE_MS
          )
          if (next === 'again') {
            steps.pop()
            await pause(CARD_HIDE_MS + BAR_HIDDEN_MARGIN_MS)
            continue
          }
          const step = steps.at(-1)
          if (step == null) throw new Error('a scrub with no step')
          step.notes.push(scrubNote(lateBy, CARD_HIDE_MS))
          if (next === 'late') {
            // Not the app's miss: anything else the step found still fails it.
            step.reasons = step.reasons.filter(one => !missedLanding(one))
            step.unmeasured = [scrubNote(lateBy, CARD_HIDE_MS)]
            lateScrubs.push(`${step.step}: ${scrubNote(lateBy, CARD_HIDE_MS)}`)
          }
          break
        }
        from = target
      }
      // How the bar was found, against how long it stays up: Mason's tree
      // read speed, on the record.
      steps
        .find(step => step.step.startsWith(`${count}: scrub 1 `))
        ?.notes.push(...barNotes.splice(0))
      // A filmed app run with angles to swap films a held drag, unjudged, as
      // `grid-drag.mp4`: the first angle carried onto the second's slot and
      // back, so the order ends as it began, then a short slow pull let go,
      // which the sheet eases back from. Mason's refusal is noted, not failed.
      if (sampling !== 'screenshots' && !browserSurface && count >= 2) {
        const refused: string[] = []
        const unless = async (
          what: string,
          action: () => Promise<unknown>
        ): Promise<void> => {
          try {
            await action()
          } catch (error) {
            if (!masonCannot(error, { commands: ['dragPath', 'swipe'] }))
              throw error
            refused.push(
              `${what}: ${error instanceof Error ? error.message : String(error)}`
            )
          }
        }
        /** Holds the tile in slot `from` until it is picked up, carries it to slot `to`'s centre, and lets go. */
        const carry = async (from: number, to: number): Promise<void> => {
          const rects = (await tileRegions()).map(region => region.rect)
          const start = await gridPoint(1, await rowThrough(rects[from]))
          const end = rects[to]
          // Called up last, right before the hold: a hold that only reveals
          // them owns no action, and they hide again 2 s after the tap
          // (`BAR_HIDE_MS`), which the tree reads above can outlast.
          await callControls()
          await unless(`carry ${from + 1} to ${to + 1}`, async () => {
            await device.dragPath({
              points: [
                `${start.x},${start.y}`,
                `${Math.round(end.x + end.w / 2)},${Math.round(end.y + end.h / 2)}`
              ],
              // Past `HOLD_MS` (500 ms), so the hold picks the tile up.
              holdDuration: 900,
              duration: 2400
            })
          })
        }
        await recordScreen(device, artifacts, 'grid-drag', async () => {
          await carry(0, 1)
          await pause(400)
          await carry(1, 0)
          await pause(400)
          // Under a quarter of the screen and slow: the sheet stays up.
          const from = await gridPoint(1, 1)
          await unless('short pull', async () => {
            await device.swipe({
              start: `${from.x},${from.y}`,
              end: `${from.x},${Math.round(from.y + screenHeight * 0.08)}`,
              duration: 600
            })
          })
          await pause(600)
        })
        if (refused.length > 0) {
          writeFileSync(
            join(artifacts, 'grid-drag-refused.txt'),
            refused.join('\n') + '\n'
          )
        }
      }
      // The ✕ shows with the controls, which can hide again before the
      // tree is read: tapped for again, then the sheet pulled down.
      const closeGrid = async (): Promise<void> => {
        const closing = Date.now()
        let close: Found | undefined
        for (let taps = 0; ; taps++) {
          const next = closeAttempt(
            close,
            taps,
            Date.now() - closing,
            !browserSurface
          )
          if (next.action === 'fail') throw new Error(next.reason)
          if (next.action === 'close') {
            await tapNode(next.node)
            break
          }
          if (next.action === 'drag') {
            await device.swipe(next.swipe)
            break
          }
          await callControls()
          close = findExact(await tree(), 'Close')[0]
        }
        // Closed: the game page is back.
        if (!browserSurface) await waitFor('Watch full screen')
      }
      // A filmed app run keeps the close, unjudged, as `grid-close.mp4`:
      // the card's landing cover fading off the restored picture.
      if (sampling !== 'screenshots' && !browserSurface) {
        await recordScreen(device, artifacts, 'grid-close', closeGrid)
      } else {
        await closeGrid()
      }
    }
    // Every step of this scenario passed, or it fails with their reasons;
    // with no failure, a step the pictures could not see blocks it.
    const outcome = scenarioOutcome(steps.slice(first))
    expect(outcome.failed).deep.equals([])
    if (lateScrubs.length > 0) {
      throw new BlockedError(
        masonGap(`${platform}-slow-gestures`, lateScrubs.join('; '))
      )
    }
    if (outcome.unmeasured.length > 0) {
      throw new BlockedError(
        unmeasuredBlock(platform, outcome.unmeasured, outcome.cause)
      )
    }
    bodyFinished = true
  } finally {
    const finishedAt = new Date().toISOString()
    // A live row ends its cameras before its report is written, so the
    // report says whether any was left live.
    let teardown: RunReport['teardown']
    if (live) {
      try {
        teardown = await endLiveSetup(ctx, world, setup, viewer)
      } catch (error) {
        teardown = {
          ended: 0,
          problems: [
            `teardown: ${error instanceof Error ? error.message : String(error)}`
          ]
        }
      }
    }
    const report: RunReport = {
      target: ctx.surface,
      content: CONTENT,
      command: `npm run e2e -- run e2e/tests/playback/reliability/phone-playback.e2e.ts --scenario ${ctx.scenarioId} --surface ${ctx.surface}`,
      startedAt,
      finishedAt,
      steps,
      ...(teardown == null ? {} : { teardown })
    }
    writeReport(artifacts, report)
    // An error the body threw stands; the teardown's lines are in the report.
    if (bodyFinished && teardown != null && teardown.problems.length > 0) {
      // eslint-disable-next-line no-unsafe-finally
      throw new Error(
        `teardown left cameras live: ${teardown.problems.join('; ')}`
      )
    }
  }
}

// `filmOnAndroid` films the run on the Android app, where screenshots come
// too far apart to date a grid scrub's start (`phoneSampling`).
const recorded =
  (count: number, scrubs = SCRUBS, filmOnAndroid = false) =>
  async (ctx: HarnessContext): Promise<void> => {
    await playbackReliability(ctx, {
      count,
      live: false,
      sampling: phoneSampling(ctx.surface, filmOnAndroid),
      scrubs
    })
  }

// `film` films the run: on every surface (`recording`), or on the Android
// app alone, where screenshots come too far apart to date a grid scrub's
// start (`android`, `phoneSampling`).
const liveGame =
  (count: number, film: 'recording' | 'android' | null = null) =>
  async (ctx: HarnessContext): Promise<void> => {
    await playbackReliability(ctx, {
      count,
      live: true,
      sampling:
        film === 'recording'
          ? 'recording'
          : phoneSampling(ctx.surface, film === 'android'),
      scrubs: SCRUBS
    })
  }

export default defineHarness({
  id: 'playback/reliability/phone-playback',
  title:
    'On a phone, every start of a game’s video moves within 4 s and plays 10 s clean, through every angle, the grid and six scrubs',
  kind: 'e2e',
  covers: [
    'src/app/player/**',
    'src/app/screens/HomeScreen.tsx',
    'src/app/components/GameHeroCard.tsx',
    'src/server/routes/media.ts',
    'src/server/routes/live.ts'
  ],
  stack: 'isolated',
  fixtures: ['production-shape'],
  exclusive: false,
  // A real phone's own decoders and touch are what is measured, so never a
  // simulator.
  surfaces: {
    'web-safari-ios': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'never' }]
    },
    'web-chrome-android': {
      devices: [{ role: 'phone', needs: ['android-phone'], simulator: 'never' }]
    },
    'ios-app': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'never' }]
    },
    'android-app': {
      devices: [{ role: 'phone', needs: ['android-phone'], simulator: 'never' }]
    }
  },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 120,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'recorded-one-angle': recorded(1),
    'recorded-two-angles': recorded(2, SCRUBS, true),
    'recorded-three-angles': recorded(3, SCRUBS, true),
    'recorded-four-angles': recorded(4, SCRUBS, true),
    // The take's very end and start, which a scrub to the edge reaches.
    'recorded-one-angle-take-ends': recorded(1, END_SCRUBS),
    // Filmed through maestro-d's recording instead of screenshots, which
    // knocked a Pixel 10's four-angle grid behind.
    'recorded-four-angles-filmed': async ctx => {
      await playbackReliability(ctx, {
        count: 4,
        live: false,
        sampling: 'recording',
        scrubs: SCRUBS
      })
    },
    'live-one-angle': liveGame(1),
    // The same, filmed through the phone's own screen recording, so each
    // step keeps its `step.mp4`: what a slow start looks like.
    'live-one-angle-filmed': liveGame(1, 'recording'),
    'live-two-angles': liveGame(2, 'android'),
    'live-three-angles': liveGame(3),
    'live-four-angles': liveGame(4),
    'brave-on-iphone': async () => {
      throw new BlockedError(
        'Brave on an iPhone has no surface: the harness runs Safari (web-safari-ios) and Chrome (web-chrome-android) only'
      )
    },
    'real-game': async () => {
      throw new BlockedError(
        "a real game's footage is production's, which a stack does not hold: only the test pattern can run on a stack"
      )
    }
  }
})
