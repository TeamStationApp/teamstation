import { spawn } from 'node:child_process'
import { connect } from 'node:net'
import { createInterface } from 'node:readline'
import type { Readable } from 'node:stream'

import {
  FlvReader,
  type FlvTag,
  parseRtmpUrl,
  RtmpPublisher
} from '../publisher/rtmpPublish'
import {
  PATTERN_PIXELS,
  patternArgs,
  type PatternPixels
} from '../rigs/playback/testPattern'
import type { BroadcastChild } from './broadcast'
import { belowTheStack, CAMERA_URL, RemuxError } from './remux'
import {
  type MediaCatalogue,
  type MediaIndex,
  patternKey,
  publicUrl
} from './stackMedia'

/**
 * The test pattern sent live from the stack into its own ingest, as a
 * phone sends a camera: an action of the fault server's `remux` route.
 *
 *   test-pattern-live { url, label, seconds, mode?, codec?, size?, fps?,
 *                     pixels?, flv? }
 *                     sends the angle to the camera's app and key on the
 *                     stack's own RTMP port for `seconds`, and answers once
 *                     FFmpeg has sent its first pictures
 *                     → { id, mode, label, t0, events, stderr, exit, queued }
 *
 * `broadcast-status { id }` and `broadcast-stop { id }` take its id as they
 * take a broadcast's, so a scenario stops it as it stops one. A stop with
 * `drop: true` kills FFmpeg outright: its connection closes with no RTMP
 * goodbye, which the ingest hears at once. A camera that loses its power closes
 * nothing, and this does not stand in for one.
 *
 * Two modes:
 *   copy    (the default for the catalogue's angles) the catalogue's own
 *           encode of the angle, read from the dev Space and sent at its own
 *           pace with no encoding at all, so four at once cost a stack next
 *           to nothing. Its burned-in clock is media time, from 0.
 *   encode  the pattern drawn and encoded on the stack, under `nice`, in
 *           `codec` (`h264`, libx264 ultrafast, unless asked for `hevc`,
 *           libx265 ultrafast) at `size` and `fps` (1280x720 at 30 unless
 *           asked: the ingest refuses less than 720p) on three threads, its
 *           clock the wall clock. On a pool stack (4 vCPUs) HEVC at 720p30
 *           ran 0.93 times real time, too slow to send live, so ask for it
 *           only where the ingest need not be fed at pace; a live HEVC angle
 *           is a copy. On the same four CPUs H.264 encoded 5.6 times as fast
 *           as that HEVC at 720p30, 3.5 times at 720p60 and 3.4 times at
 *           1080p30. One encoded angle at a time per 4-vCPU stack;
 *           four live angles only by copy (measured: 1.5% CPU each).
 *           `pixels` (`yuv420p` unless asked) is its pixel format, for an
 *           H.264 the ingest should refuse.
 *           `flv: 'enhanced'` sends its H.264 as Enhanced RTMP (`avc1`),
 *           which FFmpeg's FLV muxer cannot write: its FLV comes back here
 *           and `rtmpPublish.ts` sends it on.
 */

/** FFmpeg on the stack, with the pipe its FLV comes back on when it was asked for. */
export interface PatternChild extends BroadcastChild {
  media?: Readable
}

/** The publisher an enhanced send goes through. */
export type PatternPublisher = Pick<RtmpPublisher, 'open' | 'sendTag' | 'close'>

export interface LiveDeps {
  catalogue: () => MediaCatalogue
  index: () => Promise<MediaIndex>
  ffmpeg: () => string
  livePort: () => number
  /** FFmpeg, run below the stack's own work; with `media`, its fd 3 is read here. */
  spawn: (
    file: string,
    args: string[],
    options: { media: boolean }
  ) => PatternChild
  /** Connects an Enhanced RTMP publisher to the ingest at `url`. */
  publisher: (url: string) => PatternPublisher
  makeId: () => string
  now: () => number
  log: (line: string) => void
  /** How long to wait for FFmpeg's first progress. */
  startedMs?: number
}

export interface LiveEvent {
  at: number
  event: string
  [key: string]: unknown
}

interface Sending {
  child: PatternChild
  events: LiveEvent[]
  stderr: string[]
  exit: number | null
  stopping: boolean
  ended: Promise<void>
}

