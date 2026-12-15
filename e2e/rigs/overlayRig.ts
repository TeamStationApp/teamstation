import { writeFileSync } from 'node:fs'

import { expect } from 'chai'
import WebSocket from 'ws'

import { boardAt } from '../../src/app/player/scoreboardOverlay/boardAt'
import {
  startingSetup,
  teamsOf
} from '../../src/app/scoring/developmentSession'
import { type BoardStep, TeamStationClient } from '../../src/common/api'
import { BASEBALL_GAME_RULES } from '../../src/common/gameRules/forGame'
import {
  type DashboardOverrides,
  NO_OVERRIDES
} from '../../src/common/scoreboard'
import { ScoringSession } from '../../src/common/scoring/session'
import {
  type WallAnchor,
  wallAt,
  type WallTimeline
} from '../../src/common/wallTimeline'
import { BlockedError } from '../core/result'
import type { HarnessContext, WebSession } from '../core/spec'
import { MAX_GROUP } from '../faults/broadcast'
import {
  markerGeometry,
  readMarkerSource,
  unwrapMarker
} from './media/readMarker'
import { apiToken } from './media/recordingSeek'
import {
  type BroadcastOptions,
  stackApi,
  stackControl,
  type StackMedia,
  stackMedia,
  untilBroadcast
} from './media/stackSpace'
import { scriptLiteral } from './pageScript'

/**
 * What the board's browser scenarios share (`playback/board-overlay/*` and
 * `playback/wall-clock/display-lag`): the `scoring-game` world's
 * administrator and games on the stack, cameras the stack's own fake
 * broadcaster publishes into, the app's own scoring session and override
 * dashboard over the stack's API, a page in this machine's browser through
 * maestro-d, and the reads of the page those scenarios make. It describes no
 * tests, and starts nothing on this machine.
 */

export const LONG_AWAY =
  'Port Kestrel Lighthouse Keepers of the Northern League'
export const LONG_HOME = 'Cedar Hollow Owls'
/** One frame of the fake broadcaster's 30 frames a second. */
export const FRAME_MS = 1000 / 30
/** The ingest's segment length when the stack's settings leave it out (`serverConfigSchema.ts`). */
export const DEFAULT_SEGMENT_SECONDS = 4

const started = Date.now()
export function print(what: string, detail?: unknown): void {
  const at = ((Date.now() - started) / 1000).toFixed(1).padStart(6)
  console.log(
    `+${at}s  ${what}${detail === undefined ? '' : `  ${JSON.stringify(detail)}`}`
  )
}
export const iso = (ms: number): string => new Date(ms).toISOString()
export async function pause(ms: number): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, Math.max(0, ms)))
}

/** The stack, as the scoring world's administrator sees it. */
export interface BoardStack {
  origin: string
  api: string
  token: string
  client: TeamStationClient
  media: StackMedia
}

/** Seeds the `scoring-game` world and signs its administrator in: answers the stack and its two games. */
export async function boardStack(
  ctx: Pick<HarnessContext, 'stack' | 'fixture'>,
  signIn: typeof apiToken = apiToken
): Promise<{ stack: BoardStack; games: string[] }> {
  const media = stackMedia(stackControl(ctx as HarnessContext))
  const world = await ctx.fixture('scoring-game')
  const api = stackApi(ctx as HarnessContext)
  const token = await signIn(api, world.accounts.scorer)
  return {
    stack: {
      origin: ctx.stack.origin.replace(/\/+$/, ''),
      api,
      token,
      client: new TeamStationClient({ baseUrl: api, token }),
      media
    },
    games: world.ids.games.split(',')
  }
}

/** One request to the stack's API as the administrator. */
export async function ask(
  stack: BoardStack,
  path: string,
  init: RequestInit = {}
): Promise<{ status: number; json: unknown }> {
  const response = await fetch(`${stack.api}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${stack.token}`,
      'content-type': 'application/json'
    }
  })
  const text = await response.text()
  return {
    status: response.status,
    json: text === '' ? null : JSON.parse(text)
  }
}

