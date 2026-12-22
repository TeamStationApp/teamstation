import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import type { BoardStep } from '../../../../src/common/api'
import { type GameSetup, setupOf } from '../../../../src/common/scoring/state'
import { type WallAnchor, wallAt } from '../../../../src/common/wallTimeline'
import { launchAppFresh } from '../../../core/cloudPhone'
import { BlockedError } from '../../../core/result'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { recordScreen } from '../../../core/video'
import { appLink } from '../../../rigs/app/pointAtStack'
import {
  clearSignInLimits,
  serverKeptOnHubPhone
} from '../../../rigs/coach/coachApp'
import {
  markerGeometry,
  readMarkerSource,
  unwrapMarker
} from '../../../rigs/media/readMarker'
import {
  ask,
  boardBrowser,
  type BoardStack,
  boardStack,
  broadcast,
  type Camera,
  camera,
  endCamera,
  GRID_VIDEOS,
  iso,
  mediaAt,
  pause,
  PICTURE_READY,
  print,
  probe,
  scorer,
  type Show,
  until,
  type VideoTimeline,
  videoTimeline
} from '../../../rigs/overlayRig'
import { scriptLiteral } from '../../../rigs/pageScript'
import {
  clear,
  shapeLink,
  whileShaped
} from '../../../rigs/platform/phoneNetwork'
import { openRadarPublisher } from '../../../rigs/platform/radarPublisher'
import {
  type ClockRead,
  labelSeconds,
  pngSize,
  readPhone,
  readTv,
  readTvPicture,
  readWeb,
  WEB_READ,
  type WebDump
} from '../../../rigs/playback/gameClockReader'
import { importAsV1 } from '../../../rigs/scoring/importV1'
import {
  devicePitches,
  type PlannedGame,
  plannedGame,
  rolesOf,
  type ScheduledPitch
} from '../../../rigs/scoring/pitchSchedule'
import { PhonePublisher } from '../../../rigs/streaming/phonePublisher'
import {
  signInTv,
  TV_APP,
  type TvKit,
  tvKit
} from '../../../rigs/streaming/streamingSession'
import type { HierarchyNode } from '../../../rigs/streaming/surfaces/hierarchy'
import {
  parseTvDump,
  type TvElement,
  type TvRemote
} from '../../../rigs/streaming/surfaces/tv'
import { stackSql } from '../../../rigs/umpires/seed'

/**
 * One game clock across angles that start late, drop out and come back,
 * with the game scored play by play at known times (E1-E5, E11).
 *
 * Every scenario records one game on the stack, then views it. From T0,
 * the first picture of angle A, a synthetic camera from the stack's fake
 * broadcaster with its wall clock burned in and stamped as SEI: the game's
 * start (zero on the clock) is T0 + 60 s; angle B starts at T0 + 120 s; A is
 * cut for 20 s at T0 + 200 s; B drops out at T0 + 300 s (the phone's app
 * killed for 15 s and started again by hand; a synthetic B cut for 25 s)
 * and at T0 + 380 s (the phone's upload cut on the test traffic shaper for
 * 20 s; a synthetic B cut for 20 s), and the phone's upload is held at
 * 1.5 Mbit/s from T0 + 430 s to 490 s; both stop at T0 + 540 s. From
 * T0 + 150 s to 520 s the app's own scoring session scores four
 * half-innings, 24 pitches, each tapped a planned delay after its moment
 * (`pitchSchedule.ts`), while the radar API gets each pitch's reading and
 * two warm-ups.
 *
 * The viewer's checks, on the finished recording:
 *   V1 a `gt=` link's label on both angles and across a switch, and A's
 *      burned clock there;
 *   V2 opened with no link at A's first frame, negative; B's first frame
 *      at its own start;
 *   V3 inside A's cut: A's hole notice, the label running, B playing;
 *   V4 each pitch's count a second after its tap, on both angles (and the
 *      steal's runner on second);
 *   V5 the highlight after A's cut at its lead-in by A's clock; the play
 *      inside B's network cut not offered on B, and opened on A;
 *   V6 ten-second skips across A's hole and across zero;
 *   V7 A drawn as two spans and B as three (a fourth from a reconnect
 *      during the slow link allowed);
 *   V8 speeds at their readings' times, the box score's, no warm-up on a
 *      pitch, no speed on the pitch without a reading;
 *   V9 B alone through each dropout: notice or jump, the SEI wall clock
 *      agreeing with the label, no later footage inside a gap.
 *
 * synthetic-web: two synthetic angles; Chrome checks V1-V9.
 * import-parity: the same over game L, posted into game I through import
 *   v1; the two games' boards, box scores, stats, highlights and stored
 *   plays compared, and Chrome checks V4 and V8 on game I.
 * web: synthetic A and the broadcasting phone as B; Chrome checks V1-V9.
 * ios-app, android-app: the same recording in the phone apps.
 * tvos: the same recording on a leased TV.
 */

const ANGLE_A = 'Left field'
const ANGLE_B = 'Backstop'
/** The page's size: a desktop window. */
const SCREEN = '1440x900'

/** The timeline, in seconds from T0. */
const ZERO_SEC = 60
const B_START_SEC = 120
const A_CUT = { at: 200, seconds: 20 }
const KILL = { at: 300, seconds: 15 }
/** A synthetic B's stand-in for the kill: the relaunch time measured on the bench. */
const SYNTHETIC_KILL_SEC = 25
const NET_CUT = { at: 380, seconds: 20 }
const SLOW = { at: 430, seconds: 60 }
const END_SEC = 540
/** How far ahead of B's start the phone is told to start: its start sequence takes about this. */
const PHONE_START_LEAD_SEC = 15

/** The tolerance every label and clock check has. */
const TOLERANCE_SEC = 1
/** How long the board holds a pitch speed: the hub's default `scoreboard.speedHoldSec`. */
const SPEED_HOLD_SEC = 5
/** About how far a phone has played on by the time its opened link is read. */
const PHONE_READ_LAG_SEC = 3

// ---- the record --------------------------------------------------------

interface Check {
  v: string
  surface: string
  ok: boolean
  what: string
}

class Checks {
  readonly list: Check[] = []
  readonly notes: string[] = []

  constructor(private readonly surface: string) {}

  /** The scenario the checks are of. */
  get name(): string {
    return this.surface
  }

  check(v: string, ok: boolean, what: string): void {
    print(`${ok ? 'ok  ' : 'FAIL'} ${v} ${this.surface}: ${what}`)
    this.list.push({ v, surface: this.surface, ok, what })
  }

  note(what: string, detail?: unknown): void {
    print(what, detail)
    this.notes.push(
      `${new Date().toISOString()} ${what}${detail === undefined ? '' : ` ${JSON.stringify(detail)}`}`
    )
  }

  /** Runs one V check's steps; a step that throws is that check failing, not the run. */
  async run(v: string, steps: () => Promise<void>): Promise<void> {
    try {
      await steps()
    } catch (error: unknown) {
      if (error instanceof BlockedError) throw error
      this.check(v, false, `stopped: ${String(error)}`)
    }
  }

  failures(): Check[] {
    return this.list.filter(one => !one.ok)
  }
}

/**
 * Runs `action` with the device's screen recorded into the run directory as
 * `<name>.mp4`; a device Mason cannot record runs it unrecorded, noted.
 */
async function recorded(
  m: any,
  ctx: HarnessContext,
  name: string,
  checks: Checks,
  action: () => Promise<void>
): Promise<void> {
  let ran = false
  let done = false
  try {
    await recordScreen(m, ctx.runDir, name, async () => {
      ran = true
      await action()
      done = true
    })
  } catch (error: unknown) {
    // The checks ran and only the recording was lost (an iPhone refusing
    // its screen stream answers that at the stop): the checks stand.
    if (done) {
      checks.note(`${name}: the recording was lost`, String(error))
      return
    }
    if (ran) throw error
    checks.note(`${name}: not recorded`, String(error))
    await action()
  }
}

/** One angle of the recording. */
interface Angle {
  name: string
  videoId: string
  streamId: string
  /** Its first picture on the wall clock. */
  startMs: number
  /** Its dropouts as planned: [from, to] on the wall clock. */
  gaps: Array<[number, number]>
  timeline: VideoTimeline
}

interface Recording {
  stack: BoardStack
  gameId: string
  games: string[]
  t0: number
  zeroMs: number
  a: Angle
  b: Angle
  plan: PlannedGame
  setup: GameSetup
  /** When each tap and each reading really went, by plan time. */
  tapsAt: Map<number, number>
  radarAt: Map<number, number>
  steps: BoardStep[]
  phone: boolean
}

const sec = (rec: Pick<Recording, 't0'>, ms: number): number =>
  (ms - rec.t0) / 1000
const at = (rec: Pick<Recording, 't0'>, s: number): number => rec.t0 + s * 1000
/** The game clock's seconds of a wall time. */
const gameSec = (rec: Pick<Recording, 'zeroMs'>, wallMs: number): number =>
  (wallMs - rec.zeroMs) / 1000

function writeLog(ctx: HarnessContext, name: string, checks: Checks): void {
  writeFileSync(
    ctx.artifact(`${name}.log`),
    [
      ...checks.list.map(
        one =>
          `${one.ok ? 'ok  ' : 'FAIL'}  ${one.v}  ${one.surface}  ${one.what}`
      ),
      '',
      ...checks.notes
    ].join('\n') + '\n'
  )
}

function done(checks: Checks): void {
  const failed = checks.failures()
  expect(
    failed.map(one => `${one.v} ${one.surface}: ${one.what}`),
    `${failed.length} of ${checks.list.length} checks failed`
  ).deep.equals([])
  expect(checks.list.length, 'checks made').above(0)
}

// ---- making the recording ----------------------------------------------

/** The phone that films angle B, signed in to the stack as the scorer. */
async function publishingPhone(
  ctx: HarnessContext,
  stack: BoardStack,
  gameId: string
): Promise<{ publisher: PhonePublisher; m: any }> {
  const m = ctx.attached('publisherB')
  const appId = ctx.app('teamstation-android')
  await clearSignInLimits(ctx)
  await launchAppFresh(m, { appId })
  await serverKeptOnHubPhone(m, appId, stack.origin)
  await ctx.signIn('scorer', m)
  const publisher = new PhonePublisher({
    device: m,
    appId,
    gameLink: appLink(`games/${gameId}?tab=watch`),
    angle: ANGLE_B,
    cameraRowId: async () => (await streamOf(stack, gameId, ANGLE_B)).id,
    shaping: { shapeLink, whileShaped, clear }
  })
  return { publisher, m }
}

