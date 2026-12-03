import { mkdtempSync, statSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { PagesStandIn } from './pages'
import { RemuxError } from './remux'

/**
 * Small generated files a scenario uploads, made on the stack and served on
 * its pages stand-in, as `programme` is, so no test runs FFmpeg itself:
 * actions of the fault server's `remux` route (`remux.ts`), whose client is
 * `e2e/rigs/media/stackSpace.ts`.
 *
 *   still { width, height, source, path }
 *         one PNG picture of the lavfi `source` (`color=c=orange`,
 *         `testsrc2`, `smptebars`, …) at that size → { path, bytes }
 *   clip  { width, height, fps, seconds, path, sound? }
 *         the moving test pattern as an H.264 MP4 (yuv420p, index first),
 *         with a tone unless `sound: false` → { path, bytes }
 *   blob  { bytes, path }
 *         a file of exactly that many zero bytes, for a size limit
 *         → { path, bytes }
 *
 * The clip is encoded here, under `nice` and on two threads, with libx264
 * ultrafast: a minute of 1080p30 takes seconds, so a catalogue copy would
 * cost more than it saves. Its sizes and rates are the caller's, which no
 * catalogue could list ahead.
 */

export interface GeneratedDeps {
  scratch: string
  pages: PagesStandIn
  ffmpeg: () => string
  /** FFmpeg, run below the stack's own work. */
  run: (file: string, args: string[]) => Promise<{ stdout: string }>
}

const PATH = /^\/[A-Za-z0-9._/-]{1,200}$/
/** The lavfi sources a still may be drawn from. */
const SOURCE =
  /^(color=c=(0x[0-9A-Fa-f]{6}|[a-z]{1,20})|testsrc2?|smpte(hd)?bars|rgbtestsrc|yuvtestsrc)$/
/** The largest picture side, and the longest clip. */
const MAX_SIDE = 4096
const MAX_CLIP_SECONDS = 600
/** A blob's limit: a little over a gibibyte. */
const MAX_BLOB = 1100 * 1024 * 1024

function bad(message: string): never {
  throw new RemuxError(400, message)
}

function whole(
  body: Record<string, unknown>,
  name: string,
  min: number,
  max: number
): number {
  const value = body[name]
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < min ||
    value > max
  ) {
    bad(`${name} is a whole number, ${min} to ${max}`)
  }
  return value
}

function servedAt(body: Record<string, unknown>): string {
  const path = body.path
  if (typeof path !== 'string' || !PATH.test(path)) {
    bad('path is a path on the pages stand-in, /…')
  }
  return path
}

/** FFmpeg's arguments for a still of `source` at `width`×`height`. */
export function stillArgs(
  source: string,
  width: number,
  height: number,
  out: string
): string[] {
  return [
    ...['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi'],
    ...[
      '-i',
      `${source}${source.includes('=') ? ':' : '='}size=${width}x${height}`
    ],
    ...['-frames:v', '1', '-update', '1', out]
  ]
}

/** FFmpeg's arguments for an H.264 clip of the test pattern. */
export function clipArgs(options: {
  width: number
  height: number
  fps: number
  seconds: number
  sound: boolean
  out: string
}): string[] {
  const { width, height, fps, seconds, sound, out } = options
  return [
    ...['-hide_banner', '-loglevel', 'error', '-y', '-filter_threads', '2'],
    ...['-f', 'lavfi', '-i'],
    `testsrc2=size=${width}x${height}:rate=${fps}:duration=${seconds}`,
    ...(sound
      ? [
          ...['-f', 'lavfi', '-i'],
          `sine=frequency=440:sample_rate=48000:duration=${seconds}`
        ]
      : []),
    ...['-c:v', 'libx264', '-preset', 'ultrafast', '-threads', '2'],
    // ultrafast alone sent a minute of 1080p30 at 15.7 Mbit/s (118 MB),
    // nearly a sample video's 120 MB cap: 6 Mbit/s at most keeps it 45 MB.
    ...['-maxrate', '6M', '-bufsize', '12M'],
    ...['-pix_fmt', 'yuv420p', '-g', String(Math.max(1, 2 * fps))],
    ...(sound ? ['-c:a', 'aac', '-b:a', '64k', '-shortest'] : ['-an']),
    ...['-movflags', '+faststart', out]
  ]
}

/** The generated-media actions over `deps`, by action name. */
export function generatedMediaActions(
  deps: GeneratedDeps
): Record<string, (body: Record<string, unknown>) => Promise<unknown>> {
  const fileFor = (name: string): string =>
    join(mkdtempSync(join(deps.scratch, `${name}-`)), name)
  const serve = (path: string, file: string, type: string): unknown => {
    deps.pages.serveFile(path, file, type)
    return { path, bytes: statSync(file).size }
  }
  return {
    still: async body => {
      const width = whole(body, 'width', 1, MAX_SIDE)
      const height = whole(body, 'height', 1, MAX_SIDE)
      const source = body.source
      if (typeof source !== 'string' || !SOURCE.test(source)) {
        bad(
          'source is a lavfi source: color=c=<name or 0xRRGGBB>, testsrc, testsrc2, smptebars, smptehdbars, rgbtestsrc or yuvtestsrc'
        )
      }
      const path = servedAt(body)
      const file = fileFor('still.png')
      await deps.run(deps.ffmpeg(), stillArgs(source, width, height, file))
      return serve(path, file, 'image/png')
    },

    clip: async body => {
      const width = whole(body, 'width', 2, MAX_SIDE)
      const height = whole(body, 'height', 2, MAX_SIDE)
      if (width % 2 !== 0 || height % 2 !== 0) {
        bad('width and height are even, as yuv420p needs')
      }
      const fps = whole(body, 'fps', 1, 120)
      const seconds = whole(body, 'seconds', 1, MAX_CLIP_SECONDS)
      if (body.sound != null && typeof body.sound !== 'boolean') {
        bad('sound is true or false')
      }
      const path = servedAt(body)
      const file = fileFor('clip.mp4')
      await deps.run(
        deps.ffmpeg(),
        clipArgs({
          width,
          height,
          fps,
          seconds,
          sound: body.sound !== false,
          out: file
        })
      )
      return serve(path, file, 'video/mp4')
    },

    blob: async body => {
      const bytes = whole(body, 'bytes', 0, MAX_BLOB)
      const path = servedAt(body)
      const file = fileFor('blob.bin')
      const handle = await open(file, 'w')
      try {
        await handle.truncate(bytes)
      } finally {
        await handle.close()
      }
      return serve(path, file, 'application/octet-stream')
    }
  }
}

/** The generated-media actions a stack's fault server runs, FFmpeg under `nice`. */
export function stackGeneratedMedia(options: {
  pages: PagesStandIn
  config: () => { ffmpegPath?: string }
  run: (file: string, args: string[]) => Promise<{ stdout: string }>
}): ReturnType<typeof generatedMediaActions> {
  return generatedMediaActions({
    scratch: mkdtempSync(join(tmpdir(), 'e2e-generated-')),
    pages: options.pages,
    ffmpeg: () => options.config().ffmpegPath ?? 'ffmpeg',
    run: options.run
  })
}
