import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'

import { remuxToHls } from '../../src/server/media/ffmpeg'
import { putObjectFile } from '../../src/server/media/images'
import type { SpaceSettings } from '../../src/server/media/spacesHls'
import {
  contentTypeFor,
  eachInFlight,
  withSpaceRetry
} from '../../src/server/media/spacesVideo'
import { ANGLES, DURATION_SEC, patternArgs } from '../rigs/playback/testPattern'
import {
  type CommittedCatalogue,
  LAYOUTS,
  type MediaCatalogue,
  type MediaIndex,
  type MediaLayout,
  type PackagedLayout,
  patternKey,
  publicUrl,
  readCatalogue,
  recordingKey
} from './stackMedia'

/**
 * Makes the stack-media catalogue (`stackMedia.ts`) on a Mac, once:
 *
 *   node -r sucrase/register e2e/faults/stackMediaCatalogue.ts <command> --dir <dir>
 *     [--ffmpeg <FFmpeg with drawtext and VideoToolbox>] [--keys <dev Space keys>]
 *
 *   encode    the four test-pattern angles (`patternArgs`, hevc_videotoolbox,
 *             1080p60, `DURATION_SEC`, the clock counting from 0) and the
 *             recording (640x360 30 fps, h264_videotoolbox and a 440 Hz
 *             tone, an hour), each skipped when its file is there
 *   package   each angle remuxed by the app's own `remuxToHls` into both
 *             layouts, the recording beside them, and `index.json`, whose
 *             sha256 names the catalogue
 *   upload    every packaged object into the dev Space, public-read, under
 *             `e2e-fixtures/stack-media/<sha256>/`, unless one of that size
 *             is there; `index.json` last; then rewrites `mediaCatalogue.json`
 *   verify    every object's public URL answers its size
 *
 * The keys file holds the dev Space's `{ endpoint, region, bucket,
 * accessKeyId, secretAccessKey }`; it is read into memory and never printed.
 * Keep `<dir>` out of git and out of any synced folder: it holds about 25 GB.
 */

const run = promisify(execFile)

export const CATALOGUE_ROOT = 'e2e-fixtures/stack-media'

/** The recording's shape: the sponsor scenarios' synthetic clip, an hour of it. */
export const RECORDING = {
  name: 'recording.mp4',
  durationSec: 3600,
  width: 640,
  height: 360,
  fps: 30
} as const

/** FFmpeg's arguments for the recording, with VideoToolbox. */
export function recordingArgs(out: string): string[] {
  const { durationSec, width, height, fps } = RECORDING
  return [
    ...['-nostdin', '-hide_banner', '-loglevel', 'error', '-y'],
    ...['-f', 'lavfi', '-i'],
    `testsrc2=size=${width}x${height}:rate=${fps}:duration=${durationSec}`,
    ...['-f', 'lavfi', '-i'],
    `sine=frequency=440:sample_rate=48000:duration=${durationSec}`,
    ...['-c:v', 'h264_videotoolbox', '-profile:v', 'high', '-b:v', '600k'],
    ...['-g', String(2 * fps), '-pix_fmt', 'yuv420p'],
    ...['-c:a', 'aac', '-b:a', '64k', '-shortest'],
    ...['-movflags', '+faststart', out]
  ]
}

