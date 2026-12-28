import { writeFileSync } from 'node:fs'

import type { HarnessContext } from '../../core/spec'
import { type RecordableDevice, recordScreen } from '../../core/video'
import type { PlaylistRow } from '../../faults/playlistRecord'
import { stackControl } from '../media/stackSpace'
import type { TileClock } from './clockReader'
import {
  type Cut,
  describeVerdict,
  FULL_GRACE_MS,
  judgeDeltas,
  newestFootageMs,
  playlistRows,
  recordLog
} from './deltaPlaylist'
import { tvClocks } from './surfaces/tv'
import {
  type Look,
  type LookTile,
  medianMs,
  spreadMs,
  type TargetedSession,
  type TargetedSetup,
  tileMoments,
  waitFor,
  type Watcher
} from './targeted'
import { describeLook, MIN, untilMoving } from './targetedScenarios'

/**
 * The delta playlist scenarios' steps
 * (`e2e/tests/playback/live-origin/delta-playlist*.e2e.ts`): players on a
 * live grid of four labelled cameras, whose burned-in clocks say which moment
 * each tile shows, while the stack's fault server records what every reload
 * of their playlists asked for and got.
 */

/** The four cameras; the one that is cut is the second. */
export const DELTA_CAMERAS = ['SynthA', 'SynthB', 'SynthC', 'SynthD']
export const CUT_CAMERA = 'SynthB'

/** How far apart the tiles' moments may be. */
export const ALIGNED_MS = 1000
/** How far a tile sits behind its newest footage (`LIVE_DELAY_SEC`), and the slack. */
const BEHIND_MS = 45_000
const BEHIND_SLACK_MS = 15_000
/** How long the grid is watched live: well past the two-minute boundary. */
const WATCH_MS = 10 * MIN
const CUT_SEC = 45
/** From the cut camera's return until its hole has passed the boundary. */
const PAST_CUT_MS = 3 * MIN
/** How long the tiles have to come back into step. */
const SETTLE_MS = MIN

/** What the steps reach outside the session. */
export interface DeltaKit {
  /** The playlist record's rows since a moment. */
  rows: (sinceMs: number) => Promise<PlaylistRow[]>
  /** The end of a video's newest footage, from a playlist that asks for no delta. */
  newestMs: (
    session: TargetedSession,
    videoId: string
  ) => Promise<number | null>
  /** Records the watcher's screen around `action`, as `<name>.mp4`. */
  film: (
    watcher: Watcher,
    name: string,
    action: () => Promise<void>
  ) => Promise<void>
  /** Keeps a picture as `<name>.png`. */
  keepPicture: (name: string, png: Uint8Array) => void
}

export function deltaKit(
  ctx: HarnessContext,
  fetchFn: typeof fetch = fetch
): DeltaKit {
  const control = stackControl(ctx)
  return {
    rows: async sinceMs => await playlistRows(control, sinceMs),
    newestMs: async (session, videoId) => {
      const answer = await fetchFn(
        `${session.world.handle.api}/videos/${videoId}/playback`,
        { headers: { authorization: `Bearer ${session.world.ownerToken}` } }
      )
      const { url } = (await answer.json()) as { url?: string }
      if (url == null) return null
      return newestFootageMs(await (await fetchFn(url)).text())
    },
    film: async (watcher, name, action) => {
      await recordScreen(
        watcher.device as unknown as RecordableDevice,
        ctx.runDir,
        name,
        action
      )
    },
    keepPicture: (name, png) => {
      writeFileSync(ctx.artifact(`${name}.png`), png)
    }
  }
}

function stamp(ms: number): string {
  return new Date(ms).toISOString().slice(11, 23)
}

/** The moments as a log and a step name them. */
export function describeMoments(moments: Map<string, number>): string {
  if (moments.size === 0) return 'no tile clock read'
  const spread = spreadMs(moments.values())
  return `${[...moments].map(([angle, at]) => `${angle} ${stamp(at)}`).join(', ')}${spread == null ? '' : `; spread ${spread} ms`}`
}

/**
 * The moment each tile shows, all from one instant: Chrome's from its videos'
 * current frames, the TV's from one picture. `nearMs` is when the footage may
 * latest be from, which tells one loop of the cameras' clocks from another.
 */
async function readMoments(
  session: TargetedSession,
  watcher: Watcher,
  nearMs: number
): Promise<Map<string, number>> {
  let clocks: TileClock[] = []
  try {
    clocks =
      watcher.tv?.picture == null
        ? ((await watcher.surface.readClocks?.()) ?? [])
        : tvClocks(await watcher.tv.dump(), await watcher.tv.picture())
  } catch {
    // No picture is clocks unread, which the step says.
  }
  return tileMoments(clocks, nearMs, session.clockBase)
}