/** A camera of the game by its name, from the game's camera list. */
async function streamOf(
  stack: BoardStack,
  gameId: string,
  name: string
): Promise<{ id: string; videoId: string }> {
  const streams = await stack.client.liveStreams(gameId)
  const found = [...streams.mine, ...streams.others].find(
    one => one.label === name
  )
  if (found == null) throw new Error(`no camera "${name}" on ${gameId}`)
  // The video the game plays for it: a phone's own recording once uploaded
  // takes its live video's place.
  const videoId = found.playableVideoId ?? found.videoId
  if (videoId == null) throw new Error(`camera "${name}" has no video`)
  return { id: found.id, videoId }
}

/**
 * Waits for a camera's recording to be packed up, saying how it stands
 * every minute, and answers its id: `videoOf` is asked each time, since a
 * phone's own recording, once uploaded, takes its live video's place (and
 * a phone's, with its holes filled, takes longer than a synthetic camera's).
 */
async function packedUp(
  stack: BoardStack,
  gameId: string,
  videoOf: () => Promise<string>,
  checks: Checks,
  minutes = 15
): Promise<string> {
  const deadline = Date.now() + minutes * 60_000
  let said = 0
  for (;;) {
    // Between its live video and its upload a phone's camera may name none.
    const videoId = await videoOf().catch(() => null)
    const video =
      videoId == null
        ? undefined
        : (await stack.client.game(gameId)).videos.find(
            one => one.id === videoId
          )
    if (videoId != null && video?.status === 'ready' && video.width != null)
      return videoId
    const state = `${videoId ?? 'no video'} is ${video?.status ?? 'not listed'}`
    if (Date.now() > deadline)
      throw new Error(`never packed up: ${state} after ${minutes} minutes`)
    if (Date.now() - said >= 60_000) {
      said = Date.now()
      checks.note(state)
    }
    await pause(2000)
  }
}

/**
 * Waits until the camera named `name` streams to the stack, or throws: a
 * phone that only records on itself (its stream refused on the way) shows
 * a live camera screen all the same.
 */
async function untilPublishing(
  stack: BoardStack,
  gameId: string,
  name: string,
  what: string,
  ms = 45_000
): Promise<void> {
  const deadline = Date.now() + ms
  for (;;) {
    const streams = await stack.client.liveStreams(gameId)
    const found = [...streams.mine, ...streams.others].find(
      one => one.label === name
    )
    if (found?.state === 'publishing') return
    if (Date.now() > deadline)
      throw new Error(
        `${what}: the camera "${name}" never reached the stack (${found?.state ?? 'not listed'})`
      )
    await pause(1500)
  }
}

/** Runs `events` at their times, each after the one before. */
async function atTimes(
  events: Array<{ atMs: number; run: () => Promise<void> }>
): Promise<void> {
  for (const event of [...events].sort((x, y) => x.atMs - y.atMs)) {
    await pause(event.atMs - Date.now())
    await event.run()
  }
}

/** How late a synthetic B may be planned past A's T0 + `B_START_SEC`, in ms. */
const B_SLIP_MS = 1000
/** How many times the two synthetic cameras are asked for before the run gives up. */
const PAIR_TRIES = 3
/** Seconds of A's lead to spare when the pair is asked for again. */
const PAIR_SPARE_SEC = 10

/** Angle A, the synthetic camera from T0 to the end, with its cut; `lead` in seconds when given. */
async function broadcastA(
  stack: BoardStack,
  camA: Camera,
  lead?: number
): Promise<Show> {
  return await broadcast(stack, camA, {
    stamped: true,
    duration: END_SEC,
    outages: [A_CUT],
    ...(lead == null ? {} : { lead })
  })
}

/**
 * Angle A and a synthetic angle B starting `B_START_SEC` after it. The
 * stack's encode queue fixes a broadcast's T0 before its encode starts, and
 * on a stack with one encode slot it plans B's encode after A's, so B's T0
 * can fall later than asked. Then both are taken off the queue and asked
 * for again, A's lead now long enough for the two encodes as the queue just
 * planned them.
 */
async function broadcastPair(
  stack: BoardStack,
  camA: Camera,
  camB: Camera,
  checks: Checks
): Promise<{ showA: Show; showB: Show }> {
  let lead: number | undefined
  for (let tries = 1; ; tries++) {
    const asked = Date.now()
    const showA = await broadcastA(stack, camA, lead)
    const showB = await broadcast(stack, camB, {
      stamped: true,
      duration: END_SEC - B_START_SEC,
      outages: [
        { at: KILL.at - B_START_SEC, seconds: SYNTHETIC_KILL_SEC },
        { at: NET_CUT.at - B_START_SEC, seconds: NET_CUT.seconds }
      ],
      lead: Math.ceil((showA.t0 + B_START_SEC * 1000 - Date.now()) / 1000)
    })
    const slipMs = showB.t0 - (showA.t0 + B_START_SEC * 1000)
    if (slipMs <= B_SLIP_MS) return { showA, showB }
    await stack.media.broadcastStop(showA.id)
    await stack.media.broadcastStop(showB.id)
    if (tries >= PAIR_TRIES) {
      throw new Error(
        `the stack's encode queue planned B ${slipMs} ms after A's T0 + ${B_START_SEC} s on each of ${tries} tries`
      )
    }
    lead =
      Math.ceil((showB.t0 - B_START_SEC * 1000 - asked) / 1000) + PAIR_SPARE_SEC
    checks.note(
      'B planned late: both asked again',
      `${(slipMs / 1000).toFixed(1)} s late; A's lead now ${lead} s`
    )
  }
}

/**
 * The recording: angle A and angle B (synthetic, or the phone), game L
 * scored play by play with radar readings, every camera ended and packed
 * up, and its wall timelines read.
 */
async function record(
  ctx: HarnessContext,
  phone: boolean,
  checks: Checks
): Promise<Recording> {
  const { stack, games } = await boardStack(ctx)
  const sql = stackSql(ctx)
  const [gameId] = games
  const phoneKit = phone ? await publishingPhone(ctx, stack, gameId) : null
  const publisher = phoneKit?.publisher ?? null
  const camA = await camera(stack, gameId, ANGLE_A)
  const camB: Camera | null = phone
    ? null
    : await camera(stack, gameId, ANGLE_B)
  const { showA, showB } =
    camB == null
      ? { showA: await broadcastA(stack, camA), showB: null }
      : await broadcastPair(stack, camA, camB, checks)
  const t0 = showA.t0
  const zeroMs = t0 + ZERO_SEC * 1000
  checks.note('T0, angle A’s first picture', iso(t0))
  if (showB != null) checks.note('angle B’s first picture', iso(showB.t0))
  // Zero on the game clock: the game's start time, for every game of the world.
  await sql('update games set start_at = $1 where id = any($2)', [
    new Date(zeroMs).toISOString(),
    games
  ])

  const session = await scorer(stack, gameId)
  const setup = setupOf(session.state)
  const plan = plannedGame(t0, rolesOf(setup))
  const radar = await openRadarPublisher(stack.origin, gameId, stack.token)
  const tapsAt = new Map<number, number>()
  const radarAt = new Map<number, number>()
  const scoring = atTimes(
    plan.taps.map(tap => ({
      atMs: tap.atMs,
      run: async () => {
        tapsAt.set(tap.atMs, Date.now())
        for (const action of tap.actions) {
          const problems = session.apply(action).problems
          if (problems.length > 0)
            throw new Error(`${tap.what}: ${problems[0].message}`)
        }
        await session.flush()
        if (session.problem != null)
          throw new Error(`${tap.what}: ${session.problem}`)
      }
    }))
  )
  const readings = atTimes(
    plan.radar.map(packet => ({
      atMs: packet.atMs,
      run: async () => {
        radarAt.set(packet.atMs, Date.now())
        await radar.packet({ pitchSpeed: packet.pitchSpeed })
      }
    }))
  )
  let phoneStartMs = 0
  const dropouts =
    publisher == null
      ? Promise.resolve()
      : atTimes([
          {
            atMs: at({ t0 }, B_START_SEC - PHONE_START_LEAD_SEC),
            run: async () => {
              await publisher.clearShape()
              await publisher.start()
              await untilPublishing(stack, gameId, ANGLE_B, 'the phone')
              phoneStartMs = Date.now()
              checks.note('the phone broadcasts', iso(phoneStartMs))
            }
          },
          {
            atMs: at({ t0 }, KILL.at),
            run: async () => {
              await recorded(
                phoneKit!.m,
                ctx,
                'phone-relaunch',
                checks,
                async () => {
                  checks.note('the phone’s app killed', iso(Date.now()))
                  await publisher.kill(KILL.seconds)
                  await untilPublishing(
                    stack,
                    gameId,
                    ANGLE_B,
                    'the relaunched phone'
                  )
                  checks.note('the phone broadcasts again', iso(Date.now()))
                }
              )
            }
          },
          {
            atMs: at({ t0 }, NET_CUT.at),
            run: async () => {
              await recorded(
                phoneKit!.m,
                ctx,
                'phone-upload-cut',
                checks,
                async () => {
                  checks.note('the phone’s upload cut', iso(Date.now()))
                  await publisher.dropNetwork(NET_CUT.seconds)
                  checks.note('the phone’s upload back', iso(Date.now()))
                }
              )
            }
          },
          {
            atMs: at({ t0 }, SLOW.at),
            run: async () => {
              checks.note('the phone’s upload slowed', iso(Date.now()))
              await publisher.slowLink(SLOW.seconds)
              checks.note('the phone’s upload restored', iso(Date.now()))
            }
          },
          {
            atMs: at({ t0 }, END_SEC),
            run: async () => {
              await publisher.stop()
              checks.note('the phone stopped', iso(Date.now()))
            }
          }
        ])
  try {
    await Promise.all([scoring, readings, dropouts])
  } finally {
    session.close()
    radar.close()
    await publisher?.clearShape().catch(() => undefined)
  }
  const codes = await Promise.all(
    [showA, ...(showB == null ? [] : [showB])].map(
      async show => await show.done()
    )
  )
  expect(codes, 'the synthetic cameras published').deep.equals(
    codes.map(() => 0)
  )
  await endCamera(stack, camA)
  let bStream: { id: string; videoId: string }
  if (camB != null) {
    await endCamera(stack, camB)
    bStream = { id: camB.streamId, videoId: camB.videoId }
  } else {
    bStream = await streamOf(stack, gameId, ANGLE_B)
    const ended = await ask(
      stack,
      `/games/${gameId}/live-streams/${bStream.id}/end`,
      { method: 'POST' }
    )
    checks.note('the phone’s camera ended', { status: ended.status })
  }
  await packedUp(stack, gameId, async () => camA.videoId, checks)
  bStream = {
    ...bStream,
    videoId: await packedUp(
      stack,
      gameId,
      async () =>
        camB == null
          ? (await streamOf(stack, gameId, ANGLE_B)).videoId
          : camB.videoId,
      checks
    )
  }
  const timelineA = await videoTimeline(stack, camA.videoId)
  const timelineB = await videoTimeline(stack, bStream.videoId)
  const firstWall = (timeline: VideoTimeline): number =>
    timeline.anchors[0]?.[1] ?? NaN
  const killGap: [number, number] = [
    at({ t0 }, KILL.at),
    at({ t0 }, KILL.at + SYNTHETIC_KILL_SEC)
  ]
  const steps = (
    await stack.client.scoreboardTimeline(gameId, { fromMs: t0 - 60_000 })
  ).steps
  const recording: Recording = {
    stack,
    gameId,
    games,
    t0,
    zeroMs,
    a: {
      name: ANGLE_A,
      videoId: camA.videoId,
      streamId: camA.streamId,
      startMs: firstWall(timelineA),
      gaps: gapsOf(timelineA, [
        [at({ t0 }, A_CUT.at), at({ t0 }, A_CUT.at + A_CUT.seconds)]
      ]),
      timeline: timelineA
    },
    b: {
      name: ANGLE_B,
      videoId: bStream.videoId,
      streamId: bStream.id,
      startMs: firstWall(timelineB),
      gaps: gapsOf(timelineB, [
        killGap,
        [at({ t0 }, NET_CUT.at), at({ t0 }, NET_CUT.at + NET_CUT.seconds)]
      ]),
      timeline: timelineB
    },
    plan,
    setup,
    tapsAt,
    radarAt,
    steps,
    phone
  }
  checks.note('the recording', {
    a: {
      videoId: camA.videoId,
      first: iso(recording.a.startMs),
      source: timelineA.source,
      points: timelineA.anchors.length
    },
    b: {
      videoId: bStream.videoId,
      first: iso(recording.b.startMs),
      source: timelineB.source,
      points: timelineB.anchors.length
    },
    steps: steps.length,
    taps: [...tapsAt.entries()].map(([planned, real]) => real - planned)
  })
  return recording
}

