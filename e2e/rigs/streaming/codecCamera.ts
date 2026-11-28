import { execFile, spawn } from 'node:child_process'
import { appendFileSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { promisify } from 'node:util'

import { BlockedError } from '../../core/result'
import type { E2eContext, WebSession } from '../../core/spec'
import { SSH_OPTIONS, type StreamingHandle } from '../../core/streamingStack'
import { renderFixture } from './renderFixture'
import {
  type FlvForm,
  FlvReader,
  parseRtmpUrl,
  RtmpPublisher
} from './rtmpPublish'
import {
  localSoak,
  onStackDatabase,
  openWorld,
  rtmpUrl,
  type StreamingWorld
} from './streamingSession'
import { ChromeSurface, parsePageRead, READ_SCRIPT } from './surfaces/chrome'
import { type SurfaceProbe, tapIfShown } from './surfaces/surface'

/**
 * One camera of a codec scenario, published from this Mac by FFmpeg straight
 * to the stack's RTMP ingest: H.264 or HEVC, at the size and rate a step
 * asks, from a short synthetic fixture rendered here (its label and clock
 * burned into every frame, so a phone's page player can find the picture).
 * Nothing goes through the publisher droplet, whose fixtures are HEVC only.
 *
 * Every command is written to `publish.log` in the run directory, the stream
 * key replaced by `<key>`.
 */

const pexec = promisify(execFile)

export type Codec = 'h264' | 'hevc'

export interface LocalPublish {
  codec: Codec
  width: number
  height: number
  seconds: number
  /** Frames a second; 30 unless said. */
  fps?: number
  /** H.264 on the wire: FFmpeg's classic FLV (id 7) unless `enhanced` (`avc1`). */
  flv?: FlvForm
  /** Kills FFmpeg this long in, as a camera that drops off. */
  killAfterMs?: number
}

export interface PublishEnd {
  /** FFmpeg's exit code, or the signal that ended it. */
  code: number | string | null
  /** What FFmpeg said, the key hidden. */
  said: string
  /** The enhanced publisher's own failure, if the server ended it. */
  closed?: string
}

export interface Running {
  startedAt: number
  ended: Promise<PublishEnd>
  stop: () => void
}

/**
 * The codec arguments, as a live camera sends each: no B-frames, a keyframe
 * every two seconds. FFmpeg's FLV muxer writes HEVC as Enhanced RTMP `hvc1`
 * itself, and refuses a `-tag:v`.
 */
export function videoArgs(p: LocalPublish): string[] {
  const fps = p.fps ?? 30
  const common = ['-pix_fmt', 'yuv420p', '-g', String(fps * 2)]
  return p.codec === 'h264'
    ? [
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-tune',
        'zerolatency',
        '-bf',
        '0',
        ...common
      ]
    : [
        '-c:v',
        'libx265',
        '-preset',
        'ultrafast',
        '-tune',
        'zerolatency',
        '-x265-params',
        'log-level=error:bframes=0',
        ...common
      ]
}

/** FFmpeg's whole command: the fixture looped in real time, scaled, encoded, into `target`. */
export function encoderArgs(
  source: string,
  p: LocalPublish,
  target: string
): string[] {
  return [
    '-hide_banner',
    '-v',
    'error',
    '-re',
    '-stream_loop',
    '-1',
    '-i',
    source,
    '-t',
    String(p.seconds),
    '-vf',
    `scale=${p.width}:${p.height}${p.fps == null ? '' : `,fps=${p.fps}`}`,
    ...videoArgs(p),
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    '-f',
    'flv',
    target
  ]
}

export function hideKey(text: string, key: string): string {
  return text.split(key).join('<key>')
}

export class LocalCamera {
  constructor(
    private readonly options: {
      ffmpeg: string
      url: string
      key: string
      source: string
      log: (line: string) => void
    }
  ) {}

  publish(p: LocalPublish): Running {
    const { ffmpeg, url, key, source, log } = this.options
    const enhanced = p.codec === 'h264' && p.flv === 'enhanced'
    const args = encoderArgs(source, p, enhanced ? 'pipe:1' : url)
    log(
      `$ ${ffmpeg} ${hideKey(args.join(' '), key)}${enhanced ? " | rtmpPublish(flv: 'enhanced') " + hideKey(url, key) : ''}`
    )
    const startedAt = Date.now()
    const child = spawn(ffmpeg, args, {
      stdio: ['ignore', enhanced ? 'pipe' : 'ignore', 'pipe']
    })
    let said = ''
    child.stderr?.on('data', (data: Buffer) => {
      said += data.toString()
    })
    let closed: string | undefined
    let publisher: RtmpPublisher | undefined
    if (enhanced) {
      const target = parseRtmpUrl(url)
      const socket = connect(target.port, target.host)
      publisher = new RtmpPublisher(socket, target, { flv: 'enhanced' })
      const opened = publisher.open().catch((error: unknown) => {
        closed = (error as Error).message
        child.kill('SIGTERM')
      })
      const reader = new FlvReader()
      const pending: Buffer[] = []
      let open = false
      opened
        .then(() => {
          open = closed == null
          for (const chunk of pending.splice(0)) send(chunk)
        })
        .catch(() => undefined)
      const send = (chunk: Buffer): void => {
        for (const tag of reader.push(chunk)) {
          if (closed != null) return
          try {
            publisher!.sendTag(tag)
          } catch (error) {
            closed = (error as Error).message
            child.kill('SIGTERM')
            return
          }
        }
      }
      child.stdout?.on('data', (chunk: Buffer) => {
        if (open) send(chunk)
        else pending.push(chunk)
      })
    }
    const timer =
      p.killAfterMs == null
        ? undefined
        : setTimeout(() => {
            log(`$ kill -KILL <ffmpeg> (${p.killAfterMs! / 1000} s in)`)
            child.kill('SIGKILL')
          }, p.killAfterMs)
    const ended = new Promise<PublishEnd>(resolve => {
      child.on('exit', (code, signal) => {
        clearTimeout(timer)
        publisher?.close()
        const end: PublishEnd = {
          code: code ?? signal,
          said: hideKey(said.trim(), key),
          ...(closed == null ? {} : { closed: hideKey(closed, key) })
        }
        log(
          `ffmpeg exited ${String(end.code)} after ${((Date.now() - startedAt) / 1000).toFixed(1)} s${end.said === '' ? '' : `: ${end.said.split('\n').slice(-3).join(' | ')}`}${end.closed == null ? '' : ` (publisher: ${end.closed})`}`
        )
        resolve(end)
      })
    })
    return {
      startedAt,
      ended,
      stop: () => {
        child.kill('SIGINT')
      }
    }
  }
}

/** The camera's row on the stack. */
export interface CameraRow {
  state: string
  lastError: string | null
}

/** The recording's row on the stack. */
export interface VideoRow {
  storage: string
  codecs: string | null
  width: number | null
  height: number | null
  durationSec: number | null
}

export async function cameraRow(
  handle: StreamingHandle,
  streamId: string
): Promise<CameraRow> {
  let row: CameraRow = { state: 'missing', lastError: null }
  await onStackDatabase(handle, async client => {
    const result = await client.query(
      'select state, last_error from live_streams where id = $1',
      [streamId]
    )
    const found = result.rows[0]
    if (found != null) row = { state: found.state, lastError: found.last_error }
  })
  return row
}

export async function videoRow(
  handle: StreamingHandle,
  videoId: string
): Promise<VideoRow> {
  let row: VideoRow = {
    storage: 'missing',
    codecs: null,
    width: null,
    height: null,
    durationSec: null
  }
  await onStackDatabase(handle, async client => {
    const result = await client.query(
      'select storage, codecs, width, height, duration_sec from videos where id = $1',
      [videoId]
    )
    const found = result.rows[0]
    if (found != null) {
      row = {
        storage: found.storage,
        codecs: found.codecs,
        width: found.width,
        height: found.height,
        durationSec:
          found.duration_sec == null ? null : Number(found.duration_sec)
      }
    }
  })
  return row
}

/** Runs a command on the stack's server, over outbound SSH. */
export async function onServer(
  handle: StreamingHandle,
  command: string
): Promise<string> {
  const { stdout } = await pexec('ssh', [...SSH_OPTIONS, handle.ssh, command], {
    maxBuffer: 16 * 1024 * 1024
  })
  return stdout
}

/** The recording's live work directory on the server: each file with its size. */
export async function workFiles(
  handle: StreamingHandle,
  videoId: string
): Promise<string[]> {
  const dir = `${handle.hlsRoot.replace(/\/$/, '')}/${videoId}`
  const out = await onServer(
    handle,
    `test -d '${dir}' && find '${dir}' -type f -not -name '.*' -printf '%P:%s\\n' | sort || true`
  )
  return out.split('\n').filter(line => line !== '')
}

/**
 * What ffprobe here says of the work directory's first init segment, copied
 * from the server (which has FFmpeg but no ffprobe): `codec,tag,width,height`,
 * or `none` while there is none.
 */
export async function initProbe(
  handle: StreamingHandle,
  videoId: string,
  ffmpeg: string,
  scratch: string
): Promise<string> {
  const dir = `${handle.hlsRoot.replace(/\/$/, '')}/${videoId}`
  const { stdout } = await new Promise<{ stdout: Buffer }>(
    (resolve, reject) => {
      execFile(
        'ssh',
        [
          ...SSH_OPTIONS,
          handle.ssh,
          `f=$(ls '${dir}'/init*.mp4 2>/dev/null | head -1); test -n "$f" && cat "$f" || true`
        ],
        { encoding: 'buffer', maxBuffer: 16 * 1024 * 1024 },
        (error, out) => {
          if (error != null) reject(new Error(error.message))
          else resolve({ stdout: out })
        }
      )
    }
  )
  if (stdout.length === 0) return 'none'
  writeFileSync(scratch, stdout)
  const ffprobe = ffmpeg.replace(/ffmpeg$/, 'ffprobe')
  const probed = await pexec(ffprobe, [
    '-v',
    'error',
    '-select_streams',
    'v',
    '-show_entries',
    'stream=codec_name,codec_tag_string,width,height',
    '-of',
    'csv=p=0',
    scratch
  ])
  return probed.stdout.trim()
}

export interface Playback {
  url: string | null
  codecs: string | null
  unavailable: boolean
}

/** `GET /videos/:id/playback` as the signed-in account asks it. */
export async function playbackOf(
  handle: StreamingHandle,
  token: string,
  videoId: string
): Promise<Playback> {
  const answer = await fetch(
    `${handle.api.replace(/\/$/, '')}/videos/${encodeURIComponent(videoId)}/playback`,
    { headers: { authorization: `Bearer ${token}` } }
  )
  if (!answer.ok) throw new Error(`playback answered ${answer.status}`)
  const body = (await answer.json()) as Partial<Playback>
  return {
    url: body.url ?? null,
    codecs: body.codecs ?? null,
    unavailable: body.unavailable === true
  }
}

/** FFmpeg decodes the whole playlist here: what it says on stderr, empty when clean. */
export async function decodeErrors(
  ffmpeg: string,
  url: string
): Promise<string> {
  const { stderr } = await pexec(
    ffmpeg,
    ['-hide_banner', '-v', 'error', '-i', url, '-f', 'null', '-'],
    { maxBuffer: 64 * 1024 * 1024 }
  ).catch((error: unknown) => ({
    stderr: (error as { stderr?: string }).stderr ?? (error as Error).message
  }))
  return stderr.trim()
}

/** The luma range of one picture of the playlist, at `at` seconds. */
export async function lumaAt(
  ffmpeg: string,
  url: string,
  at: number
): Promise<{ min: number; max: number }> {
  const { stdout } = await new Promise<{ stdout: Buffer }>(
    (resolve, reject) => {
      execFile(
        ffmpeg,
        [
          '-v',
          'error',
          '-ss',
          String(at),
          '-i',
          url,
          '-frames:v',
          '1',
          '-vf',
          'scale=64:36,format=gray',
          '-f',
          'rawvideo',
          'pipe:1'
        ],
        { encoding: 'buffer', maxBuffer: 1024 * 1024 },
        (error, out) => {
          if (error != null) reject(new Error(error.message))
          else resolve({ stdout: out })
        }
      )
    }
  )
  return { min: Math.min(...stdout), max: Math.max(...stdout) }
}

/** The playlist's total length: the sum of its media playlists' EXTINF, the longest variant. */
export async function listedSeconds(url: string): Promise<number> {
  const master = await (await fetch(url)).text()
  const lines = master.split('\n').map(line => line.trim())
  const media = lines.filter(line => line !== '' && !line.startsWith('#'))
  const sum = (text: string): number =>
    text
      .split('\n')
      .filter(line => line.startsWith('#EXTINF:'))
      .reduce((total, line) => total + Number.parseFloat(line.slice(8)), 0)
  if (!lines.some(line => line.startsWith('#EXT-X-STREAM-INF')))
    return sum(master)
  let longest = 0
  for (const entry of media) {
    const text = await (await fetch(new URL(entry, url))).text()
    longest = Math.max(longest, sum(text))
  }
  return longest
}

export async function sleep(ms: number): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, ms))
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
    await sleep(everyMs)
  }
}