export interface Camera {
  gameId: string
  streamId: string
  videoId: string
  /** The `rtmp://` URL the API answered, key and all: it goes to the stack alone. */
  url: string
}

/** A camera for a game. */
export async function camera(
  stack: BoardStack,
  gameId: string,
  label: string
): Promise<Camera> {
  const made = await ask(stack, `/games/${gameId}/live-streams`, {
    method: 'POST',
    body: JSON.stringify({ label })
  })
  const body = made.json as { id: string; videoId: string; url: string }
  if (made.status !== 201) throw new Error(`no camera: ${made.status}`)
  return { gameId, streamId: body.id, videoId: body.videoId, url: body.url }
}

export interface Show {
  id: string
  /** The wall time the picture's clock starts at. */
  t0: number
  /** The broadcaster's exit code, once it has published every part. */
  done: () => Promise<number>
}

/** The stack's fake broadcaster publishing into a camera. */
export async function broadcast(
  stack: BoardStack,
  into: Camera,
  options: Omit<BroadcastOptions, 'url'>,
  everyMs = 2000
): Promise<Show> {
  const started = await stack.media.broadcast({ url: into.url, ...options })
  return showOf(stack, started.id, started.t0, options.duration, everyMs)
}

/** The most cameras one broadcast group takes: the stack's own limit. */
export { MAX_GROUP }

/** One camera of a broadcast group, and how its broadcaster publishes. */
export interface GroupMember {
  into: Camera
  options: Omit<BroadcastOptions, 'url'>
}

/**
 * The stack's fake broadcaster publishing into several cameras as one group,
 * a game's angles: every picture starts at the group's one T0, so a grid of
 * them plays together. More than the stack's `MAX_GROUP` is refused here,
 * before the stack is asked.
 */
export async function broadcastTogether(
  stack: BoardStack,
  members: readonly GroupMember[],
  everyMs = 2000
): Promise<Show[]> {
  if (members.length < 1 || members.length > MAX_GROUP) {
    throw new Error(
      `a broadcast group is 1 to ${MAX_GROUP} cameras (the stack's MAX_GROUP), not ${members.length}`
    )
  }
  const group = await stack.media.broadcastGroup(
    members.map(({ into, options }) => ({ url: into.url, ...options }))
  )
  return group.broadcasts.map((started, i) =>
    showOf(stack, started.id, group.t0, members[i].options.duration, everyMs)
  )
}

/** A broadcast that has planned its start, `t0`, and how to wait for its exit. */
function showOf(
  stack: BoardStack,
  id: string,
  t0: number,
  duration: number,
  everyMs: number
): Show {
  return {
    id,
    t0,
    done: async () =>
      (
        await untilBroadcast(
          stack.media,
          id,
          'it ended',
          status => status.exit != null,
          {
            // From its T0, which the stack's encode queue may put far off.
            timeoutMs: Math.max(0, t0 - Date.now()) + (duration + 900) * 1000,
            everyMs
          }
        )
      ).exit!
  }
}

/** Waits until `sec` seconds after `t0`. */
export function clock(t0: number): (sec: number) => Promise<void> {
  return async sec => {
    await pause(t0 + sec * 1000 - Date.now())
  }
}

/** Waits for a camera's recording to be packed up. */
export async function ready(
  stack: BoardStack,
  gameId: string,
  videoId: string,
  tries = 360,
  everyMs = 500
): Promise<void> {
  for (let n = 0; n < tries; n++) {
    const game = await stack.client.game(gameId)
    const video = game.videos.find(one => one.id === videoId)
    if (video?.status === 'ready' && video.width != null) return
    await pause(everyMs)
  }
  throw new Error(`${videoId} was never packed up`)
}

export async function endCamera(
  stack: BoardStack,
  held: Camera
): Promise<void> {
  const ended = await ask(
    stack,
    `/games/${held.gameId}/live-streams/${held.streamId}/end`,
    { method: 'POST' }
  )
  expect(ended.status).equals(200)
}