/**
 * Where an angle really has no picture, from its wall timeline: wherever its
 * points stop for longer than their spacing (SEI every 500 ms, arrival every
 * segment), a reconnect the recording closed or a hole it filled. [from, to]
 * on the wall clock.
 */
function holesOf(timeline: VideoTimeline): Array<[number, number]> {
  const out: Array<[number, number]> = []
  const spacing = timeline.source === 'sei' ? 2000 : 6000
  const anchors = timeline.anchors
  for (let i = 1; i < anchors.length; i++) {
    const [, wallA] = anchors[i - 1]
    const [, wallB] = anchors[i]
    if (wallB - wallA > spacing) out.push([wallA, wallB])
  }
  return out
}

/** Each planned dropout as the recording really has it: the measured hole that overlaps it, else the plan. */
function gapsOf(
  timeline: VideoTimeline,
  planned: Array<[number, number]>
): Array<[number, number]> {
  const holes = holesOf(timeline)
  return planned.map(
    ([from, to]) =>
      holes.find(([f, t]) => f < to + 5000 && t > from - 5000) ?? [from, to]
  )
}

const inside = (
  gaps: ReadonlyArray<[number, number]>,
  wallMs: number,
  marginMs = 1500
): boolean =>
  gaps.some(
    ([from, to]) => wallMs >= from - marginMs && wallMs <= to + marginMs
  )

// ---- the web checks ----------------------------------------------------

/** A page in Chrome, and how to read it. */
interface WebView {
  m: any
  open: (path: string, readyScript?: string) => Promise<void>
  /** When the page was last asked to open: a player opened at a moment plays on from it. */
  openedAt: () => number
  read: () => Promise<ClockRead>
  /** The low bits of the wall clock burned into the first player's picture, made whole. */
  marker: (videoExpr?: string) => Promise<number | null>
}

async function webView(
  ctx: HarnessContext,
  rec: Recording,
  checks: Checks
): Promise<WebView> {
  const { m } = await boardBrowser(ctx, rec.stack, SCREEN)
  let openedAt = 0
  return {
    m,
    openedAt: () => openedAt,
    open: async (path, readyScript = PICTURE_READY) => {
      openedAt = Date.now()
      await m.openLink({ link: `${rec.stack.origin}${path}` })
      await until(m, readyScript, `${path} shows a picture`)
      await pause(800)
    },
    read: async () => readWeb(await probe<WebDump>(m, WEB_READ)),
    marker: async (videoExpr = `document.querySelector('#root video')`) => {
      const low = await probe<number | null>(
        m,
        `const readMarker = ${readMarkerSource()}
        const v = ${videoExpr}
        return v == null ? null : readMarker(v, ${scriptLiteral(markerGeometry(720))})`
      ).catch((error: unknown) => {
        checks.note('could not read the marker', String(error))
        return null
      })
      return low == null ? null : unwrapMarker(low, rec.t0)
    }
  }
}

const gamePath = (rec: Recording, query: string): string =>
  `/games/${rec.gameId}?tab=watch${query === '' ? '' : `&${query}`}`

/**
 * Taps the card's angle strip on `name` and reads its label every quarter
 * second until it has settled: three reads in a row that run on with the
 * clock. Answers the settled read and every read before it, for the note of
 * what the label showed while the new angle loaded.
 */
async function chooseAngle(
  view: WebView,
  name: string
): Promise<{
  settled: ClockRead
  reads: Array<{ at: number; label: string | null }>
}> {
  const asked = Date.now()
  await view.m.tapOn({ css: `[role="tab"][aria-label=${scriptLiteral(name)}]` })
  const reads: Array<{ at: number; read: ClockRead }> = []
  const runsOn = (a: ClockRead, b: ClockRead, ms: number): boolean =>
    a.seconds != null &&
    b.seconds != null &&
    b.seconds - a.seconds >= -1 &&
    b.seconds - a.seconds <= ms / 1000 + 1
  while (Date.now() - asked < 8000) {
    await pause(250)
    reads.push({ at: Date.now() - asked, read: await view.read() })
    const last = reads.slice(-3)
    if (
      last.length === 3 &&
      runsOn(last[0].read, last[1].read, last[1].at - last[0].at) &&
      runsOn(last[1].read, last[2].read, last[2].at - last[1].at) &&
      Date.now() - asked > 1500
    )
      break
  }
  return {
    settled: reads[reads.length - 1].read,
    reads: reads.map(one => ({ at: one.at, label: one.read.label }))
  }
}

/** Whether the read label is the game time `expected` seconds, given how long the player may have run since. */
function labelNear(read: ClockRead, expected: number, ranSec = 0): boolean {
  return (
    read.seconds != null &&
    read.seconds >= expected - TOLERANCE_SEC &&
    read.seconds <= expected + ranSec + TOLERANCE_SEC
  )
}

async function webV1(
  view: WebView,
  rec: Recording,
  checks: Checks
): Promise<void> {
  await checks.run('V1', async () => {
    await view.open(gamePath(rec, `video=${rec.a.videoId}&gt=180`))
    const onA = await view.read()
    const marker = await view.marker()
    // The card plays on from the moment the link names.
    checks.check(
      'V1',
      labelNear(onA, 180, (Date.now() - view.openedAt()) / 1000),
      `gt=180 on ${ANGLE_A}: label ${onA.label}`
    )
    checks.check(
      'V1',
      marker != null &&
        Math.abs(sec(rec, marker) - (ZERO_SEC + (onA.seconds ?? 0))) <=
          TOLERANCE_SEC,
      `${ANGLE_A}'s burned clock ${marker == null ? '-' : `T0 + ${sec(rec, marker).toFixed(2)} s`} at label ${onA.label} (T0 + 240 s at gt=180)`
    )
    for (const [from, to] of [
      [ANGLE_A, ANGLE_B],
      [ANGLE_B, ANGLE_A]
    ]) {
      const before = await view.read()
      const asked = Date.now()
      const { settled, reads } = await chooseAngle(view, to)
      checks.check(
        'V1',
        labelNear(settled, before.seconds ?? NaN, (Date.now() - asked) / 1000),
        `${from} → ${to}: label ${before.label} → ${settled.label}`
      )
      // What the label read while the new angle loaded: a read away from
      // the moment is a label that changed on the switch, if only briefly.
      const away = reads.filter(one => {
        const seconds = labelSeconds(one.label)
        return (
          seconds == null ||
          Math.abs(seconds - (before.seconds ?? 0) - one.at / 1000) > 2
        )
      })
      checks.note(`${from} → ${to}: the label while it loaded`, { reads })
      checks.check(
        'V1',
        away.length === 0,
        `${from} → ${to}: the label held the moment while ${to} loaded (${away.length} of ${reads.length} reads away from it${away.length === 0 ? '' : `: ${away.map(one => one.label).join(', ')}`})`
      )
    }
  })
}

async function webV2(
  view: WebView,
  rec: Recording,
  checks: Checks
): Promise<void> {
  await checks.run('V2', async () => {
    await view.open(gamePath(rec, ''))
    const opened = await view.read()
    const marker = await view.marker()
    checks.check(
      'V2',
      labelNear(opened, gameSec(rec, rec.a.startMs), 2),
      `no link: label ${opened.label} at A's first frame (-1:00 expected)`
    )
    checks.check(
      'V2',
      marker != null && Math.abs(marker - rec.a.startMs) <= 2000,
      `no link: the picture is A's first frame (${marker == null ? '-' : `T0 + ${sec(rec, marker).toFixed(2)} s`})`
    )
    const bFirst = Math.round(gameSec(rec, rec.b.startMs))
    await view.open(gamePath(rec, `video=${rec.b.videoId}&gt=${bFirst}`))
    const onB = await view.read()
    checks.check(
      'V2',
      labelNear(
        onB,
        gameSec(rec, rec.b.startMs),
        (Date.now() - view.openedAt()) / 1000
      ),
      `B's first frame: label ${onB.label} (0:01:00 for a start at T0 + 120 s; B started at T0 + ${sec(rec, rec.b.startMs).toFixed(1)} s)`
    )
  })
}