function inStep(moments: Map<string, number>): boolean {
  const spread = spreadMs(moments.values())
  return (
    moments.size === DELTA_CAMERAS.length &&
    spread != null &&
    spread <= ALIGNED_MS
  )
}

/**
 * Reads the four clocks until they agree and `at` holds of their median, and
 * records it as `step`: blocked when they could not all be read, since the
 * picture then says nothing of how far apart they are.
 */
async function checkInStep(
  session: TargetedSession,
  watcher: Watcher,
  step: string,
  where: string,
  options: {
    log: string[]
    timeoutMs?: number
    nearMs?: number
    at?: (medianMs: number) => boolean
  }
): Promise<Map<string, number>> {
  // The last reading, and the last one that showed all four where they were
  // wanted: a view that plays on leaves that place again.
  let last = new Map<string, number>()
  let there: Map<string, number> | undefined
  const { ok } = await waitFor(
    async () => {
      last = await readMoments(
        session,
        watcher,
        options.nearMs ?? session.now()
      )
      const median = medianMs(last.values())
      if (
        last.size === DELTA_CAMERAS.length &&
        median != null &&
        (options.at?.(median) ?? true)
      )
        there = last
      return { ok: there === last && inStep(last), value: null }
    },
    {
      timeoutMs: options.timeoutMs ?? SETTLE_MS,
      everyMs: 2000,
      sleep: session.sleep,
      now: session.now
    }
  )
  const moments = there ?? last
  const observed = describeMoments(moments)
  options.log.push(`${stamp(session.now())} ${step}: ${observed}`)
  const expected = `${where}, the four clocks agree within ${ALIGNED_MS / 1000} s`
  if (there == null)
    await session.record.step(
      watcher,
      step,
      expected,
      `the four clocks were not read there: ${observed}`,
      'blocked'
    )
  else await session.record.check(watcher, step, expected, observed, ok)
  return moments
}

/** Records how far each tile is behind its camera's newest footage. */
async function checkBehind(
  session: TargetedSession,
  watcher: Watcher,
  kit: DeltaKit,
  step: string,
  log: string[]
): Promise<void> {
  let newest = new Map<string, number | null>()
  let moments = new Map<string, number>()
  // A frame caught while its clock turns over reads as none: look again.
  for (let look = 0; look < 3 && moments.size < DELTA_CAMERAS.length; look++) {
    newest = new Map()
    for (const { label, videoId } of session.world.world.streams)
      newest.set(label, await kit.newestMs(session, videoId))
    moments = await readMoments(session, watcher, session.now())
  }
  const behind = [...moments].map(([label, at]) => ({
    label,
    ms: (newest.get(label) ?? NaN) - at
  }))
  const observed = behind
    .map(({ label, ms }) => `${label} ${(ms / 1000).toFixed(1)} s`)
    .join(', ')
  log.push(`${stamp(session.now())} ${step}: behind newest ${observed}`)
  const expected = `each tile is ${BEHIND_MS / 1000} s behind its newest footage, give or take ${BEHIND_SLACK_MS / 1000} s`
  if (behind.length < DELTA_CAMERAS.length)
    await session.record.step(
      watcher,
      step,
      expected,
      `only ${behind.length} clocks read: ${observed}`,
      'blocked'
    )
  else
    await session.record.check(
      watcher,
      step,
      expected,
      observed,
      behind.every(({ ms }) => Math.abs(ms - BEHIND_MS) <= BEHIND_SLACK_MS)
    )
}

async function checkMoving(
  session: TargetedSession,
  watcher: Watcher,
  step: string,
  where: string
): Promise<Look> {
  const { ok, value } = await untilMoving(session, watcher, SETTLE_MS)
  await session.record.check(
    watcher,
    step,
    `${where}, all four pictures move and none shows a notice`,
    describeLook(value),
    ok &&
      value.tiles?.length === DELTA_CAMERAS.length &&
      value.tiles.every(tile => tile.notice == null)
  )
  return value
}

/**
 * Judges each camera's reloads by one player since `sinceMs`, writes the
 * record and the clocks read as `<name>.log`, and records a step a camera.
 * A player that need not ask is only judged where it did.
 */