const LABEL = /^[A-Za-z0-9 ._-]{1,32}$/
const SIZE = /^\d{2,4}x\d{2,4}$/
const MAX_SECONDS = 4 * 3600
const MAX_EVENTS = 10_000
/** Each FFmpeg's progress, every this many seconds. */
const PROGRESS_SECONDS = 2

function bad(message: string): never {
  throw new RemuxError(400, message)
}

/** The stack's own ingest at the camera URL's app and key. */
export function ingestUrl(url: unknown, port: number): string {
  if (typeof url !== 'string') bad('url is the camera’s rtmp:// URL')
  const camera = CAMERA_URL.exec(url)
  if (camera == null) bad('url is the camera’s rtmp:// URL')
  return `rtmp://127.0.0.1:${port}/${camera[1]}/${camera[2]}`
}

/** FFmpeg's arguments to send `input`, the catalogue's angle, as it is. */
export function copyArgs(
  input: string,
  seconds: number,
  out: string
): string[] {
  return [
    ...['-nostdin', '-loglevel', 'error'],
    ...['-progress', 'pipe:1', '-stats_period', String(PROGRESS_SECONDS)],
    ...['-re', '-i', input, '-t', String(seconds)],
    ...['-map', '0:v:0', '-map', '0:a:0?', '-c', 'copy', '-f', 'flv', out]
  ]
}

/** FFmpeg's arguments to draw, encode and send the pattern on the stack. */
export function encodeArgs(options: {
  label: string
  startMs: number
  seconds: number
  out: string
  codec: 'h264' | 'hevc'
  size: string
  fps: number
  pixels?: PatternPixels
}): string[] {
  return [
    ...['-progress', 'pipe:1', '-stats_period', String(PROGRESS_SECONDS)],
    ...patternArgs({
      label: options.label,
      startMs: options.startMs,
      durationSec: options.seconds,
      out: options.out,
      encoder: options.codec === 'h264' ? 'libx264' : 'libx265',
      size: options.size,
      fps: options.fps,
      pixels: options.pixels,
      threads: 3
    })
  ]
}

/** `args`, its FLV written to fd 3 instead of the ingest. */
export function mediaToPipe(args: string[]): string[] {
  return [...args.slice(0, -1), 'pipe:3']
}

/**
 * Sends the FLV read from `media` through `publisher`, from when the ingest
 * has taken the publish, and closes it at the FLV's end. `failed` is told once
 * why it could not go on: the ingest refused it or hung up.
 */
export function relayFlv(
  media: Readable,
  publisher: PatternPublisher,
  failed: (reason: string) => void
): void {
  const reader = new FlvReader()
  const waiting: FlvTag[] = []
  let state: 'opening' | 'open' | 'over' = 'opening'
  let ended = false
  const over = (reason?: string): void => {
    if (state === 'over') return
    state = 'over'
    publisher.close()
    if (reason != null) failed(reason)
  }
  const flush = (): void => {
    if (state !== 'open') return
    try {
      for (const tag of waiting.splice(0)) publisher.sendTag(tag)
    } catch (error) {
      over((error as Error).message)
      return
    }
    if (ended) over()
  }
  media.on('data', (chunk: Buffer) => {
    if (state === 'over') return
    try {
      waiting.push(...reader.push(chunk))
    } catch (error) {
      over((error as Error).message)
      return
    }
    flush()
  })
  media.on('end', () => {
    ended = true
    flush()
  })
  publisher.open().then(
    () => {
      if (state === 'opening') state = 'open'
      flush()
    },
    (error: unknown) => {
      over((error as Error).message)
    }
  )
}

/** `key=value` progress lines into one event per block. */
export function progressReader(
  emit: (fields: Record<string, string>) => void
): (line: string) => void {
  let block: Record<string, string> = {}
  return line => {
    const at = line.indexOf('=')
    if (at < 0) return
    const key = line.slice(0, at).trim()
    block[key] = line.slice(at + 1).trim()
    if (key === 'progress') {
      emit(block)
      block = {}
    }
  }
}

/**
 * The live actions over `deps`, wrapping `broadcasts`' status and stop so
 * they answer for this module's ids too.
 */