/** The full-screen grid of both angles at a game time. */
const gridPath = (rec: Recording, angles: Angle[], gt: number): string =>
  gamePath(
    rec,
    `angles=${angles.map(one => one.videoId).join(',')}&gt=${Math.round(gt)}`
  )

const GRID_SHOWN = `return ${GRID_VIDEOS}.length > 0 && document.querySelector('[data-testid="gameClockLabel"]') != null`

async function webV3(
  view: WebView,
  rec: Recording,
  checks: Checks
): Promise<void> {
  await checks.run('V3', async () => {
    const insideCut = at(rec, A_CUT.at + 10)
    await view.open(
      gridPath(rec, [rec.a, rec.b], gameSec(rec, insideCut)),
      GRID_SHOWN
    )
    const first = await view.read()
    const firstAt = Date.now()
    await pause(3000)
    const later = await view.read()
    const ran = (Date.now() - firstAt) / 1000
    checks.check(
      'V3',
      first.notice != null || later.notice != null,
      `inside A's cut (T0 + ${A_CUT.at + 10} s): A's hole notice "${first.notice ?? later.notice ?? ''}"`
    )
    checks.check(
      'V3',
      first.seconds != null &&
        later.seconds != null &&
        later.seconds - first.seconds >= ran - 1.5,
      `the label runs on: ${first.label} → ${later.label} over ${ran.toFixed(1)} s`
    )
    const bPlaying = await probe<boolean>(
      view.m,
      `const tiles = ${GRID_VIDEOS}; const b = tiles.find(v => !v.paused && v.readyState >= 2); return b != null`
    )
    checks.check('V3', bPlaying, 'B plays beside A’s hole')
  })
}

/** Seeks the page's first player to a wall time on `angle` and reads it. */
async function readAt(
  view: WebView,
  angle: Angle,
  wallMs: number
): Promise<ClockRead | null> {
  const media = mediaAt(angle.timeline.anchors, wallMs, angle.timeline.endMs)
  if (media == null) return null
  await probe(
    view.m,
    `const v = document.querySelector('#root video')
    v.pause()
    await new Promise(resolve => {
      const late = setTimeout(resolve, 5000)
      v.addEventListener('seeked', () => { clearTimeout(late); resolve() }, { once: true })
      v.currentTime = ${media / 1000}
    })
    await new Promise(resolve => setTimeout(resolve, 400))
    return true`
  )
  return await view.read()
}

/** The real tap of a planned pitch, else its plan. */
const tapOf = (rec: Recording, pitch: ScheduledPitch): number =>
  rec.tapsAt.get(pitch.tapMs) ?? pitch.tapMs
const readingOf = (rec: Recording, pitch: ScheduledPitch): number | null =>
  pitch.radarMs == null
    ? null
    : (rec.radarAt.get(pitch.radarMs) ?? pitch.radarMs)

async function webV4(
  view: WebView,
  rec: Recording,
  checks: Checks,
  pitches: ScheduledPitch[] = rec.plan.pitches
): Promise<void> {
  await checks.run('V4', async () => {
    for (const angle of [rec.a, rec.b]) {
      await view.open(gamePath(rec, `video=${angle.videoId}`))
      for (const pitch of pitches) {
        const wall = tapOf(rec, pitch) + 1000
        const read = await readAt(view, angle, wall)
        if (read == null) {
          checks.note(
            `V4: ${angle.name} has no picture a second after pitch ${pitch.n}`
          )
          continue
        }
        checks.check(
          'V4',
          read.count === pitch.countAfter,
          `${angle.name}, pitch ${pitch.n} (${pitch.call}) + 1 s: count ${read.count}, expected ${pitch.countAfter}`
        )
        if (pitch.steal)
          checks.check(
            'V4',
            read.second === true,
            `${angle.name}: the steal's runner on second a second after its tap`
          )
      }
    }
  })
}

async function webV8(
  view: WebView,
  rec: Recording,
  checks: Checks
): Promise<void> {
  await checks.run('V8', async () => {
    const angle = rec.a
    await view.open(gamePath(rec, `video=${angle.videoId}`))
    for (const pitch of rec.plan.pitches) {
      const reading = readingOf(rec, pitch)
      const tapRead = await readAt(view, angle, tapOf(rec, pitch) + 1000)
      if (tapRead != null)
        checks.check(
          'V8',
          tapRead.count === pitch.countAfter,
          `pitch ${pitch.n}: its count at its tap + 1 s (${tapRead.count}), reading or not`
        )
      if (reading == null) {
        if (tapRead != null)
          checks.check(
            'V8',
            tapRead.speed == null,
            `pitch ${pitch.n}, no reading: no speed shown (${tapRead.speed ?? 'none'})`
          )
        continue
      }
      const read = await readAt(view, angle, reading + 1000)
      if (read == null) continue
      checks.check(
        'V8',
        read.speed === pitch.speed,
        `pitch ${pitch.n}: ${read.speed ?? 'no'} mph a second after its reading, expected ${pitch.speed}`
      )
    }
    // The box score's speeds: the stored pitches in order.
    const stored = await rec.stack.client.gameEvents(rec.gameId)
    const speeds = stored.plays.flatMap(play =>
      ((play as { playEvents?: Array<Record<string, any>> }).playEvents ?? [])
        .filter(event => event.isPitch === true)
        .map(
          event => (event.pitchData?.startSpeed as number | undefined) ?? null
        )
    )
    checks.check(
      'V8',
      speeds.length === rec.plan.pitches.length,
      `${speeds.length} stored pitches, ${rec.plan.pitches.length} scored`
    )
    for (const [i, pitch] of rec.plan.pitches.entries())
      checks.check(
        'V8',
        (speeds[i] ?? null) === pitch.speed,
        `stored pitch ${pitch.n}: ${speeds[i] ?? 'no'} mph, its reading ${pitch.speed ?? 'none'}`
      )
    checks.check(
      'V8',
      !speeds.some(speed => speed === 48 || speed === 49),
      'no warm-up reading on a pitch'
    )
  })
}

async function webV5(
  view: WebView,
  rec: Recording,
  checks: Checks
): Promise<void> {
  await checks.run('V5', async () => {
    const [onA, onB] = await Promise.all(
      [rec.a, rec.b].map(
        async angle => await rec.stack.client.highlights(angle.videoId)
      )
    )
    const aBack = rec.a.gaps[0][1]
    const afterCut = onA.highlights.find(
      one => one.startWallMs != null && one.startWallMs >= aBack + 2000
    )
    const netCut = rec.b.gaps[1]
    const inNet = onA.highlights.find(
      one =>
        one.playWallMs != null &&
        one.playWallMs > netCut[0] &&
        one.playWallMs < netCut[1]
    )
    checks.note('highlights', {
      a: onA.highlights.map(one => [
        one.atBatIndex,
        one.startWallMs,
        one.playWallMs
      ]),
      b: onB.highlights.map(one => [
        one.atBatIndex,
        one.startWallMs,
        one.playWallMs
      ])
    })
    checks.check('V5', afterCut != null, 'A offers a play after its cut')
    checks.check(
      'V5',
      inNet != null,
      'A offers the play inside B’s network cut'
    )
    checks.check(
      'V5',
      inNet != null &&
        !onB.highlights.some(one => one.eventId === inNet.eventId),
      'B does not offer the play inside its network cut'
    )
    for (const highlight of [afterCut, inNet]) {
      if (highlight?.startWallMs == null) continue
      await view.open(gamePath(rec, `video=${rec.a.videoId}`))
      await view.m.tapOn({
        css: `[data-testid=${scriptLiteral(`game-highlight-${highlight.eventId}`)}]`
      })
      await pause(2500)
      const marker = await view.marker()
      const label = await view.read()
      checks.check(
        'V5',
        marker != null &&
          marker >= highlight.startWallMs - TOLERANCE_SEC * 1000 &&
          marker <= highlight.startWallMs + 4000,
        `"${highlight.title}" opens on A at ${marker == null ? '-' : `T0 + ${sec(rec, marker).toFixed(2)} s`}, its lead-in T0 + ${sec(rec, highlight.startWallMs).toFixed(2)} s (label ${label.label})`
      )
    }
  })
}

async function webV6(
  view: WebView,
  rec: Recording,
  checks: Checks
): Promise<void> {
  await checks.run('V6', async () => {
    for (const [from, what] of [
      [gameSec(rec, at(rec, A_CUT.at - 6)), 'across A’s hole'],
      [-6, 'across zero']
    ] as const) {
      await view.open(gridPath(rec, [rec.a, rec.b], from), GRID_SHOWN)
      for (const [key, step] of [
        ['right', 10],
        ['right', 10],
        ['left', -10]
      ] as const) {
        const before = await view.read()
        const asked = Date.now()
        await view.m.pressKey({ key })
        await pause(1200)
        const after = await view.read()
        const ran = (Date.now() - asked) / 1000
        checks.check(
          'V6',
          before.seconds != null &&
            after.seconds != null &&
            after.seconds - before.seconds >= step - TOLERANCE_SEC &&
            after.seconds - before.seconds <= step + ran + TOLERANCE_SEC,
          `${what}: ${key} moves ${before.label} → ${after.label}`
        )
      }
    }
  })
}

async function webV7(
  view: WebView,
  rec: Recording,
  checks: Checks
): Promise<void> {
  await checks.run('V7', async () => {
    await view.open(gridPath(rec, [rec.a, rec.b], 0), GRID_SHOWN)
    const spans = await probe<Record<string, number>>(
      view.m,
      `const out = {}
      for (const id of ${scriptLiteral([rec.a.videoId, rec.b.videoId])})
        out[id] = document.querySelectorAll('[data-testid="trackStrip-' + id + '"]').length
      return out`
    )
    checks.check(
      'V7',
      spans[rec.a.videoId] === 2,
      `A drawn as ${spans[rec.a.videoId]} spans (2)`
    )
    const b = spans[rec.b.videoId]
    checks.check(
      'V7',
      b === 3 || (rec.phone && b === 4),
      `B drawn as ${b} spans (3${rec.phone ? ', or 4 with a reconnect in the slow link' : ''})`
    )
  })
}