/**
 * The FFmpeg that encodes the cameras: the soak block's `ffmpeg`, else the
 * one on PATH, as long as it has both encoders.
 */
export async function encoderFfmpeg(
  soak: unknown = localSoak()
): Promise<string> {
  const named = (soak as { ffmpeg?: unknown } | undefined)?.ffmpeg
  const ffmpeg = typeof named === 'string' && named !== '' ? named : 'ffmpeg'
  const encoders = await pexec(ffmpeg, ['-hide_banner', '-encoders'], {
    maxBuffer: 4 * 1024 * 1024
  }).then(
    ({ stdout }) => stdout,
    () => ''
  )
  if (!/\blibx264\b/.test(encoders) || !/\blibx265\b/.test(encoders)) {
    throw new BlockedError(
      `${ffmpeg} has no libx264 and libx265: name one that has in the local settings' soak block (ffmpeg)`
    )
  }
  return ffmpeg
}

/** The world, the cameras by label, and how each publishes from here. */
export interface CodecWorld {
  world: StreamingWorld
  handle: StreamingHandle
  ffmpeg: string
  log: (line: string) => void
  camera: (label: string) => {
    streamId: string
    videoId: string
    local: LocalCamera
  }
  /** Ends a camera as its owner does, and waits for its finished recording. */
  finish: (label: string) => Promise<VideoRow>
  close: () => Promise<void>
}