/** The ingest's segment length on this stack, in ms. */
export async function segmentMs(
  stack: BoardStack,
  videoId: string
): Promise<number> {
  const { live } = await stack.media.ingestFiles(videoId)
  const seconds = live.segmentSeconds
  return (
    (typeof seconds === 'number' ? seconds : DEFAULT_SEGMENT_SECONDS) * 1000
  )
}

/** A recorded video's wall timeline, and where the video ends. */
export interface VideoTimeline extends WallTimeline {
  /** The video's length, in ms of its own time. */
  endMs: number
}

export async function videoTimeline(
  stack: BoardStack,
  videoId: string
): Promise<VideoTimeline> {
  const [timeline, playback] = await Promise.all([
    stack.client.wallTimeline(videoId),
    stack.client.playback(videoId)
  ])
  if (playback.durationSec == null) throw new Error(`${videoId} has no length`)
  return { ...timeline, endMs: playback.durationSec * 1000 }
}

/**
 * The position in a video of a wall-clock instant: null in an outage, before
 * the video starts and after it ends, which a seek there would not show.
 */
export function mediaAt(
  anchors: readonly WallAnchor[],
  wallMs: number,
  endMs: number
): number | null {
  for (let i = anchors.length - 1; i >= 0; i--) {
    const [mediaMs, anchorWall] = anchors[i]
    if (anchorWall > wallMs) continue
    const at = mediaMs + (wallMs - anchorWall)
    const next = anchors[i + 1]
    if (next != null && at >= next[0]) return null
    return at < endMs ? at : null
  }
  return null
}

/** The scorer: the app's own scoring session, posting through the stack's API. */
export async function scorer(
  stack: BoardStack,
  gameId: string
): Promise<ScoringSession> {
  const { client } = stack
  const game = await client.game(gameId)
  const [away, home] = await Promise.all([
    client.roster(game.awayTeamId),
    client.roster(game.homeTeamId)
  ])
  return await ScoringSession.open(
    {
      load: async id => await client.gameEvents(id),
      save: async (id, change) => await client.saveGameEvents(id, change)
    },
    gameId,
    {
      gamePk: gameId,
      teams: teamsOf(game),
      setup: startingSetup(game, away, home),
      rules: BASEBALL_GAME_RULES
    },
    { setTimer: () => null, clearTimer: () => undefined }
  )
}

export function pitch(
  session: Pick<ScoringSession, 'apply'>,
  call: 'B' | 'C' | 'S' | 'F'
): number {
  const at = Date.now()
  const problems = session.apply({ type: 'pitch', call }).problems
  if (problems.length > 0) throw new Error(problems[0].message)
  return at
}

/** The override dashboard, as the app's own dashboard screen talks to it. */
export async function dashboard(
  stack: BoardStack,
  gameId: string
): Promise<WebSocket> {
  const base = stack.api.replace(/^http/, 'ws')
  const socket = new WebSocket(
    `${base}/scoreboard/${encodeURIComponent(gameId)}/dashboard`,
    { headers: { authorization: `Bearer ${stack.token}` } }
  )
  await new Promise((resolve, reject) => {
    socket.once('open', resolve)
    socket.once('error', reject)
  })
  return socket
}

export function overrides(on: boolean): DashboardOverrides {
  return on
    ? {
        ...NO_OVERRIDES,
        overrideCountEnabled: true,
        overrideCount: { balls: 3, strikes: 2, outs: 1 },
        overrideTeamEnabled: true,
        overrideTeam: { awayTeam: LONG_AWAY, homeTeam: LONG_HOME }
      }
    : NO_OVERRIDES
}

/** The window sizes these scenarios name as `<width>x<height>`. */
export function sizeOf(size: string): { width: number; height: number } {
  const [width, height] = size.split('x').map(Number)
  return { width, height }
}

