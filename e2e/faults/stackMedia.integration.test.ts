import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import type { Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { after, before, describe, it } from 'mocha'

import { startFakeSpace } from '../../src/server/dev/fakeSpace'
import { copyObject, putObjectFile } from '../../src/server/media/images'
import type { SpaceSettings } from '../../src/server/media/spacesHls'
import {
  listSpaceObjectEntries,
  withSpaceRetry
} from '../../src/server/media/spacesVideo'
import type { StackDatabase } from './database'
import { generatedMediaActions } from './generatedMedia'
import { PagesStandIn } from './pages'
import { runBelowTheStack } from './remux'
import {
  indexReader,
  type MediaCatalogue,
  type MediaIndex,
  stackMediaActions
} from './stackMedia'

const FFMPEG = process.env.TS_FFMPEG ?? 'ffmpeg'
const FFPROBE = FFMPEG.replace(/ffmpeg$/, 'ffprobe')

function probe(file: string): Record<string, unknown> {
  return JSON.parse(
    execFileSync(
      FFPROBE,
      [
        ...['-v', 'error', '-show_entries'],
        'stream=codec_name,width,height,r_frame_rate:format=duration',
        ...['-of', 'json', file]
      ],
      { encoding: 'utf8' }
    )
  ) as Record<string, unknown>
}

describe('the stack’s media, with FFmpeg and a Space stand-in', function () {
  this.timeout(120_000)
  const root = mkdtempSync(join(tmpdir(), 'stack-media-integration-'))
  const servers: Server[] = []
  after(async function () {
    for (const server of servers) {
      await new Promise(resolve => server.close(resolve))
    }
    rmSync(root, { recursive: true, force: true })
  })

  it('makes a still, a clip and a blob a scenario can upload', async function () {
    const pages = new PagesStandIn()
    const actions = generatedMediaActions({
      scratch: root,
      pages,
      ffmpeg: () => FFMPEG,
      run: async (file, args) => await runBelowTheStack(file, args)
    })
    const files: Record<string, string> = {}
    const serveFile = pages.serveFile.bind(pages)
    pages.serveFile = (path, file, type) => {
      files[path] = file
      serveFile(path, file, type)
    }
    const still = (await actions.still({
      width: 1920,
      height: 224,
      source: 'testsrc2',
      path: '/m/background.png'
    })) as { bytes: number }
    const png = readFileSync(files['/m/background.png'])
    expect(png.subarray(1, 4).toString('latin1')).equals('PNG')
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).deep.equals([
      1920, 224
    ])
    expect(still.bytes).equals(png.byteLength)
    await actions.still({
      width: 128,
      height: 128,
      source: 'color=c=orange',
      path: '/m/logo.png'
    })
    expect(readFileSync(files['/m/logo.png']).readUInt32BE(16)).equals(128)

    await actions.clip({
      width: 1280,
      height: 720,
      fps: 61,
      seconds: 2,
      path: '/m/clip.mp4'
    })
    const clip = probe(files['/m/clip.mp4']) as {
      streams: Array<Record<string, unknown>>
      format: { duration: string }
    }
    expect(clip.streams[0]).deep.include({
      codec_name: 'h264',
      width: 1280,
      height: 720,
      r_frame_rate: '61/1'
    })
    expect(clip.streams[1]).deep.include({ codec_name: 'aac' })
    expect(Number(clip.format.duration)).closeTo(2, 0.1)

    const blob = (await actions.blob({
      bytes: 5_000_000,
      path: '/m/big.mp4'
    })) as {
      bytes: number
    }
    expect(blob.bytes).equals(5_000_000)
  })

  describe('a test pattern copied from the catalogue', function () {
    const dev: SpaceSettings = {
      endpoint: '',
      region: 'sfo3',
      bucket: 'dev-media',
      accessKeyId: 'DEV',
      secretAccessKey: 'dev-secret',
      pathStyle: true
    }
    const stack: SpaceSettings = {
      endpoint: '',
      region: 'sfo3',
      bucket: 'stack-media-test',
      accessKeyId: 'STACK',
      secretAccessKey: 'stack-secret',
      pathStyle: true
    }
    let catalogue: MediaCatalogue
    const rows: unknown[][] = []

    before(async function () {
      for (const space of [dev, stack]) {
        const started = await startFakeSpace({
          space,
          dir: join(root, space.bucket)
        })
        servers.push(started.server)
        space.endpoint = started.url
      }
      // A packaged angle: a real remux of a second of pattern.
      const angle = join(root, 'angle')
      mkdirSync(angle, { recursive: true })
      execFileSync(FFMPEG, [
        ...['-hide_banner', '-loglevel', 'error', '-f', 'lavfi'],
        ...['-i', 'testsrc2=size=320x180:rate=30:duration=2'],
        ...['-c:v', 'libx264', '-preset', 'ultrafast', '-g', '30', '-f', 'hls'],
        ...[
          '-hls_time',
          '1',
          '-hls_segment_type',
          'fmp4',
          '-hls_playlist_type'
        ],
        ...['vod', '-hls_fmp4_init_filename', 'init.mp4'],
        ...['-hls_segment_filename', join(angle, 'seg%06d.m4s')],
        join(angle, 'video.m3u8')
      ])
      writeFileSync(join(angle, 'master.m3u8'), '#EXTM3U\n')
      const names = execFileSync('ls', [angle], { encoding: 'utf8' })
        .trim()
        .split('\n')
      const files = names.map((name): [string, number] => [
        name,
        readFileSync(join(angle, name)).byteLength
      ])
      const prefix = 'e2e-fixtures/stack-media/test'
      for (const [name] of files) {
        await putObjectFile({
          space: dev,
          key: `${prefix}/test-pattern/Home/segments/${name}`,
          path: join(angle, name),
          contentType: 'application/octet-stream',
          acl: 'public-read'
        })
      }
      const index: MediaIndex = {
        testPattern: {
          width: 320,
          height: 180,
          fps: 30,
          codecs: 'avc1',
          durationSec: 2,
          angles: {
            Home: {
              segments: {
                durationSec: 2,
                bytes: files.reduce((sum, [, bytes]) => sum + bytes, 0),
                files
              }
            }
          }
        },
        recording: {
          name: 'recording.mp4',
          bytes: 1,
          durationSec: 1,
          width: 1,
          height: 1,
          fps: 1,
          codecs: 'avc1'
        }
      }
      const text = JSON.stringify(index)
      writeFileSync(join(root, 'index.json'), text)
      await putObjectFile({
        space: dev,
        key: `${prefix}/index.json`,
        path: join(root, 'index.json'),
        contentType: 'application/json',
        acl: 'public-read'
      })
      catalogue = {
        version: 1,
        source: {
          endpoint: dev.endpoint,
          bucket: dev.bucket,
          prefix,
          pathStyle: true
        },
        index: {
          sha256: createHash('sha256').update(text).digest('hex'),
          bytes: text.length
        }
      }
    })

    it('reads each public object into the stack’s Space, copies it to the video, and writes its row', async function () {
      const database: StackDatabase = {
        query: async (text, values) => {
          if (text.includes('INSERT')) rows.push(values)
          return { rows: [], rowCount: 0 }
        },
        close: async () => undefined
      }
      const scratch = join(root, 'scratch')
      mkdirSync(scratch, { recursive: true })
      let ids = 0
      const actions = stackMediaActions({
        catalogue: () => catalogue,
        index: indexReader(() => catalogue, fetch),
        space: () => stack,
        database,
        fetch,
        // The stand-in copies within one bucket only, as a key of one bucket does.
        copyAcross: async () => false,
        copyWithin: copyObject,
        putFile: putObjectFile,
        list: async (space, prefix) =>
          await listSpaceObjectEntries(space, prefix),
        retry: async work => await withSpaceRetry(work),
        ffmpeg: () => FFMPEG,
        run: runBelowTheStack,
        scratch,
        makeVideoId: () => `vid_${++ids}`,
        makeSecret: () => '0123456789abcdef0123456789abcdef',
        makeJobId: () => `mj${++ids}`,
        now: Date.now,
        log: () => undefined
      })
      const made = (await actions['test-pattern']({
        gameId: 'gam_1',
        label: 'Home',
        startAt: '2026-12-02T10:00:00Z',
        seconds: 2
      })) as { videoId: string; objects: number; staged: number }
      expect(made.staged).equals(made.objects)
      const copied = await listSpaceObjectEntries(
        stack,
        `videos/${made.videoId}-0123456789abcdef0123456789abcdef/`
      )
      expect(copied.map(entry => entry.key.split('/').pop())).include.members([
        'init.mp4',
        'master.m3u8',
        'video.m3u8',
        'seg000000.m4s'
      ])
      // The pieces are public, as an upload's are; the playlists are not.
      const base = `${stack.endpoint}/${stack.bucket}/videos/${made.videoId}-0123456789abcdef0123456789abcdef`
      expect((await fetch(`${base}/seg000000.m4s`)).status).equals(200)
      expect((await fetch(`${base}/video.m3u8`)).status).equals(403)
      expect(rows).length(1)
    })
  })
})