async function webV9(
  view: WebView,
  rec: Recording,
  checks: Checks
): Promise<void> {
  await checks.run('V9', async () => {
    const anchors: readonly WallAnchor[] = rec.b.timeline.anchors
    checks.note(
      'B’s gaps by its wall timeline',
      rec.b.gaps.map(([f, t]) => [sec(rec, f), sec(rec, t)])
    )
    for (const [from, to] of rec.b.gaps) {
      const start = gameSec(rec, from) - 6
      // B first, so its tile is the grid's first player.
      await view.open(gridPath(rec, [rec.b, rec.a], start), GRID_SHOWN)
      const until = Date.now() + (to - from) + 14_000
      let jumped = false
      let previous: { label: number; at: number } | null = null
      const look = async (): Promise<{
        dump: WebDump
        mediaSec: number | null
        playing: boolean
      }> =>
        await probe(
          view.m,
          `const v = ${GRID_VIDEOS}[0]
          const read = (() => { ${WEB_READ} })()
          return { dump: read, mediaSec: v == null ? null : v.currentTime, playing: v != null && !v.paused }`
        )
      /** The game clock of the picture B's player is on. */
      const pictureSec = (mediaSec: number | null): number | null => {
        const wall = mediaSec == null ? null : wallAt(anchors, mediaSec * 1000)
        return wall == null ? null : gameSec(rec, wall)
      }
      while (Date.now() < until) {
        let sample = await look()
        const first = readWeb(sample.dump)
        const shown = pictureSec(sample.mediaSec)
        if (
          first.seconds != null &&
          shown != null &&
          Math.abs(shown - first.seconds) > TOLERANCE_SEC + 0.5
        ) {
          // The label moves once a progress interval (250 ms), so a look
          // just as the picture jumps a closed gap finds it a step behind:
          // it is looked at again once that interval has passed.
          await pause(400)
          sample = await look()
          checks.note(
            `B at label ${first.label} with its picture at ${shown.toFixed(1)} s: looked again`,
            { label: readWeb(sample.dump).label }
          )
        }
        const read = readWeb(sample.dump)
        const now = Date.now()
        if (read.seconds != null && previous != null) {
          const ran = (now - previous.at) / 1000
          if (read.seconds - previous.label > ran + 3) jumped = true
        }
        if (read.seconds != null) previous = { label: read.seconds, at: now }
        if (read.notice == null && sample.mediaSec != null && sample.playing) {
          const wall = wallAt(anchors, sample.mediaSec * 1000)
          if (wall != null && read.seconds != null) {
            checks.check(
              'V9',
              Math.abs(gameSec(rec, wall) - read.seconds) <=
                TOLERANCE_SEC + 0.5,
              `B at label ${read.label}: its picture's SEI wall clock reads ${gameSec(rec, wall).toFixed(1)} s`
            )
            checks.check(
              'V9',
              !inside([[from, to]], wall, -1500),
              `B at label ${read.label}: no footage from inside the gap (T0 + ${sec(rec, wall).toFixed(1)} s)`
            )
          }
        }
        await pause(1000)
      }
      checks.note(`B through its gap at T0 + ${sec(rec, from)} s`, { jumped })
    }
  })
}

/** Every V check in Chrome, or the ones named. */
async function webChecks(
  ctx: HarnessContext,
  rec: Recording,
  checks: Checks,
  only?: string[]
): Promise<void> {
  const view = await webView(ctx, rec, checks)
  const all: Record<
    string,
    (v: WebView, r: Recording, c: Checks) => Promise<void>
  > = {
    V1: webV1,
    V2: webV2,
    V3: webV3,
    V4: webV4,
    V5: webV5,
    V6: webV6,
    V7: webV7,
    V8: webV8,
    V9: webV9
  }
  // The whole of it recorded: Chrome through the checks.
  await recorded(
    view.m,
    ctx,
    `angles-and-dropouts-${checks.name}`,
    checks,
    async () => {
      for (const [name, run] of Object.entries(all))
        if (only == null || only.includes(name)) await run(view, rec, checks)
    }
  )
}

// ---- the phone apps ----------------------------------------------------