/**
 * A page in this machine's Chrome, which plays the stack's HEVC, at one
 * window size, signed in as the administrator.
 */
export async function boardBrowser(
  ctx: Pick<HarnessContext, 'browser'>,
  stack: BoardStack,
  size: string
): Promise<WebSession> {
  const session = await ctx.browser(sizeOf(size), { h264: true })
  await session.m.setCookies({
    cookies: [
      {
        name: 'ts_session',
        value: encodeURIComponent(stack.token),
        domain: new URL(stack.origin).hostname,
        path: '/'
      }
    ]
  })
  return session
}

/** Runs `script` in the page through maestro-d and answers what it returned. */
export async function probe<T>(m: any, script: string): Promise<T> {
  await m.evalBrowserScript({
    script: `return JSON.stringify(await (async () => { ${script} })())`,
    output: 'probe'
  })
  return JSON.parse((await m.vars()).probe) as T
}

export async function until(
  m: any,
  script: string,
  what: string,
  ms = 90_000,
  everyMs = 500
): Promise<void> {
  const deadline = Date.now() + ms
  for (;;) {
    if (await probe<boolean>(m, script)) return
    if (Date.now() > deadline) throw new Error(`never: ${what}`)
    await pause(everyMs)
  }
}

export const PICTURE_READY = `const v = document.querySelector('video'); return v != null && v.readyState >= 2 && v.videoWidth > 0`

/**
 * The grid's own players: it is portalled into the body, outside the app's
 * root, where the single player it suspends is still mounted.
 */
export const GRID_VIDEOS = `[...document.querySelectorAll('video')].filter(one => one.closest('#root') == null)`

/** Every tile of the grid has a picture. */
export function gridReady(count: number): string {
  return `const v = ${GRID_VIDEOS}; return v.length === ${count} && v.every(one => one.readyState >= 2)`
}

/** Where things are on the page, for the checks on geometry. */
export const RECTS = `
  const box = node => { if (node == null) return null; const r = node.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height } }
  const boards = [...document.querySelectorAll('[data-testid="scoreboard-overlay"]')]
  const videos = [...document.querySelectorAll('video')]
  const grid = ${GRID_VIDEOS}
`

export interface Box {
  x: number
  y: number
  w: number
  h: number
}

/**
 * Whether a board showing the step at `at` (null: no board) is the one in
 * effect at `wallMs`. Before the game's first step the player draws its
 * zeroed board, the team names and nothing else (`zeroedStep` in
 * `boardAt.ts`), stamped with a time that is none of the steps': that, or
 * no board yet, is in step there.
 */
export function boardInStep(
  steps: readonly BoardStep[],
  wallMs: number,
  at: number | null
): boolean {
  const expected = boardAt(steps, wallMs)
  if (expected != null) return at === expected.at
  return at == null || !steps.some(step => step.at === at)
}

/**
 * The frames whose board shows a later step than the one in effect at the
 * wall clock burned into them (before the first step, any step): early at
 * any page rate, since the frame logger reads the marker and the board in
 * the same callback. A starved page cannot cause them, so they fail a row
 * rather than block it (`blockIfStarved`'s `failed`).
 */
export function earlyFrames(
  steps: readonly BoardStep[],
  frames: readonly Frame[]
): Frame[] {
  return frames.filter(frame => {
    if (frame.wall == null || frame.at == null) return false
    const expected = boardAt(steps, frame.wall)
    return expected == null || frame.at > expected.at
  })
}

export interface SeekRead {
  wall: number
  marker: number | null
  at: number | null
  /** The board is the step at the wall clock burned into the picture. */
  ok: boolean
  /** The board is the step at the player's own time for the frame. */
  okByFrame: boolean
  board: Box | null
  video: Box
}

/**
 * Seeks the page's first video to each wall time and reads the marker and
 * the board: in step when the board is the step in effect at the marker. A
 * wall time the video does not hold is a read that fails, not a seek to the
 * nearest frame it has.
 */
