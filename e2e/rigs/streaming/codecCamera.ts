import { appendFileSync, readFileSync } from 'node:fs'
import { basename, dirname } from 'node:path'

import {
  codecsFromInit,
  pictureSizeFromInit
} from '../../../src/server/media/codecString'
import type { HarnessContext, StackControl, WebSession } from '../../core/spec'
import {
  ocrDigits,
  type RecordableDevice,
  recordScreen,
  runFfmpeg,
  type RunTool
} from '../../core/video'
import { clearSignInLimits } from '../coach/coachApp'
import {
  endLiveStream,
  type LiveCamera,
  liveCamera,
  pause,
  sessionOnBrowser
} from '../media/liveCamera'
import { apiToken } from '../media/recordingSeek'
import {
  type BroadcastStatus,
  stackApi,
  stackControl,
  type StackMedia,
  stackMedia,
  type TestPatternLiveOptions,
  untilBroadcast
} from '../media/stackSpace'
import { parseCounter, readCounter } from '../playback/counter'
import {
  centre,
  findExact,
  flatten,
  type HierarchyNode,
  playerRect,
  pngWidth,
  toPixels
} from '../playback/device'
import { contentRect, counterBox } from '../playback/testPattern'
import { tapPoint } from '../tapPoint'
import { ChromeSurface, parsePageRead, READ_SCRIPT } from './surfaces/chrome'

/**
 * The cameras of a codec scenario: H.264 or HEVC, at the size and rate a step
 * asks, sent into the stack's own ingest by its fault server
 * (`test-pattern-live`, `e2e/faults/testPatternLive.ts`). H.264, and any size
 * a camera should not send, is encoded on the stack; HEVC at 1080p60 is the
 * media catalogue's angle, copied. This machine publishes nothing.
 *
 * What each step asked and what the stack said is written to `publish.log` in
 * the run directory, a camera's stream key replaced by `<key>`.
 */

/** What a camera sends; its label is the angle's name, drawn on the picture. */
export type Send = Omit<TestPatternLiveOptions, 'url' | 'label'>

/** H.264 at 1080p30, which a stack encodes faster than it sends (`testPatternLive.ts`). */
export const H264_1080: Omit<Send, 'seconds'> = {
  mode: 'encode',
  codec: 'h264',
  size: '1920x1080'
}

/** HEVC at 1080p60: the catalogue's own encode, sent as it is. */
export const HEVC_1080: Omit<Send, 'seconds'> = { mode: 'copy' }

/** A nullable text column of a row. */
const textOrNull = (value: unknown): string | null =>
  typeof value === 'string' ? value : null

/** The camera's row on the stack. */
export interface CameraRow {
  state: string
  lastError: string | null
}

/** The recording's row on the stack. */
export interface VideoRow {
  storage: string
  codecs: string | null
}

/** Asks until `read` answers what `ok` wants, or the time is up; the last answer either way. */
export async function until<T>(
  read: () => Promise<T>,
  ok: (value: T) => boolean,
  timeoutMs: number,
  everyMs = 500
): Promise<{ ok: boolean; value: T; afterMs: number }> {
  const start = Date.now()
  for (;;) {
    const value = await read()
    if (ok(value)) return { ok: true, value, afterMs: Date.now() - start }
    if (Date.now() - start >= timeoutMs) {
      return { ok: false, value, afterMs: Date.now() - start }
    }
    await pause(everyMs)
  }
}

/** The stream key in a camera's `rtmp://` URL, and any text without it. */
export function hideKey(text: string, url: string): string {
  const key = url.split('/').pop() ?? ''
  return key === '' ? text : text.split(key).join('<key>')
}

/** How a send the ingest should refuse went. */
export interface Refusal {
  row: CameraRow
  /** From the ask to the row showing what was waited for. */
  shownAfterMs: number
  /** Whether it showed in time. */
  shown: boolean
  /** From the ask to the send being over. */
  endedAfterMs: number
}

/** A message that says FFmpeg ended by itself before it had sent anything. */
const ENDED_UNSENT = /ended \(exit \d+\) before it sent anything/

/** One game's cameras on the stack, by label, and what the stack keeps of them. */
export class CodecCameras {
  constructor(
    private readonly at: {
      media: StackMedia
      control: Pick<StackControl, 'sql'>
      api: string
      token: string
      gameId: string
      cameras: Map<string, LiveCamera>
      log: (line: string) => void
    }
  ) {}

  log(line: string): void {
    this.at.log(line)
  }