/** A playlist's length: the sum of its `#EXTINF`s. */
export function playlistSeconds(playlist: string): number {
  let total = 0
  for (const match of playlist.matchAll(/^#EXTINF:([\d.]+)/gm)) {
    total += Number(match[1])
  }
  return Math.round(total * 1000) / 1000
}

/** A packaged directory's files, by name and size, sorted, and its playlist's length. */
export function packagedLayout(dir: string): PackagedLayout {
  const files = readdirSync(dir)
    .filter(name => !name.startsWith('.'))
    .sort()
    .map((name): [string, number] => [name, statSync(join(dir, name)).size])
  return {
    durationSec: playlistSeconds(readFileSync(join(dir, 'video.m3u8'), 'utf8')),
    bytes: files.reduce((sum, [, bytes]) => sum + bytes, 0),
    files
  }
}

/** Every object of the index, by key relative to the catalogue's prefix, with its size. */
export function indexObjects(index: MediaIndex): Array<[string, number]> {
  const objects: Array<[string, number]> = []
  for (const [label, layouts] of Object.entries(index.testPattern.angles)) {
    for (const layout of LAYOUTS) {
      for (const [name, bytes] of layouts[layout]?.files ?? []) {
        objects.push([patternKey(label, layout, name), bytes])
      }
    }
  }
  objects.push([recordingKey(index.recording.name), index.recording.bytes])
  return objects
}

/**
 * The catalogue `mediaCatalogue.json` holds for an index of `bytes` whose sha256
 * is `sha256`: never the bucket, a cloud resource's name, which the stack's
 * fault server is given in its environment instead.
 */
export function catalogueFor(
  space: Pick<SpaceSettings, 'endpoint'>,
  sha256: string,
  bytes: number
): CommittedCatalogue {
  return {
    version: 1,
    source: {
      endpoint: space.endpoint,
      prefix: `${CATALOGUE_ROOT}/${sha256}`
    },
    index: { sha256, bytes }
  }
}

function option(argv: string[], name: string): string | undefined {
  const at = argv.indexOf(name)
  return at < 0 ? undefined : argv[at + 1]
}

async function encode(dir: string, ffmpeg: string): Promise<void> {
  mkdirSync(dir, { recursive: true })
  for (const label of ANGLES) {
    const out = join(dir, `${label}.mp4`)
    if (existsSync(out)) continue
    console.log(`encoding ${label}`)
    await run(
      ffmpeg,
      patternArgs({
        label,
        startMs: 0,
        durationSec: DURATION_SEC,
        out,
        fontfile: '/System/Library/Fonts/Menlo.ttc'
      }),
      { maxBuffer: 1 << 24 }
    )
  }
  const recording = join(dir, RECORDING.name)
  if (!existsSync(recording)) {
    console.log('encoding the recording')
    await run(ffmpeg, recordingArgs(recording), { maxBuffer: 1 << 24 })
  }
}

async function packageAll(dir: string, ffmpeg: string): Promise<string> {
  const out = join(dir, 'package')
  const angles: MediaIndex['testPattern']['angles'] = {}
  for (const label of ANGLES) {
    angles[label] = {}
    for (const layout of LAYOUTS) {
      const target = join(out, 'test-pattern', label, layout)
      if (!existsSync(join(target, 'master.m3u8'))) {
        mkdirSync(target, { recursive: true })
        console.log(`packaging ${label} as ${layout}`)
        await remuxToHls(ffmpeg, {
          input: join(dir, `${label}.mp4`),
          outDir: target,
          layout: layout satisfies MediaLayout
        })
      }
      angles[label][layout] = packagedLayout(target)
    }
  }
  const recordingDir = join(out, 'recording')
  mkdirSync(recordingDir, { recursive: true })
  copyFileSync(join(dir, RECORDING.name), join(recordingDir, RECORDING.name))
  const index: MediaIndex = {
    testPattern: {
      width: 1920,
      height: 1080,
      fps: 60,
      codecs: 'hvc1',
      durationSec: DURATION_SEC,
      angles
    },
    recording: {
      ...RECORDING,
      bytes: statSync(join(recordingDir, RECORDING.name)).size,
      codecs: 'avc1'
    }
  }
  const text = `${JSON.stringify(index, null, 1)}\n`
  writeFileSync(join(out, 'index.json'), text)
  const sha256 = createHash('sha256').update(text).digest('hex')
  console.log(`index.json ${Buffer.byteLength(text)} bytes, sha256 ${sha256}`)
  return sha256
}

async function upload(
  dir: string,
  keys: string,
  checkout: string
): Promise<void> {
  const space = JSON.parse(readFileSync(keys, 'utf8')) as SpaceSettings
  const out = join(dir, 'package')
  const text = readFileSync(join(out, 'index.json'))
  const sha256 = createHash('sha256').update(text).digest('hex')
  const committed = catalogueFor(space, sha256, text.byteLength)
  const catalogue: MediaCatalogue = {
    ...committed,
    source: { ...committed.source, bucket: space.bucket }
  }
  const index = JSON.parse(text.toString('utf8')) as MediaIndex
  const objects = indexObjects(index)
  let sent = 0
  let bytesSent = 0
  const started = Date.now()
  await eachInFlight(objects, 16, async ([key, bytes]) => {
    const there = await withSpaceRetry(
      async () =>
        await fetch(publicUrl(catalogue.source, key), {
          method: 'HEAD'
        })
    )
    if (there.ok && Number(there.headers.get('content-length')) === bytes)
      return
    await putObjectFile({
      space,
      key: `${catalogue.source.prefix}/${key}`,
      path: join(out, key),
      contentType: contentTypeFor(key),
      acl: 'public-read'
    })
    sent++
    bytesSent += bytes
    if (sent % 200 === 0) {
      console.log(
        `${sent} objects, ${(bytesSent / 2 ** 30).toFixed(2)} GiB in ${Math.round((Date.now() - started) / 1000)} s`
      )
    }
  })
  await putObjectFile({
    space,
    key: `${catalogue.source.prefix}/index.json`,
    path: join(out, 'index.json'),
    contentType: 'application/json',
    acl: 'public-read'
  })
  console.log(
    `uploaded ${sent} of ${objects.length} objects, ${(bytesSent / 2 ** 30).toFixed(2)} GiB, in ${Math.round((Date.now() - started) / 1000)} s`
  )
  writeFileSync(
    join(checkout, 'e2e', 'faults', 'mediaCatalogue.json'),
    `${JSON.stringify(committed, null, 2)}\n`
  )
  console.log(
    `wrote e2e/faults/mediaCatalogue.json: ${catalogue.source.prefix}`
  )
}

async function verify(
  dir: string,
  keys: string,
  checkout: string
): Promise<number> {
  const { bucket } = JSON.parse(readFileSync(keys, 'utf8')) as SpaceSettings
  const catalogue = readCatalogue(checkout, bucket)
  const index = JSON.parse(
    readFileSync(join(dir, 'package', 'index.json'), 'utf8')
  ) as MediaIndex
  const wrong: string[] = []
  await eachInFlight(
    [['index.json', catalogue.index.bytes], ...indexObjects(index)],
    16,
    async ([key, bytes]) => {
      const there = await withSpaceRetry(
        async () =>
          await fetch(publicUrl(catalogue.source, String(key)), {
            method: 'HEAD'
          })
      )
      const size = Number(there.headers.get('content-length'))
      if (!there.ok || size !== bytes)
        wrong.push(`${key}: ${there.status} ${size}`)
    }
  )
  for (const line of wrong.slice(0, 20)) console.log(line)
  console.log(`${wrong.length} wrong of ${indexObjects(index).length + 1}`)
  return wrong.length
}

async function main(argv: string[]): Promise<number> {
  const [command] = argv
  const dir = option(argv, '--dir')
  if (dir == null) throw new Error('--dir is needed')
  const ffmpeg = option(argv, '--ffmpeg') ?? 'ffmpeg'
  const checkout = join(__dirname, '..', '..')
  if (command === 'encode') await encode(dir, ffmpeg)
  else if (command === 'package') await packageAll(dir, ffmpeg)
  else if (command === 'upload') {
    const keys = option(argv, '--keys')
    if (keys == null) throw new Error('--keys is needed')
    await upload(dir, keys, checkout)
  } else if (command === 'verify') {
    const keys = option(argv, '--keys')
    if (keys == null) throw new Error('--keys is needed')
    return (await verify(dir, keys, checkout)) === 0 ? 0 : 1
  } else throw new Error('the command is encode, package, upload or verify')
  return 0
}

if (require.main === module) {
  main(process.argv.slice(2)).then(
    code => {
      process.exitCode = code
    },
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error))
      process.exitCode = 1
    }
  )
}