export async function seekReads(
  m: any,
  timeline: VideoTimeline,
  steps: BoardStep[],
  walls: number[],
  videoIndex = 0
): Promise<SeekRead[]> {
  const out: SeekRead[] = []
  for (const wall of walls) {
    const media = mediaAt(timeline.anchors, wall, timeline.endMs)
    if (media == null) {
      console.log(`    seek ${iso(wall)}  not in the video: FAIL`)
      out.push({
        wall,
        marker: null,
        at: null,
        ok: false,
        okByFrame: false,
        board: null,
        video: { x: 0, y: 0, w: 0, h: 0 }
      })
      continue
    }
    const read = await probe<{
      marker: number | null
      frameSec: number | null
      at: string | null
      board: Box | null
      video: Box
    }>(
      m,
      `
      const readMarker = ${readMarkerSource()}
      ${RECTS}
      const v = videos[${videoIndex}]
      v.pause()
      await new Promise(resolve => {
        const late = setTimeout(resolve, 5000)
        v.addEventListener('seeked', () => { clearTimeout(late); resolve() }, { once: true })
        v.currentTime = ${media / 1000}
      })
      const frameSec = await new Promise(resolve => {
        const late = setTimeout(() => resolve(null), 3000)
        v.requestVideoFrameCallback((now, meta) => { clearTimeout(late); resolve(meta.mediaTime) })
      })
      // A few display frames for the board to follow the seek.
      await new Promise(resolve => setTimeout(resolve, 300))
      const o = document.querySelector('[data-testid="scoreboard-overlay"]')
      return {
        marker: readMarker(v, ${scriptLiteral(markerGeometry(720))}),
        frameSec: frameSec ?? v.currentTime,
        at: o?.getAttribute('data-at') ?? null,
        board: box(o),
        video: box(v)
      }
    `
    )
    const marker = read.marker == null ? null : unwrapMarker(read.marker, wall)
    const at = read.at == null ? null : Number(read.at)
    const expected =
      marker == null ? undefined : (boardAt(steps, marker)?.at ?? null)
    const ok = marker != null && boardInStep(steps, marker, at)
    const frameWall =
      read.frameSec == null
        ? null
        : wallAt(timeline.anchors, read.frameSec * 1000)
    const okByFrame = frameWall != null && boardInStep(steps, frameWall, at)
    console.log(
      `    seek ${iso(wall)}  marker ${marker == null ? '-' : iso(marker)}  frame ${frameWall == null ? '-' : iso(frameWall)}  board ${at == null ? '-' : iso(at)}  ${ok ? 'in step' : `expected ${expected == null ? '-' : iso(expected)}`}`
    )
    out.push({
      wall,
      marker,
      at,
      ok,
      okByFrame,
      board: read.board,
      video: read.video
    })
  }
  return out
}

/** The grid's geometry, its board and what the master tile shows. */
export async function gridState(m: any): Promise<{
  window: { w: number; h: number }
  boards: Array<Box & { at: number }>
  tiles: Box[]
  masterSec: number
}> {
  return await probe(
    m,
    `${RECTS}
    return {
      window: { w: window.innerWidth, h: window.innerHeight },
      boards: boards.map(node => ({ ...box(node), at: Number(node.getAttribute('data-at')) })),
      tiles: grid.map(v => box(v.parentElement)),
      masterSec: grid[0]?.currentTime ?? 0
    }`
  )
}

/**
 * Any of these angles' names drawn as text on the grid, outside the page's
 * own root. The grid draws none now: a scenario checks this finds nothing.
 */
export async function nameTexts(m: any, titles: string[]): Promise<string[]> {
  return await probe(
    m,
    `const titles = ${scriptLiteral(titles)}
    return [...document.querySelectorAll('div')]
      .filter(node => node.closest('#root') == null && node.childElementCount === 0 && titles.includes((node.textContent ?? '').replace(/^🔊 /, '')))
      .map(node => node.textContent)`
  )
}