/**
 * Seeds a world with one synthetic camera per label on the attached stack,
 * renders the two-minute fixture each publish loops, and signs the owner in.
 */
export async function openCodecWorld(
  ctx: E2eContext,
  cwd: string,
  labels: string[]
): Promise<CodecWorld> {
  const world = await openWorld({ ctx, cwd, synthetic: labels })
  try {
    const ffmpeg = await encoderFfmpeg()
    const handle = world.handle
    const logFile = ctx.artifact('publish.log')
    const log = (line: string): void => {
      const stamped = `${new Date().toISOString()} ${line}`
      appendFileSync(logFile, `${stamped}\n`)
      console.log(stamped)
    }
    const sources = new Map<string, string>()
    for (const label of labels) {
      const out = ctx.artifact(`${label}-fixture.flv`)
      await renderFixture({ label, minutes: 2, out, ffmpeg, codec: 'h264' })
      sources.set(label, out)
    }
    const cameras = new Map(
      world.world.streams.map(stream => [
        stream.label,
        {
          streamId: stream.id,
          videoId: stream.videoId,
          local: new LocalCamera({
            ffmpeg,
            url: rtmpUrl(handle, stream.key),
            key: stream.key,
            source: sources.get(stream.label)!,
            log
          })
        }
      ])
    )
    const camera = (
      label: string
    ): { streamId: string; videoId: string; local: LocalCamera } => {
      const found = cameras.get(label)
      if (found == null) throw new Error(`no camera ${label} in the world`)
      return found
    }
    return {
      world,
      handle,
      ffmpeg,
      log,
      camera,
      finish: async label => {
        const { streamId, videoId } = camera(label)
        const path = `/games/${encodeURIComponent(world.world.gameId)}/live-streams/${encodeURIComponent(streamId)}/end`
        const answer = await fetch(`${handle.api.replace(/\/$/, '')}${path}`, {
          method: 'POST',
          headers: { authorization: `Bearer ${world.ownerToken}` }
        })
        if (!answer.ok) {
          throw new Error(`the stack would not end ${label}: ${answer.status}`)
        }
        log(`# ${label} ended by its owner; waiting for the finished recording`)
        const done = await until(
          async () => await videoRow(handle, videoId),
          row => row.storage !== 'local' && row.codecs != null,
          5 * 60_000,
          3000
        )
        log(`video ${label} after finish: ${JSON.stringify(done.value)}`)
        return done.value
      },
      close: async () => {
        await world.close()
      }
    }
  } catch (error) {
    await world.close()
    throw error
  }
}