async function checkRecord(
  session: TargetedSession,
  watcher: Watcher,
  kit: DeltaKit,
  options: {
    name: string
    player: PlaylistRow['player']
    sinceMs: number
    log: string[]
    cut?: Cut
    mayNotAsk?: boolean
  }
): Promise<void> {
  const cameras = session.world.world.streams
  const rows = (await kit.rows(options.sinceMs)).filter(
    row => row.player === options.player
  )
  const verdicts = new Map(
    cameras.map(({ label, videoId }) => [
      label,
      judgeDeltas(
        rows.filter(row => row.video === videoId),
        label === CUT_CAMERA ? options.cut : undefined
      )
    ])
  )
  const described = new Map(
    [...verdicts].map(([label, verdict]) => [label, describeVerdict(verdict)])
  )
  session.writeArtifact(
    `${options.name}.log`,
    `${[...options.log, ''].join('\n')}${recordLog({ sinceMs: options.sinceMs, rows, cameras, verdicts: described })}`
  )
  for (const [label, verdict] of verdicts) {
    const neverAsked = verdict.requests > 0 && verdict.asked === 0
    await session.record.check(
      { role: watcher.role },
      `deltas-${label}`,
      `${options.mayNotAsk === true ? 'if it asks for deltas, ' : 'it asks for deltas, and '}from ${FULL_GRACE_MS / 1000} s after the first request it gets one each time`,
      described.get(label)!,
      verdict.problem == null || (options.mayNotAsk === true && neverAsked)
    )
  }
}

/** Runs `body` for the scenario's one watcher; a join that failed has its own step. */
async function withWatcher(
  session: TargetedSession,
  body: (watcher: Watcher) => Promise<void>
): Promise<void> {
  const [watcher] = session.watchers
  if (watcher != null) await body(watcher)
}

const HEAP_SCRIPT =
  'JSON.stringify(performance.memory ? performance.memory.usedJSHeapSize : null)'

export const WEB_SETUP: TargetedSetup = {
  synthetic: DELTA_CAMERAS,
  watchers: ['chrome'],
  leadMs: MIN
}

/**
 * Chrome on the live grid for ten minutes, then back to the first footage and
 * to live again, all on deltas.
 */
export async function webGrid(
  session: TargetedSession,
  kit: DeltaKit
): Promise<void> {
  await withWatcher(session, async watcher => {
    const log: string[] = []
    const endMs = session.now() + WATCH_MS
    while (session.now() < endMs) {
      await checkMoving(session, watcher, 'live-moving', 'live')
      await checkInStep(session, watcher, 'live-in-step', 'live', { log })
      await checkBehind(session, watcher, kit, 'live-behind', log)
      // Chrome rounds this figure and the page's other work moves it: a
      // reading for the log, never a gate.
      log.push(
        `${stamp(session.now())} page heap (coarse) ${String(await watcher.evaluate?.(HEAP_SCRIPT))} bytes`
      )
      await session.sleep(MIN)
    }
    if (watcher.screenshot != null)
      kit.keepPicture('web-grid-live', await watcher.screenshot())
    await kit.film(watcher, 'web-grid-scrub-to-start', async () => {
      await watcher.surface.scrub(0)
      await checkMoving(session, watcher, 'start-moving', 'at the start')
      // The cameras start a few seconds apart, so the first footage all four
      // have is a little into the first one's.
      const nearMs = session.takeStartMs + 3 * MIN
      await checkInStep(session, watcher, 'start-in-step', 'at the start', {
        log,
        nearMs,
        at: median => median <= session.takeStartMs + 2 * MIN
      })
      const { bar } = await watcher.surface.probe()
      await session.record.check(
        { role: watcher.role },
        'start-on-the-bar',
        'the bar is in its first fifth',
        String(bar),
        bar != null && bar <= 0.2
      )
      await session.sleep(30_000)
      await checkMoving(session, watcher, 'start-plays-on', '30 s on')
      await watcher.surface.jumpToPresent()
      await checkMoving(session, watcher, 'live-again-moving', 'back at live')
      await checkInStep(
        session,
        watcher,
        'live-again-in-step',
        'back at live',
        { log }
      )
    })
    await checkBehind(session, watcher, kit, 'live-again-behind', log)
    await checkRecord(session, watcher, kit, {
      name: 'web-grid-deltas',
      player: 'chrome',
      sinceMs: session.takeStartMs,
      log
    })
  })
}

/** A minute live, then CUT_CAMERA gone for CUT_SEC; when it went and came back. */
async function cutOnce(
  session: TargetedSession,
  watcher: Watcher,
  log: string[]
): Promise<Cut> {
  await session.sleep(MIN)
  await checkInStep(
    session,
    watcher,
    'before-in-step',
    'live, before the cut',
    {
      log
    }
  )
  const fromMs = session.now()
  await session.publishers.get(CUT_CAMERA)!.cut(CUT_SEC)
  const cut = { fromMs, backMs: session.now() }
  log.push(
    `${CUT_CAMERA} was cut from ${stamp(fromMs)} to ${stamp(cut.backMs)}`
  )
  return cut
}

