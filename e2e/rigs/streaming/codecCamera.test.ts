import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'

import { expect } from 'chai'
import { describe, it } from 'mocha'
import { PNG } from 'pngjs'

import {
  avcParameterSetNals,
  configuredAvcInit
} from '../../../src/server/live/frameWallFixture'
import type { LiveCamera } from '../media/liveCamera'
import type { BroadcastStatus, StackMedia } from '../media/stackSpace'
import {
  CodecCameras,
  H264_1080,
  hideKey,
  initOf,
  listedSeconds,
  NO_HEVC_SCRIPT,
  playedOn,
  readFrame,
  readPage,
  withoutHevc
} from './codecCamera'

const URL = 'rtmp://ingest.example.test:1936/live/key-1'
const CAMERA: LiveCamera = { streamId: 'liv_1', videoId: 'vid_1', url: URL }
const over = (exit: number): BroadcastStatus => ({ events: [], exit })

/** Cameras over a stack whose answers the test gives. */
function cameras(options: {
  live?: () => Promise<{ id: string }>
  rows?: () => Array<Record<string, unknown>>
  names?: string[]
}): { at: CodecCameras; logged: string[]; asked: unknown[] } {
  const logged: string[] = []
  const asked: unknown[] = []
  const media = {
    testPatternLive: async (body: unknown) => {
      asked.push(body)
      return await (options.live ?? (async () => ({ id: 'tp1' })))()
    },
    broadcastStatus: async () => over(1),
    broadcastStop: async (id: string, how: unknown) => {
      asked.push([id, how])
      return over(143)
    },
    ingestFiles: async () => ({
      live: {},
      names: options.names ?? [],
      sizes: { 'init.mp4': 700 },
      master: ''
    })
  } as unknown as StackMedia
  const rows = options.rows ?? (() => [])
  return {
    logged,
    asked,
    at: new CodecCameras({
      media,
      control: {
        sql: async () => ({ rows: rows(), rowCount: rows().length })
      },
      api: 'https://x.test/api/v1',
      token: 't',
      gameId: 'gam_1',
      cameras: new Map([['Home', CAMERA]]),
      log: line => logged.push(line)
    })
  }
}

const messageOf = (error: unknown): string => (error as Error).message