/** The viewer's phone, signed in to the stack. */
async function viewerPhone(
  ctx: HarnessContext,
  rec: Recording
): Promise<{
  m: any
  open: (path: string) => Promise<void>
  land: (path: string) => Promise<number>
  read: () => Promise<ClockRead>
  revealed: () => Promise<HierarchyNode>
}> {
  const kind =
    ctx.surface === 'android-app' ? 'teamstation-android' : 'teamstation-ios'
  const appId = ctx.app(kind)
  // An iPhone left attached and idle through the recording has come back
  // with its session worn out (three phones on two nodes): clearState
  // refused with CoreDevice's "Failed to allocate RSD device" for minutes,
  // hierarchy reads of 7-33 s, its screen stream refused, while a fresh
  // attach of the same phone worked at once. So the viewer's iPhone gets a
  // new session for the checks.
  let m = ctx.attached('viewer')
  if (ctx.surface === 'ios-app') {
    await m.detach().catch(() => undefined)
    m = await ctx.reattach('viewer', { appId })
  }
  await clearSignInLimits(ctx)
  // Should clearState still be refused that way: the runner's preparation
  // cleared the app on this phone as the run began and nothing has run on
  // it since, so it is launched as it is.
  try {
    await launchAppFresh(m, { appId })
  } catch (error) {
    const said = error instanceof Error ? error.message : String(error)
    if (!said.includes('Failed to allocate RSD device')) throw error
    await launchAppFresh(m, { appId, clearState: false })
  }
  await serverKeptOnHubPhone(m, appId, rec.stack.origin)
  await ctx.signIn('viewer', m)
  /**
   * The controls brought up, the scrub line and label among them, on the
   * card or in the full-screen player a highlight opens: a press on the
   * middle of the top row of squares only shows them, whether they are
   * hidden or not (`gridZoneFor`'s `reveal`). A press lower on the left
   * would be the ten-second step back once they show. Hidden, the bar is
   * left out of Android's hierarchy (`no-hide-descendants`), its label too.
   * In the full screen the squares are on the block of videos, which the
   * hierarchy does not mark; a point above the block takes its top row, so
   * the press goes on the board's band, or a fifth down the screen.
   */
  const reveal = async (): Promise<void> => {
    const nodes = flattenTree((await m.hierarchy()) as HierarchyNode)
    const card = nodes.find(node => node.id === 'gameVideoZones')?.bounds
    if (card != null) {
      await m.tapOn({
        point: `${Math.round(card.x + card.width * 0.5)},${Math.round(card.y + card.height * 0.125)}`
      })
      await pause(300)
      return
    }
    const full = nodes.find(node => node.id === 'grid-touches')?.bounds
    if (full == null) return
    const board = nodes.find(node => node.id === 'scoreboard-overlay')?.bounds
    const y =
      board != null && board.y >= full.y
        ? board.y + board.height * 0.5
        : full.y + full.height * 0.2
    await m.tapOn({
      point: `${Math.round(full.x + full.width * 0.5)},${Math.round(y)}`
    })
    await pause(300)
  }
  /** The hierarchy right after the controls are brought up. */
  const revealed = async (): Promise<HierarchyNode> => {
    await reveal()
    return (await m.hierarchy()) as HierarchyNode
  }
  // Home first: the game page reads its link's moment once, as it opens,
  // so a second link to the game already on screen would move nothing.
  // Answers when the link was opened.
  const land = async (path: string): Promise<number> => {
    await m.tapOn({ text: '^Home$' }).catch(() => undefined)
    await pause(1500)
    await m.openLink({ link: appLink(path.replace(/^\//, '')) })
    return Date.now()
  }
  return {
    m,
    land,
    open: async path => {
      await land(path)
      await pause(1500)
      const tree = await m.hierarchy()
      if (JSON.stringify(tree).includes('"Open"'))
        await m.tapOn({ text: '^Open$' }).catch(() => undefined)
      await pause(3500)
    },
    read: async () => readPhone(await revealed()),
    revealed
  }
}

/**
 * Scrolls the game page until the row `id` sits clear of what floats over
 * the rows (the angle pills, which stick under the card once the page
 * scrolls, and the tab bar), by swipes on the page's lower half: a swipe
 * that starts on the card or the pills scrubs or slides them instead of the
 * page, and the list draws only the rows near the screen, so a row far down
 * is not in the hierarchy until the page nears it. A tap on a row under the
 * pills would choose an angle instead.
 */
async function scrollToRow(m: any, id: string): Promise<void> {
  const pills = new RegExp(`^(${ANGLE_A}|${ANGLE_B}|All angles)$`)
  for (let swipe = 0; swipe < 24; swipe++) {
    const nodes = flattenTree((await m.hierarchy()) as HierarchyNode)
    const screen = Math.max(
      0,
      ...nodes
        .filter(
          node =>
            node.bounds?.x === 0 &&
            node.bounds.y === 0 &&
            /Application|Window|FrameLayout|DecorView/.test(node.type ?? '')
        )
        .map(node => node.bounds!.height)
    )
    // The rows start below the pills where they float, else a fifth down.
    const top = Math.max(
      screen * 0.2,
      ...nodes
        .filter(
          node =>
            node.bounds != null &&
            node.bounds.y >= 0 &&
            node.bounds.y < screen &&
            pills.test((node.text ?? '').trim())
        )
        .map(node => node.bounds!.y + node.bounds!.height + 16)
    )
    const row = nodes.find(node => node.id === id)?.bounds
    if (row != null && row.y >= top && row.y + row.height <= screen * 0.72)
      return
    await m.swipe(
      row != null && row.y < top
        ? { start: '50%, 60%', end: '50%, 75%', duration: 800 }
        : { start: '50%, 75%', end: '50%, 50%', duration: 800 }
    )
    await pause(500)
  }
  throw new Error(`the game page never showed the row ${id} clear of the pills`)
}

/**
 * Scrolls the game page until the angle pill `name` sits clear of the
 * screen's bottom, where Android's navigation buttons are drawn over the
 * app: under the card, the pills reach the bottom edge when the game's
 * header takes an extra line (a game across midnight), and a tap on the
 * pill there is the system's Home button. The swipe is on the header, above
 * the card, so it scrolls the page and scrubs nothing.
 */
async function pillClear(m: any, name: string): Promise<void> {
  for (let swipe = 0; swipe < 4; swipe++) {
    const nodes = flattenTree((await m.hierarchy()) as HierarchyNode)
    const screen = Math.max(
      0,
      ...nodes
        .filter(
          node =>
            node.bounds?.x === 0 &&
            node.bounds.y === 0 &&
            /Application|Window|FrameLayout|DecorView/.test(node.type ?? '')
        )
        .map(node => node.bounds!.height)
    )
    const pill = nodes.find(node => (node.text ?? '').trim() === name)?.bounds
    if (pill == null || screen === 0) return
    if (pill.y + pill.height <= screen * 0.88) return
    await m.swipe({ start: '50%, 35%', end: '50%, 25%', duration: 800 })
    await pause(500)
  }
}

/** Every node of a hierarchy, depth first. */
function flattenTree(node: HierarchyNode | undefined): HierarchyNode[] {
  if (node == null) return []
  return [node, ...(node.children ?? []).flatMap(flattenTree)]
}

async function phoneChecks(
  ctx: HarnessContext,
  rec: Recording,
  checks: Checks
): Promise<void> {
  const phone = await viewerPhone(ctx, rec)
  const path = (query: string): string => gamePath(rec, query)
  const snap = async (name: string): Promise<void> => {
    writeFileSync(ctx.artifact(name), await phone.m.screenshot())
  }
  // The first checks recorded: the label across a link, a switch, the
  // opening and a hole (a phone records a few minutes at most).
  await recorded(
    phone.m,
    ctx,
    `angles-and-dropouts-${checks.name}`,
    checks,
    async () => {
      // First: a game opened with no link starts at its earliest picture;
      // once watched, the app opens it where the viewer left it.
      await checks.run('V2', async () => {
        await phone.open(path(''))
        const opened = await phone.read()
        checks.check(
          'V2',
          labelNear(opened, gameSec(rec, rec.a.startMs), 4),
          `no link: label ${opened.label} at A's first frame`
        )
      })
      await checks.run('V1', async () => {
        // The card plays on from the link's moment while the link opens and
        // the screen is read: the label may be on by that long.
        const linked = Date.now()
        await phone.open(path(`video=${rec.a.videoId}&gt=180`))
        const onA = await phone.read()
        const readSec = (Date.now() - linked) / 1000
        await snap('phone-v1-a.png')
        checks.check(
          'V1',
          labelNear(onA, 180, readSec),
          `gt=180 on ${ANGLE_A}: label ${onA.label}, read ${readSec.toFixed(1)} s after the link`
        )
        for (const to of [ANGLE_B, ANGLE_A]) {
          await pillClear(phone.m, to)
          const before = await phone.read()
          const asked = Date.now()
          await phone.m.tapOn({ text: `^${to}$` })
          await pause(2500)
          const after = await phone.read()
          checks.check(
            'V1',
            labelNear(
              after,
              before.seconds ?? NaN,
              (Date.now() - asked) / 1000
            ),
            `→ ${to}: label ${before.label} → ${after.label}`
          )
        }
      })
      await checks.run('V3', async () => {
        // A link just inside A's cut parks the card under the notice until
        // the cut ends, the label running on. A phone whose every read takes
        // seconds would read past it after the usual open, so it is read as
        // soon as the link lands, and again until the notice shows or the
        // cut is over; the notice is drawn whether the controls show or not.
        const landed = await phone.land(
          path(
            `video=${rec.a.videoId}&gt=${Math.round(gameSec(rec, at(rec, A_CUT.at + 4)))}`
          )
        )
        let read = readPhone(await phone.m.hierarchy())
        while (
          read.notice == null &&
          Date.now() - landed < (A_CUT.seconds - 4) * 1000
        ) {
          const tree = await phone.m.hierarchy()
          if (JSON.stringify(tree).includes('"Open"'))
            await phone.m.tapOn({ text: '^Open$' }).catch(() => undefined)
          read = readPhone(tree)
        }
        await snap('phone-v3-hole.png')
        checks.check(
          'V3',
          read.notice != null,
          `inside A's cut: notice "${read.notice ?? ''}"`
        )
      })
    }
  )
  await checks.run('V4', async () => {
    for (const angle of [rec.a, rec.b]) {
      for (const pitch of devicePitches(rec.plan.pitches)) {
        const wall = tapOf(rec, pitch) + 1000
        if (inside(angle.gaps, wall) || wall < angle.startMs) continue
        // A phone plays on for several seconds while its link opens and its
        // screen is read, and on an angle whose recording closed a gap the
        // label jumps past the gap when the picture reaches it. So the link
        // opens a little before the moment, and a read counts only when its
        // label falls between this tap + 1 s and the next tap; one that does
        // not moves the link by the difference and reads again.
        const fromSec = gameSec(rec, wall)
        const next = rec.plan.pitches.find(one => one.n === pitch.n + 1)
        const untilSec =
          next == null
            ? fromSec + SPEED_HOLD_SEC
            : gameSec(rec, tapOf(rec, next)) - TOLERANCE_SEC
        // A label is whole seconds, so up to one behind the picture: one of
        // the second tap + 1 s falls in is already after the tap.
        const between = (read: ClockRead): boolean =>
          read.seconds != null &&
          read.seconds >= Math.floor(fromSec) &&
          read.seconds <= untilSec
        let gt = Math.ceil(fromSec) - PHONE_READ_LAG_SEC
        let read: ClockRead | null = null
        for (let tries = 0; tries < 3; tries++) {
          await phone.open(path(`video=${angle.videoId}&gt=${gt}`))
          read = await phone.read()
          if (between(read) || read.seconds == null) break
          gt += Math.round(fromSec + 1 - read.seconds)
        }
        checks.check(
          'V4',
          read != null && between(read) && read.count === pitch.countAfter,
          `${angle.name}, pitch ${pitch.n} + 1 s (${fromSec.toFixed(1)} s): count ${read?.count ?? 'none'} at ${read?.label ?? 'no label'}, expected ${pitch.countAfter}`
        )
      }
    }
  })
  // The card and the grid on a phone have no ten-second control to press
  // (their skips are gestures maestro-d cannot place); V6 is Chrome's.
  checks.note('V6 on the phone: no ten-second control to press; not checked')
  await checks.run('V7', async () => {
    // Each angle's spans on its own card's scrub line, counted in the
    // hierarchy read right after the controls are brought up: they hide
    // again 2 s later, the strips with them, so a second read can come too
    // late. A read without the label missed them: they are brought up again.
    const spans = async (angle: Angle): Promise<number> => {
      await phone.open(path(`video=${angle.videoId}&gt=0`))
      let tree = ''
      for (let tries = 0; tries < 3; tries++) {
        tree = JSON.stringify(await phone.revealed())
        if (tree.includes('"gameClockLabel"')) break
      }
      return tree.split(`"trackStrip-${angle.videoId}"`).length - 1
    }
    const a = await spans(rec.a)
    const b = await spans(rec.b)
    // A phone's hierarchy may hold no strip at all: they are plain views
    // with no accessibility of their own, which iOS leaves out.
    if (a === 0 && b === 0) {
      checks.note(
        'V7 on the phone: its hierarchy holds no track strip; not checked'
      )
      return
    }
    checks.check('V7', a === 2, `A drawn as ${a} spans`)
    checks.check('V7', b === 3 || b === 4, `B drawn as ${b} spans`)
  })
  await checks.run('V5', async () => {
    const onB = await rec.stack.client.highlights(rec.b.videoId)
    const onA = await rec.stack.client.highlights(rec.a.videoId)
    const netCut = rec.b.gaps[1]
    const inNet = onA.highlights.find(
      one =>
        one.playWallMs != null &&
        one.playWallMs > netCut[0] &&
        one.playWallMs < netCut[1]
    )
    checks.check(
      'V5',
      inNet != null &&
        !onB.highlights.some(one => one.eventId === inNet.eventId),
      'B does not offer the play inside its network cut'
    )
    if (inNet?.startWallMs == null) return
    await phone.open(path(`video=${rec.a.videoId}`))
    const row = { id: `game-highlight-${inNet.eventId}` }
    await scrollToRow(phone.m, row.id)
    const tapped = Date.now()
    await phone.m.tapOn(row)
    await pause(3000)
    await snap('phone-v5-tapped.png')
    const read = await phone.read()
    // It plays on from its lead-in while the screen is read.
    checks.check(
      'V5',
      labelNear(
        read,
        gameSec(rec, inNet.startWallMs),
        (Date.now() - tapped) / 1000
      ),
      `the play inside B's network cut opens on A at ${read.label}, its lead-in ${gameSec(rec, inNet.startWallMs).toFixed(1)} s`
    )
  })
  await checks.run('V8', async () => {
    for (const pitch of devicePitches(rec.plan.pitches)) {
      const reading = readingOf(rec, pitch)
      if (reading == null) continue
      // The board holds a speed for SPEED_HOLD_SEC after its reading, and a
      // phone plays on for a few seconds while its link opens and its screen
      // is read. So the link opens a little before the reading, and a read
      // counts only when its label falls inside the hold; one that does not
      // moves the link by the difference and reads again.
      const readingSec = gameSec(rec, reading)
      // A label is whole seconds, so up to one behind the picture.
      const held = (read: ClockRead): boolean =>
        read.seconds != null &&
        read.seconds >= Math.ceil(readingSec) &&
        read.seconds <= readingSec + SPEED_HOLD_SEC - TOLERANCE_SEC
      let gt = Math.floor(readingSec) - PHONE_READ_LAG_SEC
      let read: ClockRead | null = null
      for (let tries = 0; tries < 3; tries++) {
        await phone.open(path(`video=${rec.a.videoId}&gt=${gt}`))
        read = await phone.read()
        if (held(read) || read.seconds == null) break
        gt += Math.round(readingSec + 2 - read.seconds)
      }
      checks.check(
        'V8',
        read != null && held(read) && read.speed === pitch.speed,
        `pitch ${pitch.n} (reading at ${readingSec.toFixed(1)} s): ${read?.speed ?? 'no'} mph at ${read?.label ?? 'no label'}, expected ${pitch.speed}`
      )
    }
  })
  await checks.run('V9', async () => {
    for (const [from, to] of rec.b.gaps) {
      await phone.open(
        path(`video=${rec.b.videoId}&gt=${Math.round(gameSec(rec, from) - 4)}`)
      )
      const end = Date.now() + (to - from) + 10_000
      let shown = false
      while (Date.now() < end) {
        const read = await phone.read()
        if (read.notice != null) shown = true
        if (read.seconds != null && read.notice == null) {
          const wall = rec.zeroMs + read.seconds * 1000
          checks.check(
            'V9',
            !inside([[from, to]], wall, -1500) || read.notice != null,
            `B at ${read.label}: no footage inside the gap`
          )
        }
        await pause(1500)
      }
      checks.note(
        `B through its gap at T0 + ${sec(rec, from)} s on the phone`,
        { notice: shown }
      )
    }
  })
}

// ---- the TV ------------------------------------------------------------

async function tvChecks(
  ctx: HarnessContext,
  rec: Recording,
  checks: Checks
): Promise<void> {
  const { remote, capture, device } = tvKit(ctx)
  await signInTv(remote, {
    stack: {
      api: rec.stack.api,
      serverLog: '',
      resetLimits: async () => undefined
    },
    ownerToken: rec.stack.token
  })
  const elements = async (steps: string[] = []): Promise<TvElement[]> =>
    parseTvDump(await remote([...steps, 'dump']))
  /**
   * The label as the TV's picture shows it. It hides two seconds after a
   * press, sooner than a hierarchy read comes back, so it is read off
   * Mason's picture of the screen taken right after the press; `name`
   * keeps that picture.
   */
  const look = async (
    name = 'tv-look.png'
  ): Promise<{ label: string | null; seconds: number | null }> => {
    const picture = await capture()
    const png = ctx.artifact(name)
    writeFileSync(png, picture)
    const label = readTvPicture(
      png,
      pngSize(picture),
      ctx.artifact('tv-look-cut.png')
    )
    return { label, seconds: labelSeconds(label) }
  }
  /**
   * `steps` ten-second presses (none: a press right and back, which brings
   * the label up and leaves the moment), then the label off the picture and
   * the board and the notice off the hierarchy. A picture that missed the
   * label is taken again after another press right and back.
   */
  const press = async (steps: number, name?: string): Promise<ClockRead> => {
    await remote(
      steps === 0
        ? ['right', 'left']
        : Array.from({ length: Math.abs(steps) }, () =>
            steps > 0 ? 'right' : 'left'
          )
    )
    let shown = await look(name)
    for (let tries = 0; shown.seconds == null && tries < 2; tries++) {
      await remote(['right', 'left'])
      shown = await look(name)
    }
    const read = readTv(await remote(['dump']))
    return { ...read, label: shown.label, seconds: shown.seconds }
  }
  /** The angle shown alone: the tile as wide as the screen, by its camera. */
  const enlarged = async (): Promise<string | null> => {
    const tiles = (await elements()).filter(
      one => /^tv-angle-\d+$/.test(one.identifier ?? '') && one.bounds != null
    )
    const wide = tiles.sort((a, b) => b.bounds!.width - a.bounds!.width)[0]
    return wide == null || wide.bounds!.width < 1500
      ? null
      : (wide.label ?? null)
  }
  /**
   * In the grid, a swipe on the remote's touch surface moves the focus to
   * the next tile; a press is the transport's ten-second step there
   * (TvPlayer hands clicks to the transport while an angle holds the focus).
   * Mason swipes a physical TV through its Companion pairing; where it
   * cannot, the press is tried, which only steps.
   */
  const overTo = async (key: 'right' | 'left'): Promise<boolean> => {
    try {
      await ((await device()) as any).swipe({
        direction: key.toUpperCase(),
        duration: 100
      })
      await pause(1000)
      return true
    } catch (error) {
      checks.note(
        'tv: the remote could not swipe; pressed instead',
        String(error)
      )
      await remote([key])
      return false
    }
  }
  await openTvPlayer(device, elements, remote)
  // Paused, and the angle that holds the focus (the grid's first tile)
  // shown alone: a press left or right is then only a ten-second step.
  await remote(['playpause', 'select', 'wait:2'])
  const first = await enlarged()
  if (first == null)
    throw new Error('tv: a select in the grid showed no angle alone')
  if (first !== `Camera ${ANGLE_A}`) {
    // A is the right-hand tile: back to the grid, over to it, enlarged.
    await remote(['menu', 'wait:1'])
    await overTo('right')
    await remote(['select', 'wait:2'])
  }
  checks.note('the TV shows one angle alone', await enlarged())
  // The window opens at the earliest picture: enough presses left reach it.
  const opened = await press(-4, 'tv-v2-open.png')
  checks.check(
    'V2',
    labelNear(opened, gameSec(rec, rec.a.startMs), 1),
    `the window's start: label ${opened.label} at A's first picture`
  )
  let label = opened.seconds ?? Math.round(gameSec(rec, rec.a.startMs))
  const moveTo = async (seconds: number, name?: string): Promise<ClockRead> => {
    const steps = Math.round((seconds - label) / 10)
    const read = await press(steps, name)
    checks.check(
      'V6',
      labelNear(read, label + steps * 10, 0.5),
      `${steps} ten-second steps: ${label} → ${read.label}`
    )
    label = read.seconds ?? label + steps * 10
    return read
  }
  /**
   * The other angle alone: Menu back to the grid, over to its tile, select.
   * The label stays, but for the ten-second step a press over makes.
   */
  const switchTo = async (
    angle: string,
    key: 'right' | 'left',
    name: string
  ): Promise<boolean> => {
    await remote(['menu', 'wait:1'])
    const swiped = await overTo(key)
    await remote(['select', 'wait:2'])
    const shown = await enlarged()
    const read = await press(0, name)
    const step = key === 'right' ? 10 : -10
    // Without a swipe the grid's focus cannot leave the tile it is on: the
    // switch is then Mason's gap, not the app's, and is not checked.
    if (!swiped && shown !== `Camera ${angle}`) {
      checks.note(
        `V1 on the TV: the switch to ${angle} is not checked: Mason cannot swipe this TV's remote, and a press in the grid is a ten-second step`,
        { shown, label: read.label }
      )
      label = read.seconds ?? label
      return false
    }
    checks.check(
      'V1',
      shown === `Camera ${angle}` &&
        (labelNear(read, label, 0) || labelNear(read, label + step, 0)),
      `→ ${shown ?? 'no angle alone'}: label ${label} → ${read.label} (a press over would step ${step} s)`
    )
    label = read.seconds ?? label
    return shown === `Camera ${angle}`
  }
  await checks.run('V1', async () => {
    const onA = await moveTo(180, 'tv-label-after.png')
    checks.check('V1', labelNear(onA, 180, 1), `0:03:00 on A: ${onA.label}`)
    if (!(await switchTo(ANGLE_B, 'right', 'tv-v1-b.png'))) return
    const onB = await moveTo(180)
    checks.check('V1', labelNear(onB, 180, 1), `0:03:00 on B: ${onB.label}`)
    await switchTo(ANGLE_A, 'left', 'tv-v1-a.png')
    const backOnA = await moveTo(180)
    checks.check(
      'V1',
      labelNear(backOnA, 180, 1),
      `0:03:00 on A again: ${backOnA.label}`
    )
  })
  await checks.run('V3', async () => {
    const read = await moveTo(
      Math.round(gameSec(rec, at(rec, A_CUT.at + 10)) / 10) * 10,
      'tv-v3-hole.png'
    )
    checks.check(
      'V3',
      read.notice != null && read.seconds != null,
      `inside A's cut: label ${read.label}, "${read.notice ?? ''}"`
    )
  })
  await checks.run('V4', async () => {
    for (const pitch of devicePitches(rec.plan.pitches)) {
      const next = rec.plan.pitches.find(one => one.n === pitch.n + 1)
      const lo = Math.ceil(gameSec(rec, tapOf(rec, pitch) + 1000) / 10) * 10
      const hi = next == null ? lo : gameSec(rec, tapOf(rec, next) - 1000)
      if (lo > hi) {
        checks.note(
          `V4: no ten-second step between pitch ${pitch.n}'s tap and the next`
        )
        continue
      }
      const read = await moveTo(lo)
      checks.check(
        'V4',
        read.count === pitch.countAfter,
        `pitch ${pitch.n} at ${read.label}: count ${read.count}, expected ${pitch.countAfter}`
      )
    }
  })
  await checks.run('V8', async () => {
    for (const pitch of rec.plan.pitches) {
      const reading = readingOf(rec, pitch)
      if (reading == null) continue
      const lo = Math.ceil(gameSec(rec, reading + 500) / 10) * 10
      if (lo > gameSec(rec, reading + 4500)) continue
      const read = await moveTo(lo)
      checks.check(
        'V8',
        read.speed === pitch.speed,
        `pitch ${pitch.n} at ${read.label}: ${read.speed ?? 'no'} mph, expected ${pitch.speed}`
      )
    }
  })
  await checks.run('V9', async () => {
    for (const [from] of rec.b.gaps) {
      const read = await moveTo(Math.round(gameSec(rec, from + 8000) / 10) * 10)
      checks.note(`B's gap at T0 + ${sec(rec, from)} s on the TV`, {
        label: read.label,
        notice: read.notice
      })
    }
  })
}

/**
 * The TV's player on the stack's one recorded game. Mason's TV hierarchy
 * marks no focus, so the way there is counted from a known screen: a fresh
 * launch puts the focus on the home's hero, whose Watch Game a select opens;
 * failing that, Menu back to the home and presses up to its top first.
 */
async function openTvPlayer(
  device: TvKit['device'],
  elements: (steps?: string[]) => Promise<TvElement[]>,
  remote: TvRemote
): Promise<void> {
  const m = await device()
  await m.stopApp({ appId: TV_APP })
  await m.launchApp({ appId: TV_APP, stopApp: false })
  const shows = async (
    found: (one: TvElement) => boolean,
    looks: number
  ): Promise<boolean> => {
    for (let i = 0; i < looks; i++)
      if ((await elements(['wait:1'])).some(found)) return true
    return false
  }
  const watch = (one: TvElement): boolean => one.identifier === 'tv-watch-game'
  const tiles = (one: TvElement): boolean =>
    one.identifier?.startsWith('tv-angle-') === true
  if (!(await shows(watch, 8)))
    throw new Error('the TV home offers no game to watch')
  for (const steps of [
    ['select'],
    ['menu', 'wait:2', 'up', 'up', 'up', 'select']
  ]) {
    await remote(steps)
    if (await shows(tiles, 6)) return
  }
  throw new Error('tv: Watch Game did not open the player')
}

// ---- the scenarios -----------------------------------------------------

function scenario(
  name: string,
  phone: boolean,
  view: (ctx: HarnessContext, rec: Recording, checks: Checks) => Promise<void>
): (ctx: HarnessContext) => Promise<void> {
  return async ctx => {
    const checks = new Checks(name)
    try {
      const rec = await record(ctx, phone, checks)
      await view(ctx, rec, checks)
    } finally {
      writeLog(ctx, `angles-and-dropouts-${name}`, checks)
    }
    done(checks)
  }
}

/** Game L scored live and posted into game I through import v1: the two compared. */
async function importParity(ctx: HarnessContext): Promise<void> {
  const checks = new Checks('import-parity')
  try {
    const rec = await record(ctx, false, checks)
    const [, gameI] = rec.games
    const { stack } = rec
    const sql = stackSql(ctx)
    const imported = await importAsV1(
      {
        sql,
        call: async (method, path, body) => {
          const response = await fetch(`${stack.origin}${path}`, {
            method,
            headers: {
              authorization: `Bearer ${stack.token}`,
              ...(body === undefined
                ? {}
                : { 'content-type': 'application/json' })
            },
            ...(body === undefined ? {} : { body: JSON.stringify(body) })
          })
          const text = await response.text()
          return {
            status: response.status,
            json: text === '' ? null : JSON.parse(text)
          }
        },
        copyMedia: async (videoId, toVideoId) => {
          await stack.media.copyVideo({ videoId, toVideoId })
        }
      },
      {
        from: rec.gameId,
        to: gameI,
        setup: rec.setup,
        teams: {
          away: {
            id: rec.setup.players[rec.setup.sides.away.players[0]].teamId
          },
          home: {
            id: rec.setup.players[rec.setup.sides.home.players[0]].teamId
          }
        },
        importedFrom: { system: 'teamstationE2e', eventId: rec.gameId }
      }
    )
    checks.check(
      'E11',
      imported.put.status === 200,
      `PUT answered ${imported.put.status}${imported.put.status === 200 ? '' : `: ${JSON.stringify(imported.put.json).slice(0, 500)}`}`
    )
    checks.note('imported', {
      plays: imported.body.plays.length,
      logRows: imported.logRows,
      recordings: imported.recordings
    })
    const fromMs = rec.t0 - 60_000
    /**
     * A read as compared: the games' and rows' own ids left out, and two
     * things that are the posting's, not the game's: a read's `version` and
     * `builtAt` (when it was written) and a play's `halfOuts`, which a live post marks
     * on the last play it sends and the import's one post only on each
     * half's last (as `importV1.integration.test.ts` compares them).
     */
    const strip = (value: unknown): string =>
      JSON.stringify(value, (key, item: unknown) =>
        [
          'gameId',
          'gamePk',
          'id',
          'eventId',
          'videoId',
          'stillUrl',
          'version',
          'builtAt',
          'halfOuts'
        ].includes(key)
          ? undefined
          : typeof item === 'string'
            ? item.replace(rec.gameId, '<game>').replace(gameI, '<game>')
            : item
      )
    const same = async (
      what: string,
      read: (gameId: string) => Promise<unknown>
    ): Promise<void> => {
      const [l, i] = await Promise.all([read(rec.gameId), read(gameI)])
      const a = strip(l)
      const b = strip(i)
      checks.check(
        'E11',
        a === b,
        `${what}: ${a === b ? 'identical' : 'differ'}`
      )
      if (a === b) return
      let first = 0
      while (first < a.length && a[first] === b[first]) first++
      const from = Math.max(0, first - 300)
      checks.note(`${what} differ at ${first}`, {
        live: a.slice(from, first + 500),
        imported: b.slice(from, first + 500)
      })
    }
    await same(
      'the scoreboard timelines',
      async id => (await stack.client.scoreboardTimeline(id, { fromMs })).steps
    )
    await same('the box scores', async id => await stack.client.boxScore(id))
    await same('the stats', async id => await stack.client.gameStatistics(id))
    const highlightsOf = async (gameId: string): Promise<unknown> => {
      const videos = (await stack.client.game(gameId)).videos
        .filter(one => one.status === 'ready')
        .sort((x, y) => String(x.title).localeCompare(String(y.title)))
      return await Promise.all(
        videos.map(async video =>
          (await stack.client.highlights(video.id)).highlights.map(one => [
            one.atBatIndex,
            one.title,
            one.eventType,
            one.startWallMs,
            one.playWallMs,
            one.endWallMs
          ])
        )
      )
    }
    await same('the highlights by wall time', highlightsOf)
    await same(
      'the stored plays the replay draws',
      async id => (await stack.client.gameEvents(id)).plays
    )
    const games = await sql(
      'select id, status, away_score, home_score, start_at, home_team_id, away_team_id, division_id, "scoringOwner", imported_from from games where id = any($1)',
      [[rec.gameId, gameI]]
    )
    const row = (id: string): Record<string, unknown> =>
      games.rows.find(one => one.id === id) ?? {}
    const { id: _l, imported_from: fromL, ...live } = row(rec.gameId)
    const { id: _i, imported_from: fromI, ...posted } = row(gameI)
    checks.check(
      'E11',
      JSON.stringify(live) === JSON.stringify(posted),
      `the games' rows alike but imported_from: ${JSON.stringify(live)} / ${JSON.stringify(posted)}`
    )
    checks.check(
      'E11',
      fromL == null && fromI != null,
      `imported_from: live ${JSON.stringify(fromL)}, imported ${JSON.stringify(fromI)}`
    )
    writeFileSync(
      ctx.artifact('import-parity.log'),
      checks.list
        .map(one => `${one.ok ? 'ok  ' : 'FAIL'}  ${one.v}  ${one.what}`)
        .join('\n') + '\n'
    )

    // Chrome on game I: V4 and V8 on its copies of the recordings.
    const copyOf = (videoId: string): string =>
      imported.recordings.find(one => one.from === videoId)?.to ?? videoId
    const onI: Recording = {
      ...rec,
      gameId: gameI,
      a: { ...rec.a, videoId: copyOf(rec.a.videoId) },
      b: { ...rec.b, videoId: copyOf(rec.b.videoId) }
    }
    await webChecks(ctx, onI, checks, ['V4', 'V8'])
  } finally {
    writeLog(ctx, 'angles-and-dropouts-import-parity', checks)
  }
  done(checks)
}

const PUBLISHER = {
  role: 'publisherB',
  // Its upload is cut and slowed on the test traffic shaper.
  needs: ['android-phone', 'network-shaping'],
  simulator: 'never' as const
}
/**
 * The TV. Its checks read the board and the notice off its hierarchy
 * (`tv-scoreboard`, the notice) and the scrub line's label off Mason's
 * picture of its screen (`masonTvCapture`, read by OCR), since the label
 * hides two seconds after a press, sooner than a hierarchy read comes back.
 * That picture is the screen's, not the video `tv-picture` names, which no
 * TV on the mesh lists; a TV Mason gives no picture of blocks
 * `mason-gap:tv-picture`.
 */
const TV = {
  role: 'tv',
  needs: ['apple-tv'],
  simulator: 'never' as const
}
const IOS_VIEWER = {
  role: 'viewer',
  needs: ['ios-phone'],
  simulator: 'never' as const
}
const ANDROID_VIEWER = {
  role: 'viewer',
  needs: ['android-phone'],
  simulator: 'never' as const
}
/** Chrome plays the stack's HEVC. */
const CHROME = { role: 'browser', needs: ['video'], codecs: ['hevc'] }

export default defineHarness({
  id: 'playback/game-clock/angles-and-dropouts',
  title:
    'One game clock across angles that start late, drop out and come back, with every pitch, play and reading at its known time on every angle and platform',
  kind: 'e2e',
  covers: [
    'src/app/player/**',
    'src/app/tv/**',
    'src/app/screens/GameScreen.tsx',
    'src/server/media/wallTimeline.ts',
    'src/server/highlights.ts',
    'src/server/import/v1/**',
    'src/server/events/radarSpeeds.ts',
    'src/server/live/**',
    'e2e/rigs/scoring/pitchSchedule.ts',
    'e2e/rigs/scoring/importV1.ts',
    'e2e/rigs/playback/gameClockReader.ts',
    'e2e/rigs/streaming/phonePublisher.ts'
  ],
  stack: 'isolated',
  fixtures: ['scoring-game'],
  exclusive: true,
  // Every surface a scenario runs on; each scenario's own are below.
  surfaces: {
    'web-chromium': { devices: [PUBLISHER, TV], browser: CHROME },
    'ios-app': { devices: [PUBLISHER, IOS_VIEWER] },
    'android-app': { devices: [PUBLISHER, ANDROID_VIEWER] }
  },
  ownSurfaces: {
    'synthetic-web': { 'web-chromium': { devices: [], browser: CHROME } },
    'import-parity': { 'web-chromium': { devices: [], browser: CHROME } },
    web: { 'web-chromium': { devices: [PUBLISHER], browser: CHROME } },
    'ios-app': { 'ios-app': { devices: [PUBLISHER, IOS_VIEWER] } },
    'android-app': { 'android-app': { devices: [PUBLISHER, ANDROID_VIEWER] } },
    tvos: { 'web-chromium': { devices: [PUBLISHER, TV], browser: CHROME } }
  },
  // The publishing phone streams to the stack's RTMP ingest, open to the
  // bench's address alone.
  services: ['rtmp-bench'],
  apps: ['teamstation-ios', 'teamstation-android', 'teamstation-tvos'],
  secrets: [],
  costUsd: 0,
  minutes: 40,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'synthetic-web': scenario(
      'synthetic-web',
      false,
      async (ctx, rec, checks) => {
        await webChecks(ctx, rec, checks)
      }
    ),
    'import-parity': importParity,
    web: scenario('web', true, async (ctx, rec, checks) => {
      await webChecks(ctx, rec, checks)
    }),
    'ios-app': scenario('ios-app', true, phoneChecks),
    'android-app': scenario('android-app', true, phoneChecks),
    tvos: scenario('tvos', true, tvChecks)
  }
})