export function testPatternLiveActions(
  deps: LiveDeps,
  broadcasts: Record<
    string,
    (body: Record<string, unknown>) => Promise<unknown>
  >
): Record<string, (body: Record<string, unknown>) => Promise<unknown>> {
  const sending = new Map<string, Sending>()
  const status = (
    one: Sending
  ): {
    events: LiveEvent[]
    stderr: string[]
    exit: number | null
    queued: boolean
  } => ({
    events: [...one.events],
    stderr: [...one.stderr],
    exit: one.exit,
    queued: false
  })
  const ours = (body: Record<string, unknown>): Sending | undefined =>
    typeof body.id === 'string' ? sending.get(body.id) : undefined
  const stop = async (one: Sending, drop = false): Promise<void> => {
    if (one.exit == null) {
      one.stopping = true
      one.child.kill(drop ? 'SIGKILL' : 'SIGTERM')
    }
    await one.ended
  }

  return {
    'test-pattern-live': async body => {
      const label = body.label
      if (typeof label !== 'string' || !LABEL.test(label)) {
        bad('label is the angle’s name')
      }
      const seconds = body.seconds
      if (
        typeof seconds !== 'number' ||
        !Number.isFinite(seconds) ||
        seconds < 1 ||
        seconds > MAX_SECONDS
      ) {
        bad(`seconds is a number of seconds, 1 to ${MAX_SECONDS}`)
      }
      const out = ingestUrl(body.url, deps.livePort())
      const index = await deps.index()
      const inCatalogue = index.testPattern.angles[label]?.segments != null
      const mode = body.mode ?? (inCatalogue ? 'copy' : 'encode')
      if (mode !== 'copy' && mode !== 'encode') bad('mode is copy or encode')
      if (mode === 'copy' && !inCatalogue) {
        bad(
          `label is one of ${Object.keys(index.testPattern.angles).join(', ')} to copy; any other is encoded`
        )
      }
      if (
        mode === 'copy' &&
        [body.codec, body.size, body.fps, body.pixels, body.flv].some(
          one => one != null
        )
      ) {
        bad(
          'codec, size, fps, pixels and flv are an encode’s: a copy is sent as the catalogue has it'
        )
      }
      const codec = body.codec ?? 'h264'
      if (codec !== 'h264' && codec !== 'hevc') bad('codec is h264 or hevc')
      const flv = body.flv ?? 'classic'
      if (flv !== 'classic' && flv !== 'enhanced') {
        bad('flv is classic or enhanced')
      }
      if (flv === 'enhanced' && codec !== 'h264') {
        bad('flv enhanced is for h264: FFmpeg sends HEVC that way itself')
      }
      const size = body.size ?? '1280x720'
      if (typeof size !== 'string' || !SIZE.test(size)) {
        bad('size is <width>x<height>')
      }
      const fps = body.fps ?? 30
      if (
        typeof fps !== 'number' ||
        !Number.isInteger(fps) ||
        fps < 1 ||
        fps > 60
      ) {
        bad('fps is a whole number, 1 to 60')
      }
      const pixels = PATTERN_PIXELS.find(
        one => one === (body.pixels ?? 'yuv420p')
      )
      if (pixels == null) bad(`pixels is one of ${PATTERN_PIXELS.join(', ')}`)
      const t0 = deps.now()
      const args =
        mode === 'copy'
          ? copyArgs(
              publicUrl(
                deps.catalogue().source,
                patternKey(label, 'segments', 'video.m3u8')
              ),
              seconds,
              out
            )
          : encodeArgs({
              label,
              startMs: t0,
              seconds,
              out,
              codec,
              size,
              fps,
              pixels
            })
      const id = deps.makeId()
      const enhanced = flv === 'enhanced'
      const child = deps.spawn(
        deps.ffmpeg(),
        enhanced ? mediaToPipe(args) : args,
        { media: enhanced }
      )
      let resolveEnded: () => void = () => undefined
      let started: (first: boolean) => void = () => undefined
      const first = new Promise<boolean>(resolve => {
        started = resolve
      })
      const one: Sending = {
        child,
        events: [{ at: t0, event: 'started', mode, label }],
        stderr: [],
        exit: null,
        stopping: false,
        ended: new Promise(resolve => {
          resolveEnded = resolve
        })
      }
      sending.set(id, one)
      if (enhanced && child.media != null) {
        relayFlv(child.media, deps.publisher(out), reason => {
          one.events.push({
            at: deps.now(),
            event: 'closed',
            reason: reason.split(parseRtmpUrl(out).key).join('<key>')
          })
          one.child.kill('SIGTERM')
        })
      }
      child.on('exit', code => {
        one.exit = code ?? (one.stopping ? 143 : 1)
        one.events.push({
          at: deps.now(),
          event: one.stopping ? 'stopped' : 'ended',
          exit: one.exit
        })
        started(false)
        resolveEnded()
      })
      createInterface({ input: child.stderr }).on('line', line => {
        if (one.stderr.length < MAX_EVENTS) one.stderr.push(line)
        deps.log(`test-pattern-live ${id}: ${line}`)
      })
      createInterface({ input: child.stdout }).on(
        'line',
        progressReader(fields => {
          const outTimeSec = Number(fields.out_time_us ?? 0) / 1e6
          if (one.events.length < MAX_EVENTS) {
            one.events.push({
              at: deps.now(),
              event: 'progress',
              frame: Number(fields.frame ?? 0),
              outTimeSec,
              speed: fields.speed ?? ''
            })
          }
          if (outTimeSec > 0) started(true)
        })
      )
      let timer: ReturnType<typeof setTimeout> | undefined
      const sent = await Promise.race([
        first,
        new Promise<'timeout'>(resolve => {
          timer = setTimeout(() => {
            resolve('timeout')
          }, deps.startedMs ?? 60_000)
        })
      ])
      clearTimeout(timer)
      if (sent !== true) {
        await stop(one)
        sending.delete(id)
        throw new RemuxError(
          502,
          `the test pattern ${sent === 'timeout' ? 'sent nothing in time' : `ended (exit ${one.exit}) before it sent anything`}: ${one.stderr.join(' | ').slice(0, 2000)}`
        )
      }
      return { id, mode, label, t0, ...status(one) }
    },

    'broadcast-status': async body => {
      const one = ours(body)
      if (one != null) return status(one)
      return await broadcasts['broadcast-status'](body)
    },

    'broadcast-stop': async body => {
      const one = ours(body)
      if (one == null) return await broadcasts['broadcast-stop'](body)
      await stop(one, body.drop === true)
      return status(one)
    }
  }
}