describe('the codec cameras', function () {
  it('asks the stack for the send, and keeps the stream key out of what it says', async function () {
    const { at, asked, logged } = cameras({
      live: async () => {
        throw new Error(`no route to ${URL}`)
      }
    })
    const said = await at
      .send('Home', { ...H264_1080, seconds: 9 })
      .then(() => 'sent', messageOf)
    expect(said).equals(
      'no route to rtmp://ingest.example.test:1936/live/<key>'
    )
    expect(asked[0]).deep.equals({
      url: URL,
      label: 'Home',
      mode: 'encode',
      codec: 'h264',
      size: '1920x1080',
      seconds: 9
    })
    expect(logged.join('\n')).not.contains('key-1')
    expect(hideKey('nothing', '')).equals('nothing')
    expect(() => at.camera('Left')).throws('no camera Left')
  })

  it('takes a send cut off before its first pictures as a refusal, and no other failure', async function () {
    const row = { state: 'idle', last_error: 'TeamStation takes 720p' }
    const cut = cameras({
      live: async () => {
        throw new Error(
          'the test pattern ended (exit 1) before it sent anything: x'
        )
      },
      rows: () => [row]
    })
    const refusal = await cut.at.refused(
      'Home',
      { ...H264_1080, seconds: 9 },
      seen => seen.lastError === 'TeamStation takes 720p',
      1000
    )
    expect(refusal.shown).equals(true)
    expect(refusal.row).deep.equals({
      state: 'idle',
      lastError: 'TeamStation takes 720p'
    })
    const broken = cameras({
      live: async () => {
        throw new Error('the stack’s server config has no live port')
      },
      rows: () => [row]
    })
    expect(
      await broken.at
        .refused('Home', { ...H264_1080, seconds: 9 }, () => true, 1000)
        .then(() => 'refused', messageOf)
    ).contains('no live port')
    // A send that got going is watched until the ingest has ended it.
    const later = cameras({ rows: () => [] })
    const never = await later.at.refused(
      'Home',
      { ...H264_1080, seconds: 9 },
      () => false,
      0
    )
    expect(never.shown).equals(false)
    expect(never.row).deep.equals({ state: 'missing', lastError: null })
  })

  it('lists the work files with their sizes, and drops a camera when asked', async function () {
    const { at, asked } = cameras({
      names: ['.writer-init.mp4', 'init.mp4', 'seg-1.m4s']
    })
    expect(await at.workFiles('Home')).deep.equals([
      'init.mp4:700',
      'seg-1.m4s:gone'
    ])
    await at.stop('tp1', { drop: true })
    expect(asked).deep.equals([['tp1', { drop: true }]])
  })

  it('reads the served init segment and the listed length through a master', async function () {
    const init = configuredAvcInit(avcParameterSetNals(0))
    // The fixture's sample entry has no size: 1280 by 720, 24 bytes into it.
    const entry = init.indexOf('avc1', 0, 'latin1') + 4
    init.writeUInt16BE(1280, entry + 24)
    init.writeUInt16BE(720, entry + 26)
    const files: Record<string, string | Buffer> = {
      'https://x.test/a/master.m3u8':
        '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nindex.m3u8\n',
      'https://x.test/a/index.m3u8':
        '#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:2.5,\na.m4s\n#EXTINF:4,\nb.m4s\n',
      'https://x.test/a/init.mp4': init,
      'https://x.test/empty.m3u8': '#EXTM3U\n'
    }
    const fetchFn = (async (url: string) => {
      const body = files[url]
      return new Response(
        body == null
          ? null
          : typeof body === 'string'
            ? body
            : new Uint8Array(body),
        { status: body == null ? 404 : 200 }
      )
    }) as typeof fetch
    const url = 'https://x.test/a/master.m3u8'
    expect(await listedSeconds(url, fetchFn)).equals(6.5)
    const read = await initOf(url, fetchFn)
    expect(read?.codec).matches(/^avc1\./)
    expect(read).deep.include({ width: 1280, height: 720 })
    expect(await initOf('https://x.test/empty.m3u8', fetchFn)).equals(null)
    expect(
      await initOf('https://x.test/none', fetchFn).catch(messageOf)
    ).contains('answered 404')
  })

  it("reads a page's JSON through Mason's step, and says what a page that gave none answered", async function () {
    const asked: string[] = []
    const page = (data: unknown): Parameters<typeof readPage>[0] => ({
      evalBrowserScript: async ({ script }) => {
        asked.push(script)
        return { data }
      }
    })
    expect(await readPage(page('{"h264":true}'), 'X')).deep.equals({
      h264: true
    })
    expect(await readPage(page('null'), 'X')).equals(null)
    expect(asked).deep.equals(['return X', 'return X'])
    expect(await readPage(page(undefined), 'X').catch(messageOf)).equals(
      'the page answered undefined'
    )
  })

  it('takes HEVC away from each page a browser opens, after it has opened, and nothing else', async function () {
    const did: string[] = []
    const media = { isTypeSupported: (_type: string) => true }
    const m = {
      openLink: async ({ link }: { link: string }) => {
        did.push(link)
        media.isTypeSupported = () => true
        return 'opened'
      },
      evalBrowserScript: async ({ script }: { script: string }) => {
        did.push('script')
        return {
          data: runInNewContext(`(() => { ${script} })()`, {
            MediaSource: media
          })
        }
      }
    }
    withoutHevc(m)
    for (const link of ['https://x.test/a', 'https://x.test/b']) {
      expect(await m.openLink({ link })).equals('opened')
      expect(media.isTypeSupported('video/mp4; codecs="hvc1.1"')).equals(false)
      expect(media.isTypeSupported('video/mp4; codecs="hev1.1"')).equals(false)
      expect(media.isTypeSupported('video/mp4; codecs="avc1.64"')).equals(true)
    }
    expect(did).deep.equals([
      'https://x.test/a',
      'script',
      'https://x.test/b',
      'script'
    ])
    expect(NO_HEVC_SCRIPT).not.contains('avc1')
  })

  it('reads a counter whose digits the matcher does not know with tesseract', async function () {
    const dir = mkdtempSync(join(tmpdir(), 'read-frame-'))
    const cut = join(dir, 'cut.png')
    /** ffmpeg leaves a cut no digit matches; tesseract says `text` of it. */
    const read = async (text: string): Promise<number | null> =>
      await readFrame(
        'a.png',
        { x: 0, y: 0, w: 9, h: 9 },
        cut,
        (file, args) => {
          if (args.at(-1) === cut) {
            const blank = new PNG({ width: 400, height: 200 })
            blank.data.fill(255)
            writeFileSync(cut, PNG.sync.write(blank))
            return { status: 0, stdout: '', stderr: '' }
          }
          expect(args[0], file).equals(cut)
          return { status: 0, stdout: text, stderr: '' }
        }
      )
    try {
      expect(await read('0003112\n')).equals(3112)
      expect(await read('00031\n')).equals(null)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('calls a video playing only when its time and its frames both move', function () {
    const read = {
      currentTime: 10,
      paused: false,
      readyState: 4,
      frames: 300
    }
    const after = { ...read, currentTime: 13, frames: 390 }
    expect(playedOn(read, after)).equals(true)
    expect(playedOn(read, { ...after, frames: 300 })).equals(false)
    expect(playedOn(read, { ...after, paused: true })).equals(false)
    expect(playedOn(read, { ...after, currentTime: 10.5 })).equals(false)
    expect(playedOn(null, after)).equals(false)
  })
})