/**
 * The other cameras through the cut and until its hole has left the listed
 * part of the playlist. The cut tile itself is not judged here.
 */
async function othersPlayOn(
  session: TargetedSession,
  watcher: Watcher,
  cut: Cut
): Promise<void> {
  while (session.now() < cut.backMs + PAST_CUT_MS) {
    const { ok, value } = await waitFor(
      async () => {
        const look = await session.look(watcher)
        return {
          ok:
            othersOf(look).filter(tile => tile.advancing === true).length === 3,
          value: look
        }
      },
      {
        timeoutMs: 15_000,
        everyMs: 3000,
        sleep: session.sleep,
        now: session.now
      }
    )
    const others = othersOf(value)
    // Without a picture of the TV its tiles are up, but nothing says they move.
    const untold =
      others.length === 3 &&
      others.some(tile => tile.advancing == null) &&
      others.every(tile => tile.advancing !== false)
    await session.record.step(
      watcher,
      'others-play-on',
      'the cameras that were not cut keep playing',
      describeLook(value),
      ok ? 'passed' : untold ? 'blocked' : 'failed'
    )
    await session.sleep(20_000)
  }
}

function othersOf(look: Look): LookTile[] {
  return (look.tiles ?? []).filter(tile => tile.angle !== CUT_CAMERA)
}

/** Chrome through a cut, then scrubbed to just before it and played across it. */
export async function cutScrub(
  session: TargetedSession,
  kit: DeltaKit
): Promise<void> {
  await withWatcher(session, async watcher => {
    const log: string[] = []
    const cut = await cutOnce(session, watcher, log)
    await othersPlayOn(session, watcher, cut)
    await checkInStep(
      session,
      watcher,
      'past-boundary-in-step',
      'live, the cut older than the boundary',
      { log }
    )
    await session.seekTo(watcher, cut.fromMs - 10_000)
    await checkInStep(
      session,
      watcher,
      'before-cut-in-step',
      'scrubbed to before the cut',
      { log, at: median => median < cut.fromMs }
    )
    await checkInStep(
      session,
      watcher,
      'after-return-in-step',
      'played on past the return',
      {
        log,
        timeoutMs: 2 * SETTLE_MS,
        at: median => median > cut.backMs
      }
    )
    await watcher.surface.jumpToPresent()
    await checkMoving(session, watcher, 'live-again-moving', 'back at live')
    await checkInStep(session, watcher, 'live-again-in-step', 'back at live', {
      log
    })
    await checkRecord(session, watcher, kit, {
      name: 'cut-camera-deltas',
      player: 'chrome',
      sinceMs: session.takeStartMs,
      log,
      cut
    })
  })
}

export const TV_SETUP: TargetedSetup = {
  synthetic: DELTA_CAMERAS,
  watchers: ['tv'],
  leadMs: MIN
}

/**
 * TeamStation TV through a cut, then out of the game and back into it. The app
 * offers no seeking in a live game, so opening it again is what gives its
 * players the whole playlist, hole and all, and then deltas. Whether AVPlayer
 * asks for deltas is written down, not judged; playing in step is what passes.
 */
export async function tvCutCamera(
  session: TargetedSession,
  kit: DeltaKit
): Promise<void> {
  await withWatcher(session, async watcher => {
    const log: string[] = []
    const keep = async (name: string): Promise<void> => {
      const picture = await watcher.tv?.picture?.().catch(() => undefined)
      if (picture != null) kit.keepPicture(name, picture)
    }
    const cut = await cutOnce(session, watcher, log)
    await othersPlayOn(session, watcher, cut)
    await checkInStep(
      session,
      watcher,
      'past-boundary-in-step',
      'live, the cut older than the boundary',
      { log }
    )
    await keep('tv-live-grid')
    await watcher.surface.exitAndReenter()
    await checkInStep(
      session,
      watcher,
      'rejoined-in-step',
      'out of the game and in again, the cut older than the boundary',
      { log }
    )
    // Long enough for the reopened players to have moved on to deltas.
    await session.sleep(MIN)
    await checkInStep(
      session,
      watcher,
      'rejoined-a-minute-on-in-step',
      'a minute after opening the game again',
      { log }
    )
    await keep('tv-rejoined')
    await checkRecord(session, watcher, kit, {
      name: 'tv-deltas',
      player: 'applecoremedia',
      sinceMs: session.takeStartMs,
      log,
      cut,
      mayNotAsk: true
    })
  })
}