/** The live actions a stack's fault server runs, FFmpeg under `nice`. */
export function stackTestPatternLive(options: {
  catalogue: () => MediaCatalogue
  index: () => Promise<MediaIndex>
  config: () => { ffmpegPath?: string; live?: Record<string, unknown> }
  broadcasts: Record<
    string,
    (body: Record<string, unknown>) => Promise<unknown>
  >
}): ReturnType<typeof testPatternLiveActions> {
  const { config } = options
  return testPatternLiveActions(
    {
      catalogue: options.catalogue,
      index: options.index,
      ffmpeg: () => config().ffmpegPath ?? 'ffmpeg',
      livePort: () => {
        const port = config().live?.port
        if (typeof port !== 'number') {
          throw new RemuxError(
            501,
            'the stack’s server config has no live port'
          )
        }
        return port
      },
      spawn: (file, args, { media }) => {
        const [nice, niceArgs] = belowTheStack(file, args)
        const child = spawn(nice, niceArgs, {
          stdio: ['ignore', 'pipe', 'pipe', media ? 'pipe' : 'ignore']
        })
        const { stdout, stderr } = child
        if (stdout == null || stderr == null) {
          throw new RemuxError(500, 'FFmpeg started with no output to read')
        }
        return {
          stdout,
          stderr,
          media: media ? (child.stdio[3] as Readable) : undefined,
          on: (event, listener) => child.on(event, listener),
          kill: signal => child.kill(signal)
        }
      },
      publisher: url => {
        const target = parseRtmpUrl(url)
        return new RtmpPublisher(
          connect({ host: target.host, port: target.port }),
          target,
          { flv: 'enhanced' }
        )
      },
      makeId: () =>
        `tp${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
      now: Date.now,
      log: line => {
        console.error(line)
      }
    },
    options.broadcasts
  )
}