/**
 * Each of these angles' tiles, found by its `<title> angle` label, where it
 * is, and whether it is the one the grid hears (`data-heard`). Null for an
 * angle with no labelled tile.
 */
export async function angleTiles(
  m: any,
  titles: string[]
): Promise<Array<(Box & { title: string; heard: boolean }) | null>> {
  return await probe(
    m,
    `${RECTS}
    return ${scriptLiteral(titles)}.map(title => {
      const tile = document.querySelector('[aria-label="' + title + ' angle"]')
      if (tile == null) return null
      return { title, ...box(tile), heard: tile.getAttribute('data-heard') === 'true' }
    })`
  )
}

/** The families the app draws with, which a picture waits for. */
const FAMILIES = ['Material Symbols Outlined', 'Space Grotesk', 'Inter']

/** Covers every camera address that shows: it carries the stream key. */
export const COVER_KEYS = `for (const box of document.querySelectorAll('[aria-label^="Copy the URL for"]')) {
  const r = box.getBoundingClientRect()
  const points = [[0.5, 0.5], [0.1, 0.1], [0.9, 0.1], [0.1, 0.9], [0.9, 0.9]]
  const shows = points.some(([fx, fy]) => {
    const x = r.left + fx * r.width
    const y = r.top + fy * r.height
    if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) return false
    const hit = document.elementFromPoint(x, y)
    return hit != null && (box === hit || box.contains(hit))
  })
  if (r.width <= 0 || r.height <= 0 || !shows) continue
  if (getComputedStyle(box).position === 'static') box.style.position = 'relative'
  const cover = document.createElement('div')
  cover.textContent = 'stream key hidden'
  cover.dataset.cover = 'stream-key'
  Object.assign(cover.style, { position: 'absolute', left: '0', top: '0', right: '0', bottom: '0', background: '#e8ebe2', color: '#555', display: 'flex', alignItems: 'center', justifyContent: 'center', font: '18px sans-serif', zIndex: 2147483647 })
  box.appendChild(cover)
}
return true`

/**
 * Saves a screenshot of the page at `file`, once its fonts have loaded, with
 * its first player scrolled whole into the window and every stream key
 * covered.
 */
export async function picture(m: any, file: string): Promise<void> {
  // The fonts come from the network: until they arrive, icons are their
  // names in the fallback font. `document.fonts.check` says yes to a family
  // it has never heard of, so each family must have a face loaded.
  const fonts = await probe<boolean>(
    m,
    `const families = ${scriptLiteral(FAMILIES)}
    const name = face => face.family.replace(/^["']|["']$/g, '')
    const deadline = Date.now() + 30000
    for (;;) {
      const faces = [...document.fonts].filter(face => families.includes(name(face)))
      await Promise.all(faces.map(face => face.load().catch(() => undefined)))
      await document.fonts.ready
      if (families.every(family => faces.some(face => name(face) === family && face.status === 'loaded'))) return true
      if (Date.now() > deadline) return false
      await new Promise(resolve => setTimeout(resolve, 250))
    }`
  )
  if (!fonts) throw new Error(`${file}: the page's fonts never loaded`)
  await probe(
    m,
    `const v = document.querySelector('video')
    const r = v?.getBoundingClientRect()
    if (r != null && (r.top < 0 || r.bottom > window.innerHeight)) v.scrollIntoView({ block: 'nearest' })
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    await new Promise(resolve => setTimeout(resolve, 300))
    return true`
  )
  await probe(m, COVER_KEYS)
  writeFileSync(file, await m.screenshot())
  await probe(
    m,
    `for (const cover of document.querySelectorAll('[data-cover="stream-key"]')) cover.remove(); return true`
  )
  print(`saved ${file}`)
}

/**
 * The frame logger: logs every frame the page's single player presents (or
 * the grid's tile at `gridIndex`, or the player `videoExpr` names): the
 * page's clock, the low bits of the wall clock burned into it, the board's
 * `data-at`, and its own time. `readFrames` collects the log.
 */