  camera(label: string): LiveCamera {
    const found = this.at.cameras.get(label)
    if (found == null) throw new Error(`no camera ${label} on the game`)
    return found
  }

  /** Starts a send and answers its id once it has sent its first pictures. */
  async send(label: string, send: Send): Promise<string> {
    const { url } = this.camera(label)
    this.log(`${label} sends ${JSON.stringify(send)}`)
    try {
      return (await this.at.media.testPatternLive({ url, label, ...send })).id
    } catch (error) {
      throw new Error(hideKey((error as Error).message, url))
    }
  }

  /** Waits for a send to be over, by itself or cut by the ingest. */
  async ended(id: string, timeoutMs: number): Promise<BroadcastStatus> {
    const status = await untilBroadcast(
      this.at.media,
      id,
      'the send to end',
      one => one.exit != null,
      { timeoutMs, everyMs: 500 }
    )
    this.log(`send ended: exit ${status.exit}`)
    return status
  }

  /** Ends a send as a camera is stopped, or cuts it off with `drop`. */
  async stop(id: string, options: { drop?: boolean } = {}): Promise<void> {
    this.log(options.drop === true ? 'send cut off' : 'send stopped')
    await this.at.media.broadcastStop(id, options)
  }

  /**
   * Starts a send the ingest should refuse, and watches the camera's row
   * from the ask until `expected` holds of it. A send the ingest hung up on
   * before its first pictures were counted is one the stack answers as ended.
   */
  async refused(
    label: string,
    send: Send,
    expected: (row: CameraRow) => boolean,
    timeoutMs: number
  ): Promise<Refusal> {
    const began = Date.now()
    const over = async (): Promise<number> => {
      try {
        await this.ended(await this.send(label, send), 60_000)
      } catch (error) {
        const { message } = error as Error
        if (!ENDED_UNSENT.test(message)) throw error
        this.log(message)
      }
      return Date.now() - began
    }
    const [seen, endedAfterMs] = await Promise.all([
      until(
        async () => {
          const row = await this.cameraRow(label)
          return { row, atMs: Date.now() - began }
        },
        ({ row }) => expected(row),
        timeoutMs,
        250
      ),
      over()
    ])
    const refusal = {
      row: seen.value.row,
      shownAfterMs: seen.value.atMs,
      shown: seen.ok,
      endedAfterMs
    }
    this.log(`${label} after the refused send: ${JSON.stringify(refusal)}`)
    return refusal
  }

  async cameraRow(label: string): Promise<CameraRow> {
    const { rows } = await this.at.control.sql(
      'SELECT state, last_error FROM live_streams WHERE id = $1',
      [this.camera(label).streamId]
    )
    const row = rows[0]
    if (row == null) return { state: 'missing', lastError: null }
    return {
      state: String(row.state),
      lastError: textOrNull(row.last_error)
    }
  }

  async videoRow(label: string): Promise<VideoRow> {
    const { rows } = await this.at.control.sql(
      'SELECT storage, codecs FROM videos WHERE id = $1',
      [this.camera(label).videoId]
    )
    const row = rows[0]
    if (row == null) return { storage: 'missing', codecs: null }
    return {
      storage: String(row.storage),
      codecs: textOrNull(row.codecs)
    }
  }

  /** Waits for the camera to be on the air, or throws with its row. */
  async goesLive(label: string): Promise<void> {
    const live = await until(
      async () => await this.cameraRow(label),
      row => row.state === 'publishing',
      30_000
    )
    this.log(`camera ${label}: ${JSON.stringify(live.value)}`)
    if (!live.ok) {
      throw new Error(`${label} never went live: ${JSON.stringify(live.value)}`)
    }
  }

  /** Waits for the camera to be off the air, or throws with its row. */
  async goesIdle(label: string): Promise<void> {
    const idle = await until(
      async () => await this.cameraRow(label),
      row => row.state !== 'publishing',
      30_000
    )
    this.log(`camera ${label}: ${JSON.stringify(idle.value)}`)
    if (!idle.ok) throw new Error(`${label} never went off the air`)
  }

  /** The tag on the recording's row once it has one, as it does while live. */
  async liveCodecs(label: string): Promise<string | null> {
    const tagged = await until(
      async () => await this.videoRow(label),
      row => row.codecs != null,
      15_000
    )
    this.log(`video ${label}: ${JSON.stringify(tagged.value)}`)
    return tagged.value.codecs
  }