/**
 * Stands in for a Chrome whose Media Source takes no HEVC, as Google Chrome
 * on Linux (`TS_E2E_H264_CHROME`) is: every HEVC type is answered no, before
 * any page script runs. H.264 and everything else are asked of the browser.
 */
export const NO_HEVC_SCRIPT = `(() => {
  const real = MediaSource.isTypeSupported.bind(MediaSource)
  MediaSource.isTypeSupported = type => /hvc1|hev1/i.test(String(type)) ? false : real(type)
})()`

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
  const r = v.getBoundingClientRect()
  return JSON.stringify({ currentTime: v.currentTime, paused: v.paused, readyState: v.readyState,
    frames: q ? q.totalVideoFrames : null, rect: { x: r.left, y: r.top, width: r.width, height: r.height } })
})()`

interface SingleRead {
  currentTime: number
  paused: boolean
  readyState: number
  frames: number | null
  rect: { x: number; y: number; width: number; height: number }
}

/** Chrome signed in as `who`, on the stack's web app. */
export async function chromeAs(
  ctx: E2eContext,
  cw: CodecWorld,
  who: 'owner' | 'viewer',
  options: { noHevc?: boolean } = {}
): Promise<WebSession> {
  const web = await ctx.browser(
    { width: 1440, height: 900 },
    {
      h264: true,
      ...(options.noHevc === true ? { beforeLoad: NO_HEVC_SCRIPT } : {})
    }
  )
  await web.m.openLink({
    link: `${cw.handle.origin}/signin/${await cw.world.link(who)()}`
  })
  await sleep(5000)
  return web
}

/**
 * Opens the game's page player on one angle (its pill), starts it with a
 * click on the picture when it stands still, and answers whether it plays on:
 * its time moving and new frames decoded over three seconds.
 */
export async function singleAnglePlays(
  web: WebSession,
  cw: CodecWorld,
  label: string
): Promise<{ plays: boolean; seen: string }> {
  await web.m.openLink({ link: cw.world.links.web })
  // A game with one video shows no angle pills: its video is the player's.
  const picked = await tapIfShown(web.m, { text: label }, 15_000)
  const read = async (): Promise<SingleRead | null> =>
    JSON.parse(
      String(await web.page.evaluate(SINGLE_VIDEO_SCRIPT))
    ) as SingleRead | null
  const moving = async (): Promise<{ plays: boolean; seen: string }> => {
    const first = await read()
    await sleep(3000)
    const second = await read()
    const plays =
      first != null &&
      second != null &&
      !second.paused &&
      second.readyState >= 2 &&
      second.currentTime - first.currentTime > 1 &&
      (second.frames == null ||
        first.frames == null ||
        second.frames > first.frames)
    return { plays, seen: JSON.stringify({ first, second }) }
  }
  const waited = await until(
    async () => await read(),
    v => v != null && v.readyState >= 2,
    45_000,
    1000
  )
  let result = await moving()
  if (!result.plays && waited.value != null) {
    const { rect } = waited.value
    await web.m.tapOnPoint({
      x: Math.round(rect.x + rect.width / 2),
      y: Math.round(rect.y + rect.height / 2)
    })
    await sleep(2000)
    result = await moving()
  }
  return {
    ...result,
    seen: `${picked ? 'pill tapped; ' : 'no pill; '}${result.seen}`
  }
}

/** Opens every angle at once and reads each tile: moving, and the state the grid gives it. */
export interface GridTile {
  angle: string
  advancing: boolean | null
  state: string | null
}

/**
 * Opens every angle at once and reads each tile (moving, and the state the
 * grid gives it) every few seconds until `settled` holds or a minute is up;
 * answers each look, the last one last.
 */
export async function gridTiles(
  web: WebSession,
  cw: CodecWorld,
  settled: (tiles: GridTile[]) => boolean
): Promise<GridTile[][]> {
  const surface = new ChromeSurface({
    device: web.m,
    page: { evaluate: async script => await web.page.evaluate(script) },
    gameUrl: cw.world.links.web
  })
  await surface.join()
  await until(
    async () =>
      parsePageRead(await web.page.evaluate(READ_SCRIPT)).tiles.length,
    count => count >= 2,
    30_000,
    1000
  )
  const looks: GridTile[][] = []
  const look = async (): Promise<GridTile[]> => {
    const probe = await surface.probe()
    const states = JSON.parse(
      String(await web.page.evaluate(TILE_STATES_SCRIPT))
    ) as Array<{ angle: string; state: string | null }>
    const tiles = states.map(({ angle, state }) => ({
      angle,
      state,
      advancing:
        probe.tiles?.find(tile => tile.angle === angle)?.advancing ?? null
    }))
    looks.push(tiles)
    return tiles
  }
  await until(look, settled, 60_000, 3000)
  return looks
}

/**
 * Records the Chrome window for `ms` through maestro-d's screencast and
 * writes the movie to `out`. Answers what maestro-d said of it.
 */
export async function recordChrome(
  web: WebSession,
  name: string,
  ms: number,
  out: string
): Promise<string> {
  await web.m.startRecording({ path: name })
  await sleep(ms)
  // The movie is encoded at the stop; its answer names the file.
  const answer = (await web.m.stopRecording()) as {
    data?: { path?: string }
    path?: string
    message?: string
  } | null
  const path = answer?.data?.path ?? answer?.path ?? `recordings/${name}.mp4`
  const movie = (await web.m.artifact(path)) as Uint8Array | ArrayBuffer
  writeFileSync(
    out,
    movie instanceof Uint8Array ? movie : new Uint8Array(movie)
  )
  return `${path}: ${answer?.message ?? JSON.stringify(answer)}`
}

/**
 * A phone page player's look, taken again (up to four times) while its
 * motion cannot be told: a clock digit under the player's live badge reads
 * in one frame and not the other.
 */
export async function toldProbe(
  surface: { probe: () => Promise<SurfaceProbe> },
  angle: string
): Promise<SurfaceProbe> {
  let probe = await surface.probe()
  for (let tries = 1; tries < 4; tries++) {
    if (probe.tiles?.find(tile => tile.angle === angle)?.advancing != null)
      break
    probe = await surface.probe()
  }
  return probe
}