export function frameLogger(target?: number | string): string {
  const video =
    target == null
      ? `document.querySelector('video')`
      : typeof target === 'number'
        ? `${GRID_VIDEOS}[${target}]`
        : target
  return `
    const readMarker = ${readMarkerSource()}
    const geometry = ${scriptLiteral(markerGeometry(720))}
    const v = ${video}
    if (window.__frames != null) window.__frames.stop = true
    const log = { frames: [], stop: false }
    window.__frames = log
    const step = (now, meta) => {
      if (log.stop) return
      const board = document.querySelector('[data-testid="scoreboard-overlay"]')
      log.frames.push([Date.now(), readMarker(v, geometry), board == null ? null : Number(board.getAttribute('data-at')), meta.mediaTime])
      v.requestVideoFrameCallback(step)
    }
    v.muted = true
    v.play().catch(() => undefined)
    v.requestVideoFrameCallback(step)
    return true
  `
}

export interface Frame {
  now: number
  wall: number | null
  at: number | null
  mediaSec: number
}

/** Stops the frame logger and answers what it logged, each marker made whole near `nearMs`. */
export async function readFrames(m: any, nearMs: number): Promise<Frame[]> {
  const raw = await probe<
    Array<[number, number | null, number | null, number]>
  >(
    m,
    `if (window.__frames == null) return []; window.__frames.stop = true; return window.__frames.frames`
  )
  return raw.map(([now, marker, at, mediaSec]) => ({
    now,
    wall: marker == null ? null : unwrapMarker(marker, nearMs),
    at,
    mediaSec
  }))
}

/**
 * The slowest a page's frames may come and still place a board change: a
 * 30 fps picture drawn or recorded under this rate skips the changes it is
 * judged on. The local Mason daemon's Chrome on macOS draws and records a
 * 30 fps picture at 4-8 fps (its window throttled as a background one,
 * EdgeApp/mason#66), loaded or idle; the old daemon made 29.7 fps.
 */
export const MIN_PAGE_FPS = 20

export const MAC_CHROME_FRAME_RATE_GAP = 'mason-gap:mac-chrome-frame-rate'

/**
 * A page's frame rate where its frames do come: one over the median gap
 * between consecutive frames, timed in ms. A stall (one long gap, the app's
 * picture holding) leaves it at the picture's own rate, so only a page whose
 * frames come uniformly sparse, as the Mac's throttled window draws and
 * records them, falls. Null with fewer than two frames.
 */
export function cadence(
  timesMs: readonly number[]
): { fps: number; medianGapMs: number } | null {
  const gaps: number[] = []
  for (let i = 1; i < timesMs.length; i++)
    gaps.push(timesMs[i] - timesMs[i - 1])
  if (gaps.length === 0) return null
  gaps.sort((a, b) => a - b)
  const mid = Math.floor(gaps.length / 2)
  const medianGapMs =
    gaps.length % 2 === 1 ? gaps[mid] : (gaps[mid - 1] + gaps[mid]) / 2
  return {
    fps: medianGapMs > 0 ? 1000 / medianGapMs : Infinity,
    medianGapMs
  }
}

/**
 * Why the Mac's page `what`, whose frames came at `timesMs`, cannot be
 * judged, or null when it can (or there are too few frames to tell from,
 * which the row's own checks fail). Its rate is the cadence where frames
 * come (`cadence`), so an app stall stays the row's to judge. A row blocks
 * on it as a Mason shortfall (EdgeApp/mason#66): the instrument's state,
 * never a pass or a fail.
 */
export function starvedPage(
  what: string,
  timesMs: readonly number[],
  min = MIN_PAGE_FPS
): string | null {
  const rate = cadence(timesMs)
  if (rate == null || rate.fps >= min) return null
  return `${MAC_CHROME_FRAME_RATE_GAP}: not measured: the Mac's ${what} ran at ${rate.fps.toFixed(1)} fps (median ${Math.round(rate.medianGapMs)} ms between its ${timesMs.length} frames, under ${min})`
}