  /**
   * The recording's live work directory on the stack: each file with its
   * size, FFmpeg's own hidden ones left out.
   */
  async workFiles(label: string): Promise<string[]> {
    const { names, sizes } = await this.at.media.ingestFiles(
      this.camera(label).videoId
    )
    const files = names
      .filter(name => !name.startsWith('.'))
      .map(name => `${name}:${sizes[name] ?? 'gone'}`)
    this.log(
      `work files of ${label}: ${files.length === 0 ? '(none)' : files.join(' ')}`
    )
    return files
  }

  async playback(
    label: string
  ): Promise<{ url: string | null; codecs: string | null }> {
    const answer = await fetch(
      `${this.at.api}/videos/${encodeURIComponent(this.camera(label).videoId)}/playback`,
      { headers: { authorization: `Bearer ${this.at.token}` } }
    )
    if (!answer.ok) throw new Error(`playback answered ${answer.status}`)
    const body = (await answer.json()) as {
      url?: string | null
      codecs?: string | null
    }
    return { url: body.url ?? null, codecs: body.codecs ?? null }
  }

  /** The init segment viewers are given, once playback has one. */
  async servedInit(label: string): Promise<InitSegment | null> {
    const found = await until(
      async () => {
        const { url } = await this.playback(label)
        return url == null ? null : await initOf(url)
      },
      init => init != null,
      45_000,
      2000
    )
    this.log(`init segment of ${label}: ${JSON.stringify(found.value)}`)
    return found.value
  }

  /** Ends a camera as its owner does, and waits for its finished recording. */
  async finish(label: string): Promise<VideoRow> {
    const { api, token, gameId } = this.at
    const status = await endLiveStream(api, token, gameId, this.camera(label))
    if (status !== 200) {
      throw new Error(`the stack would not end ${label}: ${status}`)
    }
    const done = await until(
      async () => await this.videoRow(label),
      row => row.storage !== 'local' && row.codecs != null,
      5 * 60_000,
      3000
    )
    this.log(`video ${label} finished: ${JSON.stringify(done.value)}`)
    return done.value
  }
}

/** What an init segment says of its picture. */
export interface InitSegment {
  /** The RFC 6381 codec, its sample entry first: `avc1.42c01f`. */
  codec: string
  width: number
  height: number
}

/** The first media playlist of `url`: itself, or a master's first variant. */
async function mediaPlaylist(
  url: string,
  fetchFn: typeof fetch
): Promise<{ url: string; text: string }> {
  const answer = await fetchFn(url)
  if (!answer.ok) throw new Error(`a playlist answered ${answer.status}`)
  const text = await answer.text()
  if (!text.includes('#EXT-X-STREAM-INF')) return { url, text }
  const variant = text
    .split('\n')
    .map(line => line.trim())
    .find(line => line !== '' && !line.startsWith('#'))
  if (variant == null) throw new Error('a master playlist with no variant')
  return await mediaPlaylist(new URL(variant, url).toString(), fetchFn)
}

/** The picture `url`'s first init segment describes, or null while it has none. */
export async function initOf(
  url: string,
  fetchFn: typeof fetch = fetch
): Promise<InitSegment | null> {
  const media = await mediaPlaylist(url, fetchFn)
  const uri = /#EXT-X-MAP:[^\n]*URI="([^"]+)"/.exec(media.text)?.[1]
  if (uri == null) return null
  const answer = await fetchFn(new URL(uri, media.url).toString())
  if (!answer.ok) return null
  const init = Buffer.from(await answer.arrayBuffer())
  const codec = codecsFromInit(init).find(one => one.kind === 'video')?.codec
  const size = pictureSizeFromInit(init)
  return codec == null || size == null ? null : { codec, ...size }
}

/** The length `url`'s playlist lists, in seconds. */
export async function listedSeconds(
  url: string,
  fetchFn: typeof fetch = fetch
): Promise<number> {
  const { text } = await mediaPlaylist(url, fetchFn)
  return [...text.matchAll(/#EXTINF:([\d.]+)/g)].reduce(
    (total, match) => total + Number(match[1]),
    0
  )
}

/**
 * The luma range of the playlist's picture at `atSec`, kept raw at `scratch`.
 * The seek follows the input, so FFmpeg decodes up to the moment: FFmpeg 6.0,
 * the runner's, answers no picture for a seek into an HLS playlist.
 */
export async function lumaAt(
  url: string,
  atSec: number,
  scratch: string
): Promise<{ min: number; max: number }> {
  await runFfmpeg([
    ...['-nostdin', '-v', 'error', '-y', '-i', url, '-ss', String(atSec)],
    ...['-frames:v', '1', '-vf', 'scale=64:36,format=gray'],
    ...['-f', 'rawvideo', scratch]
  ])
  const picture = readFileSync(scratch)
  if (picture.length === 0) throw new Error(`no picture at ${atSec} s`)
  return { min: Math.min(...picture), max: Math.max(...picture) }
}

/** A game on the stack with one camera per label, and who watches it. */
export interface CodecWorld {
  ctx: HarnessContext
  origin: string
  gameId: string
  cameras: CodecCameras
  /** A session token for the camera's owner, and one for a viewer. */
  tokens: { owner: string; viewer: string }
}

/** Seeds the streaming world and makes one camera per label on its empty game. */
export async function openCodecWorld(
  ctx: HarnessContext,
  labels: string[]
): Promise<CodecWorld> {
  const control = stackControl(ctx)
  const media = stackMedia(control)
  const api = stackApi(ctx)
  const world = await ctx.fixture('streaming')
  await clearSignInLimits(ctx)
  const owner = await apiToken(api, world.accounts.coach)
  const viewer = await apiToken(api, world.accounts.viewer)
  const gameId = world.ids.game
  const cameras = new Map<string, LiveCamera>()
  for (const label of labels) {
    cameras.set(label, await liveCamera(api, owner, gameId, label))
  }
  const file = ctx.artifact('publish.log')
  const log = (line: string): void => {
    const stamped = `${new Date().toISOString()} ${line}`
    appendFileSync(file, `${stamped}\n`)
    console.log(stamped)
  }
  return {
    ctx,
    origin: ctx.stack.origin.replace(/\/+$/, ''),
    gameId,
    cameras: new CodecCameras({
      media,
      control,
      api,
      token: owner,
      gameId,
      cameras,
      log
    }),
    tokens: { owner, viewer }
  }
}

/** The game's page at its videos, on one camera's when `label` is given. */
export function gameLink(cw: CodecWorld, label?: string): string {
  const video =
    label == null ? '' : `&video=${cw.cameras.camera(label).videoId}`
  return `${cw.origin}/games/${cw.gameId}?tab=watch${video}`
}

/** The one Mason step a page is read through: a Mason browser has it, and no puppeteer page. */
export interface ScriptedPage {
  evalBrowserScript: (step: { script: string }) => Promise<unknown>
}

/** Runs one of this file's scripts in the browser's page and answers its JSON, read. */
export async function readPage(
  m: ScriptedPage,
  script: string
): Promise<unknown> {
  const reply = (await m.evalBrowserScript({ script: `return ${script}` })) as
    { data?: unknown } | undefined
  if (typeof reply?.data !== 'string') {
    throw new Error(`the page answered ${JSON.stringify(reply?.data)}`)
  }
  return JSON.parse(reply.data)
}

/**
 * Stands in for a Chrome whose Media Source takes no HEVC, as Google Chrome
 * on Linux is: every HEVC type is answered no from then on. H.264 and
 * everything else are asked of the browser.
 */
export const NO_HEVC_SCRIPT = `(() => {
  const real = MediaSource.isTypeSupported.bind(MediaSource)
  MediaSource.isTypeSupported = type => /hvc1|hev1/i.test(String(type)) ? false : real(type)
  return JSON.stringify(true)
})()`

/**
 * Takes HEVC away from every page the browser opens, once it has loaded: no
 * script of ours runs in a Mason browser before the page's own. The grid asks
 * Media Source when it opens (`MultiCamView`), which is after that; the page
 * player under it asked before.
 */
export function withoutHevc(
  m: ScriptedPage & { openLink: (options: any) => Promise<unknown> }
): void {
  const openLink = m.openLink.bind(m)
  m.openLink = async options => {
    const opened = await openLink(options)
    await readPage(m, NO_HEVC_SCRIPT)
    return opened
  }
}

/** Whether this page's Media Source takes each family, as the player asks. */
export const FAMILIES_SCRIPT = `JSON.stringify({
  h264: MediaSource.isTypeSupported('video/mp4; codecs="avc1.640028"'),
  hevc: MediaSource.isTypeSupported('video/mp4; codecs="hvc1.1.6.L120.90"')
})`

/** The innerText of the smallest element holding both texts, or null. */
export function rowWithScript(label: string, text: string): string {
  return `JSON.stringify((() => {
    const rows = [...document.querySelectorAll('body *')].filter(el => {
      const inner = el.innerText || ''
      return inner.includes(${JSON.stringify(label)}) && inner.includes(${JSON.stringify(text)})
    })
    rows.sort((a, b) => a.innerText.length - b.innerText.length)
    return rows.length === 0 ? null : rows[0].innerText
  })())`
}

/** Each multi-angle tile's state, as the grid marks it (`data-tile-state`). */
export const TILE_STATES_SCRIPT = `JSON.stringify([...document.querySelectorAll('[aria-label$=" angle"]')].map(el => ({
  angle: el.getAttribute('aria-label').replace(/ angle$/, ''),
  state: (el.querySelector('[data-tile-state]') || el).dataset.tileState || null
})))`

/** The page's first video: where it is in its media and how many frames it decoded. */
export const SINGLE_VIDEO_SCRIPT = `(() => {
  const v = document.querySelector('video')
  if (!v) return JSON.stringify(null)
  const q = v.getVideoPlaybackQuality ? v.getVideoPlaybackQuality() : null
  return JSON.stringify({ currentTime: v.currentTime, paused: v.paused, readyState: v.readyState,
    frames: q ? q.totalVideoFrames : null })
})()`

export interface SingleRead {
  currentTime: number
  paused: boolean
  readyState: number
  frames: number | null
}

/** Whether a video played on between two reads: its time moved and it decoded frames. */
export function playedOn(
  first: SingleRead | null,
  second: SingleRead | null
): boolean {
  return (
    first != null &&
    second != null &&
    !second.paused &&
    second.readyState >= 2 &&
    second.currentTime - first.currentTime > 1 &&
    (second.frames == null ||
      first.frames == null ||
      second.frames > first.frames)
  )
}

/** A Chrome of the runner's, signed in as `who` on the stack's web app. */
export async function chromeAs(
  cw: CodecWorld,
  who: 'owner' | 'viewer',
  options: { noHevc?: boolean } = {}
): Promise<WebSession> {
  const web = await cw.ctx.browser({ width: 1440, height: 900 }, { h264: true })
  if (options.noHevc === true) withoutHevc(web.m)
  await sessionOnBrowser(web.m, cw.origin, cw.tokens[who])
  return web
}

/**
 * Opens the game's page player on one camera, starts it when it stands
 * paused, and answers whether it plays on: its time moving and new frames
 * decoded over three seconds.
 */
export async function chromePlays(
  web: WebSession,
  cw: CodecWorld,
  label: string
): Promise<{ plays: boolean; seen: string }> {
  await web.m.openLink({ link: gameLink(cw, label) })
  const read = async (): Promise<SingleRead | null> =>
    (await readPage(web.m, SINGLE_VIDEO_SCRIPT)) as SingleRead | null
  const ready = await until(
    read,
    video => video != null && video.readyState >= 2,
    60_000,
    1000
  )
  if (ready.value?.paused === true) {
    await web.m.tapOn({ id: 'gameVideoZones' })
    await pause(2000)
  }
  const first = await read()
  await pause(3000)
  const second = await read()
  const seen = JSON.stringify({ first, second })
  cw.cameras.log(`chrome ${label}: ${seen}`)
  return { plays: playedOn(first, second), seen }
}

export interface GridTile {
  angle: string
  advancing: boolean | null
  state: string | null
}

/**
 * Opens every angle at once and reads each tile (moving, and the state the
 * grid gives it) every few seconds until `settled` holds or a minute is up;
 * answers the last look.
 */
export async function gridTiles(
  web: WebSession,
  cw: CodecWorld,
  settled: (tiles: GridTile[]) => boolean
): Promise<GridTile[]> {
  const page = {
    evaluate: async (script: string) => await readPage(web.m, script)
  }
  const surface = new ChromeSurface({
    device: web.m,
    page,
    gameUrl: gameLink(cw)
  })
  await surface.join()
  await until(
    async () => parsePageRead(await page.evaluate(READ_SCRIPT)).tiles.length,
    count => count >= 2,
    30_000,
    1000
  )
  const look = async (): Promise<GridTile[]> => {
    const probe = await surface.probe()
    const states = (await page.evaluate(TILE_STATES_SCRIPT)) as Array<{
      angle: string
      state: string | null
    }>
    return states.map(({ angle, state }) => ({
      angle,
      state,
      advancing:
        probe.tiles?.find(tile => tile.angle === angle)?.advancing ?? null
    }))
  }
  const last = await until(look, settled, 60_000, 3000)
  cw.cameras.log(`grid: ${JSON.stringify(last.value)}`)
  return last.value
}

/** Safari on the leased iPhone, upright, signed in as the viewer. */
export async function safariAsViewer(
  cw: CodecWorld,
  role: string
): Promise<PhoneSafari> {
  const { ctx, origin } = cw
  const m = await ctx.mobileBrowser(role, `${origin}/sign-in`)
  await m.setOrientation('PORTRAIT')
  await ctx.signIn('viewer', m)
  // Safari may offer to save the password; a screen without it is ordinary.
  if (findExact(flatten(await m.hierarchy()), 'Not Now').length > 0) {
    await m.tapOn({ text: 'Not Now' })
  }
  return m
}

/** What is asked of the phone here. */
export interface PhoneSafari {
  openLink: (options: { link: string; browser: boolean }) => Promise<unknown>
  hierarchy: () => Promise<HierarchyNode>
  takeScreenshot: (options: { path: string }) => Promise<unknown>
  tapOn: (target: Record<string, unknown>) => Promise<unknown>
  tapOnPoint: (at: { point: string }) => Promise<unknown>
}

/**
 * The frame number on a screenshot. A stack draws its encodes in its own
 * default font, whose digits `readCounter` does not know: what it leaves
 * unread, `ocrDigits` reads from the same cut.
 */
export async function readFrame(
  png: string,
  box: Parameters<typeof readCounter>[1],
  scratch: string,
  run?: RunTool
): Promise<number | null> {
  return (
    (await readCounter(png, box, scratch, run)) ??
    parseCounter(ocrDigits(scratch, run))
  )
}

/** Fewer frames than this between two looks is no picture playing: a second of the slowest pattern. */
const PLAYED_FRAMES = 30

/** How long a picture may stand still before the player is started by a tap. */
const STANDS_STILL_MS = 10_000

/**
 * How long a player may show no picture before it is: longer than a live one
 * takes to its first, which a tap would then pause.
 */
const NO_PICTURE_MS = 20_000

/**
 * Opens the game's page player on one camera in Safari and answers whether
 * its picture plays: the frame number burned into the pattern, read off the
 * screen, going up by a second's worth or more. A player that stands on its
 * first picture, or on none, as a finished recording's does in Safari, is
 * started by one tap on it, as a person starts it.
 */
export async function safariPlays(
  phone: PhoneSafari,
  cw: CodecWorld,
  label: string,
  timeoutMs = 90_000
): Promise<{ plays: boolean; seen: string }> {
  await phone.openLink({ link: gameLink(cw, label), browser: true })
  const deadline = Date.now() + timeoutMs
  const frames: Array<number | null> = []
  let first: { frame: number; at: number } | undefined
  let there: number | undefined
  let tapped = false
  for (let look = 1; Date.now() < deadline; look++) {
    const root = await phone.hierarchy()
    const button = findExact(flatten(root), 'Watch full screen')[0]
    const player = playerRect(root, button)
    if (player == null || root.bounds == null) {
      await pause(1000)
      continue
    }
    there ??= Date.now()
    const file = cw.ctx.artifact(`safari-${label}-${look}.png`)
    await phone.takeScreenshot({ path: file })
    const scale = pngWidth(readFileSync(file)) / root.bounds.width
    const box = toPixels(counterBox(contentRect(player)), scale)
    const frame = await readFrame(file, box, `${file}.counter.png`)
    frames.push(frame)
    if (frame != null) {
      if (first == null || frame < first.frame)
        first = { frame, at: Date.now() }
      else if (frame - first.frame >= PLAYED_FRAMES) {
        cw.cameras.log(`safari ${label}: frames ${frames.join(', ')}`)
        return { plays: true, seen: `frames ${frames.join(', ')}` }
      }
    }
    const still =
      first == null
        ? Date.now() - there > NO_PICTURE_MS
        : Date.now() - first.at > STANDS_STILL_MS
    if (still && !tapped) {
      tapped = true
      await phone.tapOnPoint(tapPoint(centre(player)))
    }
    await pause(1500)
  }
  const seen = `frames ${frames.join(', ')}${tapped ? ' (tapped)' : ''}`
  cw.cameras.log(`safari ${label}: ${seen}`)
  return { plays: false, seen }
}

/** Films the page for `ms`, into `file` (an `.mp4` of the run directory): a Mason browser keeps its recording, so it is fetched. */
export async function filmChrome(
  web: { m: RecordableDevice },
  file: string,
  ms: number
): Promise<void> {
  await recordScreen(web.m, dirname(file), basename(file, '.mp4'), async () => {
    await pause(ms)
  })
}