/** starvedPage for a frame logger's log, timed by the page's own clock. */
export function starvedLog(
  what: string,
  log: readonly Frame[],
  min = MIN_PAGE_FPS
): string | null {
  return starvedPage(
    what,
    log.map(frame => frame.now),
    min
  )
}

/** Where a page recording placed one board step's change (display-lag). */
export interface PlacedChange {
  /** The marker on the frame before the change, epoch ms. */
  markerBefore: number | null
  /** The marker on the change's frame, epoch ms. */
  markerAtChange: number | null
  /** The change's picture, ms after the step. */
  lagMs: number | null
}

/**
 * One check of a recorded step: whether it held, what it says, and whether
 * a starved recording can cause it to fail (`blockIfStarved`'s `failed`
 * takes those it cannot).
 */
export interface ChangeCheck {
  ok: boolean
  what: string
  starvable: boolean
}

/**
 * The timing checks of one board step's change, at `stepAtMs`, on a page
 * recording: never early, and at most `latePictures` pictures late; on an
 * unstamped page (`unstamped`), each to within its latency and a segment.
 * Early is firm everywhere: a picture recorded too seldom is late or
 * unseen, never early, so an early board fails a starved page too. Late
 * is starvable.
 */
export function changeChecks(
  step: string,
  stepAtMs: number,
  change: PlacedChange,
  unstamped: { latencyMs: number; segmentMs: number } | null,
  latePictures: number
): ChangeCheck[] {
  const { markerBefore, markerAtChange, lagMs } = change
  const before = markerBefore == null ? '-' : String(markerBefore - stepAtMs)
  if (unstamped != null) {
    const latency = Math.abs(unstamped.latencyMs)
    const segment = unstamped.segmentMs
    const slack = latency + segment
    return [
      {
        ok: markerAtChange != null && markerAtChange >= stepAtMs - slack,
        what: `${step}: unstamped, not early beyond ${latency} ms latency and a ${segment} ms segment (the change's picture is ${lagMs} ms after the step)`,
        starvable: false
      },
      {
        ok: markerBefore != null && markerBefore < stepAtMs + slack,
        what: `${step}: unstamped, not late beyond ${latency} ms latency and a ${segment} ms segment (the frame before it shows ${before} ms from the step)`,
        starvable: true
      }
    ]
  }
  return [
    {
      ok: markerAtChange != null && markerAtChange >= stepAtMs,
      what: `${step}: never early (the change's picture is ${lagMs} ms after the step)`,
      starvable: false
    },
    {
      ok:
        markerBefore != null &&
        markerBefore < stepAtMs + latePictures * FRAME_MS,
      what: `${step}: at most ${latePictures} pictures late (the frame before it shows ${before} ms from the step)`,
      starvable: true
    }
  ]
}

/**
 * Blocks the row on every starved reason given that is not null, unless a
 * check a starved page cannot cause (`failed`) has already failed: then the
 * row is the app's failure, and the caller reports it.
 */
export function blockIfStarved(
  failed: readonly string[],
  ...reasons: Array<string | null>
): void {
  if (failed.length > 0) return
  const found = reasons.filter((one): one is string => one != null)
  if (found.length > 0) throw new BlockedError(found.join('; '))
}

export const BASELINE_PREDATES_USER_IDS =
  "setup-gap:baseline-predates-user-ids: the board-overlay-before baseline, like every develop commit before the board overlay merged, predates canonical user ids, so its web build cannot read the signed-in user from today's API and shows the sign-in screen; it needs a baseline served beside an API that answers in the old id form"

/**
 * Parks a before-picture scenario: called first, before any build is
 * requested, it blocks with BASELINE_PREDATES_USER_IDS. The scenario's code
 * after it is what runs once an old build can be served beside an API that
 * answers in the old id form, when this call is removed.
 */
export function parkedBeforeUserIds(): void {
  throw new BlockedError(BASELINE_PREDATES_USER_IDS)
}
