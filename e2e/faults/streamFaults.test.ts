import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse
} from 'node:http'
import type { AddressInfo } from 'node:net'

import { expect } from 'chai'
import { after, afterEach, before, beforeEach, describe, it } from 'mocha'

import { type FaultProxy, startFaultProxy } from './proxy'
import {
  isMediaPlaylist,
  rewritePlaylist,
  STREAM_IDLE_MS,
  STREAM_ROUTE,
  StreamInjector,
  stripToVideo,
  videoTrackIdOf
} from './streamFaults'

// Hand-built ISO-BMFF: just the boxes the strip reads, and room for the rest.
const u32 = (n: number): Buffer => {
  const b = Buffer.alloc(4)
  b.writeUInt32BE(n >>> 0)
  return b
}
const u64 = (n: number): Buffer => {
  const b = Buffer.alloc(8)
  b.writeBigUInt64BE(BigInt(n))
  return b
}
const box = (type: string, ...kids: Buffer[]): Buffer => {
  const body = Buffer.concat(kids)
  const head = Buffer.alloc(8)
  head.writeUInt32BE(8 + body.length)
  head.write(type, 4, 'latin1')
  return Buffer.concat([head, body])
}
const full = (
  type: string,
  version: number,
  flags: number,
  ...payload: Buffer[]
): Buffer => box(type, u32(((version << 24) | flags) >>> 0), ...payload)

const tkhd = (id: number): Buffer =>
  full(
    'tkhd',
    0,
    7,
    u32(0),
    u32(0),
    u32(id),
    u32(0),
    u32(1000),
    Buffer.alloc(60)
  )
const hdlr = (handler: string): Buffer =>
  full(
    'hdlr',
    0,
    0,
    u32(0),
    Buffer.from(handler),
    Buffer.alloc(12),
    Buffer.from('h\0')
  )
const trak = (id: number, handler: string): Buffer =>
  box(
    'trak',
    tkhd(id),
    box('edts', full('elst', 0, 0, u32(1), u32(1000), u32(1024), u32(0x10000))),
    box(
      'mdia',
      full('mdhd', 0, 0, u32(0), u32(0), u32(15360), u32(0), u32(0)),
      hdlr(handler)
    )
  )
const trex = (id: number): Buffer =>
  full('trex', 0, 0, u32(id), u32(1), u32(0), u32(0), u32(0))
const VIDEO_TRAK = trak(1, 'vide')
const INIT = Buffer.concat([
  box('ftyp', Buffer.from('isom\0\0\x02\0isomiso6')),
  box(
    'moov',
    full('mvhd', 0, 0, Buffer.alloc(96)),
    VIDEO_TRAK,
    trak(2, 'soun'),
    box('mvex', trex(1), trex(2))
  )
])

interface TrafShape {
  track: number
  tfhdFlags?: number
  trunFlags?: number
  offset?: number
  tfdt?: number
}
const traf = (shape: TrafShape): Buffer =>
  box(
    'traf',
    full(
      'tfhd',
      0,
      shape.tfhdFlags ?? 0x020038,
      u32(shape.track),
      u32(0),
      u32(0),
      u32(0)
    ),
    full('tfdt', 1, 0, u64(shape.tfdt ?? 0)),
    full(
      'trun',
      0,
      shape.trunFlags ?? 0xa05,
      u32(1),
      ...(((shape.trunFlags ?? 0xa05) & 1) !== 0
        ? [u32(shape.offset ?? 0)]
        : []),
      u32(0)
    )
  )
const moof = (seq: number, ...trafs: Buffer[]): Buffer =>
  box('moof', full('mfhd', 0, 0, u32(seq)), ...trafs)
const sidx = (): Buffer => full('sidx', 0, 0, Buffer.alloc(24))
const mdat = (fill: number): Buffer => box('mdat', Buffer.alloc(16, fill))

/** A segment: a sidx, then a moof of video and audio whose offsets point into its mdat. */
function segment(
  tfdt: number,
  options: { video?: Partial<TrafShape>; audio?: Partial<TrafShape> } = {}
): Buffer {
  const shape = (offset: number): Buffer =>
    moof(
      1,
      traf({ track: 1, tfdt, offset, ...options.video }),
      traf({ track: 2, tfdt: tfdt / 4, offset: offset + 8, ...options.audio })
    )
  const size = shape(0).length
  return Buffer.concat([sidx(), shape(size + 8), mdat(7)])
}

/** The boxes along `path` (`moof/traf/trun` …), each as its bytes. */
function find(
  buf: Buffer,
  path: string[],
  start = 0,
  end = buf.length
): Buffer[] {
  const out: Buffer[] = []
  let at = start
  while (at + 8 <= end) {
    const size = buf.readUInt32BE(at)
    const type = buf.toString('latin1', at + 4, at + 8)
    if (type === path[0]) {
      if (path.length === 1) out.push(buf.subarray(at, at + size))
      else out.push(...find(buf, path.slice(1), at + 8, at + size))
    }
    at += size
  }
  return out
}
const top = (buf: Buffer): string[] => {
  const types: string[] = []
  for (let at = 0; at + 8 <= buf.length; at += buf.readUInt32BE(at))
    types.push(buf.toString('latin1', at + 4, at + 8))
  return types
}
const trafIds = (buf: Buffer): number[] =>
  find(buf, ['moof', 'traf', 'tfhd']).map(b => b.readUInt32BE(12))
const dataOffsets = (buf: Buffer): number[] =>
  find(buf, ['moof', 'traf', 'trun']).map(b => b.readInt32BE(16))
const tfdts = (buf: Buffer): number[] =>
  find(buf, ['moof', 'traf', 'tfdt']).map(b => Number(b.readBigUInt64BE(12)))

async function listen(server: Server): Promise<number> {
  return await new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      resolve((server.address() as AddressInfo).port)
    })
  })
}

describe('the stream injector', function () {
  let api: Server
  let space: Server
  let proxy: FaultProxy
  let injector: StreamInjector
  let spaceUrl: string
  const lines: string[] = []
  /** What the Space was asked for: the path with its query, and the Range. */
  const asked: Array<{ url: string; range?: string }> = []
  const files = new Map<string, Buffer>()
  /** How the Space answers a Range: as asked, ignoring it, or with the wrong length. */
  let rangeMode: 'honour' | 'ignore' | 'short' = 'honour'
  const playlists = new Map<string, string>()
  let target: string
  /** The injector's clock, for how long a playlist went untouched. */
  let now = 0
  /** While set, the Space and the API answer only once it settles. */
  let gate: Promise<void> | undefined
  /** Holds the Space's and the API's answers; the returned function lets them go. */
  const holdAnswers = (): (() => void) => {
    let release = (): void => undefined
    gate = new Promise(resolve => {
      release = () => {
        gate = undefined
        resolve()
      }
    })
    return release
  }
  /** Resolves once the Space or the API has been asked something, with the gate up. */
  let waiting: (() => void) | undefined
  const askedWhileHeld = async (): Promise<void> => {
    await new Promise<void>(resolve => {
      waiting = resolve
    })
  }
  const afterGate = async (): Promise<void> => {
    if (gate == null) return
    waiting?.()
    await gate
  }

  before(async function () {
    space = createServer((req, res) => {
      afterGate()
        .then(() => {
          spaceAnswers(req, res)
        })
        .catch(() => undefined)
    })
    const spaceAnswers = (req: IncomingMessage, res: ServerResponse): void => {
      const url = req.url ?? '/'
      asked.push({
        url,
        ...(req.headers.range == null ? {} : { range: req.headers.range })
      })
      const file = files.get(new URL(url, 'http://space').pathname)
      if (file == null) {
        res.writeHead(403)
        res.end('denied')
        return
      }
      const range = /bytes=(\d+)-(\d+)/.exec(req.headers.range ?? '')
      if (range == null || rangeMode === 'ignore') {
        res.writeHead(200, { 'content-type': 'video/mp4' })
        res.end(file)
        return
      }
      const slice = file.subarray(Number(range[1]), Number(range[2]) + 1)
      res.writeHead(206, { 'content-type': 'video/mp4' })
      res.end(rangeMode === 'short' ? slice.subarray(1) : slice)
    }
    spaceUrl = `http://127.0.0.1:${await listen(space)}`
    api = createServer((req, res) => {
      afterGate()
        .then(() => {
          apiAnswers(req, res)
        })
        .catch(() => undefined)
    })
    const apiAnswers = (req: IncomingMessage, res: ServerResponse): void => {
      const path = new URL(req.url ?? '/', 'http://api').pathname
      const text = playlists.get(path)
      if (text != null) {
        res.writeHead(200, {
          'content-type': 'application/vnd.apple.mpegurl',
          etag: '"x"'
        })
        res.end(text)
        return
      }
      if (path === '/api/v1/videos/missing/hls/index.m3u8') {
        res.writeHead(404, { 'content-type': 'text/plain' })
        res.end('gone')
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{"teams":[{"name":"Hawks"}]}')
    }
    target = `http://127.0.0.1:${await listen(api)}`
  })

  // A fresh injector each test: its table outlives every fault change.
  beforeEach(async function () {
    now = 0
    injector = new StreamInjector({
      target,
      injections: () => proxy.injections,
      log: line => lines.push(line),
      now: () => now
    })
    proxy = await startFaultProxy({
      target,
      stream: injector,
      control: (req: IncomingMessage, res: ServerResponse) => {
        const n = /^\/__e2e\/stream\/([^/]+)\/(\d+)(?:\/[^/]+)?$/.exec(
          req.url ?? ''
        )
        if (n == null) return false
        injector.serve(req, res, Number(n[2]), n[1])
        return true
      }
    })
  })

  after(async function () {
    api.close()
    space.closeAllConnections()
    space.close()
  })

  afterEach(async function () {
    proxy.setFault(null)
    await proxy.close()
    gate = undefined
    waiting = undefined
    lines.length = 0
    asked.length = 0
    files.clear()
    playlists.clear()
    rangeMode = 'honour'
  })

  const signed = (name: string): string =>
    `${spaceUrl}/videos/v1/${name}?X-Amz-Signature=secret${name}`
  const segmentsPlaylist = (ended: boolean): string =>
    [
      '#EXTM3U',
      '#EXT-X-VERSION:7',
      '#EXT-X-TARGETDURATION:2',
      `#EXT-X-MAP:URI="${signed('init.mp4')}"`,
      '#EXTINF:2.0,',
      signed('src0.m4s'),
      '#EXTINF:2.0,',
      signed('src1.m4s'),
      ...(ended ? ['#EXT-X-ENDLIST'] : []),
      ''
    ].join('\n')
  const serveSegments = (ended = true): void => {
    playlists.set('/api/v1/videos/v1/hls/index.m3u8', segmentsPlaylist(ended))
    files.set('/videos/v1/init.mp4', INIT)
    files.set('/videos/v1/src0.m4s', segment(0))
    files.set('/videos/v1/src1.m4s', segment(30720))
  }
  const get = async (
    path: string,
    headers: Record<string, string> = {}
  ): Promise<{ status: number; body: Buffer; headers: Headers }> => {
    const reply = await fetch(`${proxy.url}${path}`, { headers })
    return {
      status: reply.status,
      body: Buffer.from(await reply.arrayBuffer()),
      headers: reply.headers
    }
  }
  const streamUris = (text: string): string[] =>
    text.split('\n').filter(line => line.startsWith(STREAM_ROUTE))

  it('knows a media playlist from the master and from anything else', function () {
    expect(isMediaPlaylist('/api/v1/videos/v1/hls/index.m3u8')).equals(true)
    expect(isMediaPlaylist('/api/v1/videos/v1/hls/video.m3u8')).equals(true)
    expect(isMediaPlaylist('/api/v1/videos/v1/hls/master.m3u8')).equals(false)
    expect(isMediaPlaylist('/api/v1/teams')).equals(false)
  })

  for (const fault of ['frozen-video', 'no-audio']) {
    for (const ended of [false, true]) {
      it(`rewrites every map and segment URI of a ${ended ? 'recording' : 'live'} playlist under ${fault}, recording no query`, async function () {
        serveSegments(ended)
        proxy.setFault(fault)
        const reply = await get('/api/v1/videos/v1/hls/index.m3u8?t=token123')
        const text = reply.body.toString()
        expect(reply.status).equals(200)
        expect(reply.headers.get('cache-control')).equals('no-store')
        expect(reply.headers.get('etag')).equals(null)
        // Each URI keeps its file's name, for a reader of the playlist.
        expect(text).includes(`#EXT-X-MAP:URI="${injector.uri(0)}/init.mp4"`)
        expect(streamUris(text)).deep.equals([
          `${injector.uri(1)}/src0.m4s`,
          `${injector.uri(2)}/src1.m4s`
        ])
        expect(text).not.includes('http')
        expect(text.includes('#EXT-X-ENDLIST')).equals(ended)
        expect(injector.size).equals(3)
        // The presigned query stays in the table: the Space is asked with it.
        // The URI as the playlist names it, its file's name on the end.
        await get(`${injector.uri(0)}/init.mp4`)
        expect(asked[0].url).equals(
          '/videos/v1/init.mp4?X-Amz-Signature=secretinit.mp4'
        )
        // Only an answer the fault changed is an injection: no-audio strips
        // the map, frozen-video answers it as it came.
        const stripped = fault === 'no-audio'
        expect(proxy.injections.map(row => [row.fault, row.path])).deep.equals([
          [fault, '/api/v1/videos/v1/hls/index.m3u8'],
          ...(stripped ? [[fault, '/__e2e/stream/0']] : [])
        ])
        expect(lines).deep.equals([
          `stream ${fault} playlist /api/v1/videos/v1/hls/index.m3u8 2`,
          `stream ${fault} served 0${stripped ? ' stripped' : ''}`
        ])
        expect(proxy.errors).deep.equals([])
        for (const line of [...lines, ...proxy.injections.map(row => row.path)])
          expect(line).not.match(/[?]|token|secret|Signature/)
      })
    }
  }

  it('rewrites a delta update’s map and segments, and leaves its skip and date lines as they came', async function () {
    const kept = [
      '#EXT-X-SERVER-CONTROL:CAN-SKIP-UNTIL=120',
      '#EXT-X-PROGRAM-DATE-TIME:2026-11-27T10:00:00.000Z',
      '#EXT-X-SKIP:SKIPPED-SEGMENTS=40',
      '#EXT-X-PROGRAM-DATE-TIME:2026-11-27T10:02:40.000Z'
    ]
    playlists.set(
      '/api/v1/videos/v1/hls/index.m3u8',
      [
        '#EXTM3U',
        '#EXT-X-VERSION:9',
        '#EXT-X-TARGETDURATION:4',
        ...kept.slice(0, 3),
        `#EXT-X-MAP:URI="${signed('init.mp4')}"`,
        kept[3],
        '#EXTINF:4.0,',
        signed('src40.m4s'),
        ''
      ].join('\n')
    )
    proxy.setFault('frozen-video')
    const text = (
      await get('/api/v1/videos/v1/hls/index.m3u8?_HLS_skip=YES')
    ).body.toString()
    expect(text.split('\n').filter(line => kept.includes(line))).deep.equals(
      kept
    )
    expect(text).includes(`#EXT-X-MAP:URI="${injector.uri(0)}/init.mp4"`)
    expect(streamUris(text)).deep.equals([`${injector.uri(1)}/src40.m4s`])
    expect(text).not.includes('http')
  })

  it('keeps one <n> per source when a live playlist is read again', async function () {
    serveSegments(false)
    proxy.setFault('no-audio')
    const once = (await get('/api/v1/videos/v1/hls/index.m3u8')).body.toString()
    const twice = (
      await get('/api/v1/videos/v1/hls/index.m3u8')
    ).body.toString()
    expect(twice).equals(once)
    expect(injector.size).equals(3)
  })

  it('leaves the master playlist, JSON, a missing playlist and the proxy faults alone', async function () {
    serveSegments()
    playlists.set('/api/v1/videos/v1/hls/master.m3u8', '#EXTM3U\nindex.m3u8\n')
    proxy.setFault('frozen-video')
    expect(
      (await get('/api/v1/videos/v1/hls/master.m3u8')).body.toString()
    ).equals('#EXTM3U\nindex.m3u8\n')
    expect((await get('/api/v1/teams')).body.toString()).equals(
      '{"teams":[{"name":"Hawks"}]}'
    )
    const missing = await get('/api/v1/videos/missing/hls/index.m3u8')
    expect([missing.status, missing.body.toString()]).deep.equals([404, 'gone'])
    // A proxy fault is the proxy's: the hook declines it.
    proxy.setFault('wrong-data')
    const playlist = await get('/api/v1/videos/v1/hls/index.m3u8')
    expect(playlist.body.toString()).equals(segmentsPlaylist(true))
    expect(injector.size).equals(0)
    expect(lines).deep.equals([])
  })

  it('forwards a playlist with no map unaltered, saying the fault cannot apply', async function () {
    const ts = '#EXTM3U\n#EXTINF:2.0,\nseg0.ts\n#EXT-X-ENDLIST\n'
    playlists.set('/api/v1/videos/v2/hls/index.m3u8', ts)
    proxy.setFault('no-audio')
    const reply = await get('/api/v1/videos/v2/hls/index.m3u8?t=abc')
    expect(reply.body.toString()).equals(ts)
    expect(proxy.injections).deep.equals([])
    expect(lines).deep.equals([
      'stream no-audio cannot apply /api/v1/videos/v2/hls/index.m3u8: no EXT-X-MAP'
    ])
  })

  it('under frozen-video answers the map and the first segment, holds the next, and answers it as it came on clear', async function () {
    serveSegments()
    proxy.setFault('frozen-video')
    await get('/api/v1/videos/v1/hls/index.m3u8')
    const map = await get(injector.uri(0))
    expect(map.body.equals(INIT)).equals(true)
    const first = await get(injector.uri(1), { range: 'bytes=0-3' })
    expect(first.status).equals(200)
    expect(first.body.equals(segment(0))).equals(true)
    // The first segment is answered again when asked again.
    expect((await get(injector.uri(1))).status).equals(200)
    const held = fetch(`${proxy.url}${injector.uri(2)}`).then(
      reply => reply.status,
      () => 'let go'
    )
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(lines).includes('stream frozen-video held 2')
    expect(proxy.injections.map(row => row.path)).deep.equals([
      '/api/v1/videos/v1/hls/index.m3u8',
      '/__e2e/stream/2'
    ])
    // The same fault set again (another run starting) changes nothing.
    proxy.setFault('frozen-video')
    expect((await get(injector.uri(1))).status).equals(200)
    expect(lines.filter(line => line.includes('held'))).deep.equals([
      'stream frozen-video held 2'
    ])
    proxy.setFault(null)
    expect(await held).equals(200)
    expect(lines).includes('stream none served 2')
    // Cleared, a known <n> is answered as it came, never a 404.
    expect(injector.size).equals(3)
    expect((await get(injector.uri(0))).body.equals(INIT)).equals(true)
    // With no fault the playlist is the API's own again.
    expect(
      (await get('/api/v1/videos/v1/hls/index.m3u8')).body.toString()
    ).equals(segmentsPlaylist(true))
  })

  it('under no-audio serves a map without the audio trak and trex, and segments without the audio traf or sidx', async function () {
    serveSegments()
    proxy.setFault('no-audio')
    await get('/api/v1/videos/v1/hls/index.m3u8')
    const map = (await get(injector.uri(0))).body
    expect(find(map, ['moov', 'trak']).length).equals(1)
    expect(find(map, ['moov', 'trak'])[0].equals(VIDEO_TRAK)).equals(true)
    expect(
      find(map, ['moov', 'mvex', 'trex']).map(b => b.readUInt32BE(12))
    ).deep.equals([1])
    const source = segment(30720)
    const stripped = (await get(injector.uri(2))).body
    expect(top(stripped)).deep.equals(['moof', 'mdat'])
    expect(trafIds(stripped)).deep.equals([1])
    expect(tfdts(stripped)).deep.equals([30720])
    const audioTraf = find(source, ['moof', 'traf'])[1].length
    expect(dataOffsets(stripped)).deep.equals([
      dataOffsets(source)[0] - audioTraf
    ])
    // The video's samples are where the new offset says: the mdat's payload.
    const moofAt = stripped.indexOf(find(stripped, ['moof'])[0])
    expect(stripped[moofAt + dataOffsets(stripped)[0]]).equals(7)
    // Cached per <n>: asked again, the Space is not.
    const before = asked.length
    expect((await get(injector.uri(2))).body.equals(stripped)).equals(true)
    expect(asked.length).equals(before)
    expect(lines).includes('stream no-audio served 2 stripped')
  })

  it('answers a known <n> with its original bytes, unrecorded, once the fault is cleared', async function () {
    serveSegments()
    proxy.setFault('no-audio')
    await get('/api/v1/videos/v1/hls/index.m3u8')
    const stripped = (await get(injector.uri(2))).body
    expect(stripped.equals(segment(30720))).equals(false)
    proxy.setFault(null)
    proxy.injections.length = 0
    const original = await get(injector.uri(2))
    expect(original.status).equals(200)
    expect(original.body.equals(segment(30720))).equals(true)
    expect(proxy.injections).deep.equals([])
    // Set again, the strip is applied afresh: nothing of the cleared run was kept.
    proxy.setFault('no-audio')
    expect((await get(injector.uri(2))).body.equals(stripped)).equals(true)
  })

  it('answers a playlist the API answered after the fault changed as the API answered it, unrecorded', async function () {
    serveSegments(false)
    proxy.setFault('frozen-video')
    const release = holdAnswers()
    const asking = askedWhileHeld()
    const reply = get('/api/v1/videos/v1/hls/index.m3u8')
    await asking
    proxy.setFault(null)
    release()
    expect((await reply).body.toString()).equals(segmentsPlaylist(false))
    expect(injector.size).equals(0)
    expect(proxy.injections).deep.equals([])
    expect(lines).deep.equals([
      'stream frozen-video dropped a stale playlist /api/v1/videos/v1/hls/index.m3u8'
    ])
  })

  it('stops a source read begun under a fault since cleared, and answers it under the fault set now', async function () {
    serveSegments()
    proxy.setFault('no-audio')
    await get('/api/v1/videos/v1/hls/index.m3u8')
    const release = holdAnswers()
    const asking = askedWhileHeld()
    const reply = get(injector.uri(2))
    await asking
    proxy.setFault(null)
    release()
    const answered = await reply
    expect(answered.status).equals(200)
    expect(answered.body.equals(segment(30720))).equals(true)
    expect(proxy.injections.map(row => row.path)).deep.equals([
      '/api/v1/videos/v1/hls/index.m3u8'
    ])
    expect(lines).includes('stream none served 2')
  })

  it("answers 404 for a stream route whose MAC is not its <n>'s", async function () {
    serveSegments()
    proxy.setFault('no-audio')
    await get('/api/v1/videos/v1/hls/index.m3u8')
    expect(injector.uri(1)).match(/^\/__e2e\/stream\/[0-9a-f]{32}\/1$/)
    const macOf0 = injector.uri(0).split('/')[3]
    for (const guessed of [
      // One playlist's MAC opens only the <n> it was given for.
      `/__e2e/stream/${macOf0}/1`,
      '/__e2e/stream/00000000000000000000000000000000/0',
      '/__e2e/stream/00/0'
    ])
      expect((await get(guessed)).status).equals(404)
    expect(asked).deep.equals([])
    expect((await get(injector.uri(0))).status).equals(200)
  })

  it('keeps every piece of a playlist in use: a segment named two changes ago, a sibling served since, still answers', async function () {
    serveSegments()
    proxy.setFault('no-audio')
    await get('/api/v1/videos/v1/hls/index.m3u8')
    expect(injector.size).equals(3)
    // Another run clears the fault; the recording's player fetches one piece.
    proxy.setFault(null)
    expect((await get(injector.uri(1))).status).equals(200)
    // Hours later, a third run sets it again: the piece never fetched is still there.
    now += 3 * STREAM_IDLE_MS
    proxy.setFault('frozen-video')
    expect(injector.size).equals(3)
    const unfetched = await get(injector.uri(0))
    expect(unfetched.status).equals(200)
    expect(lines.some(line => line.includes('unknown'))).equals(false)
  })

  it('keeps a playlist untouched for two fault changes until it has also gone idle, then drops all its pieces', async function () {
    serveSegments()
    proxy.setFault('no-audio')
    await get('/api/v1/videos/v1/hls/index.m3u8')
    // Three quick changes: untouched, but not idle yet.
    proxy.setFault(null)
    proxy.setFault('frozen-video')
    proxy.setFault(null)
    expect(injector.size).equals(3)
    // Idle past STREAM_IDLE_MS, at the next change every piece goes together.
    now += STREAM_IDLE_MS
    proxy.setFault('no-audio')
    expect(injector.size).equals(0)
    expect((await get(injector.uri(2))).status).equals(404)
    expect(lines).includes('stream no-audio unknown 2')
    // Named again, each source gets a new <n>.
    const text = (await get('/api/v1/videos/v1/hls/index.m3u8')).body.toString()
    expect(text).includes(`#EXT-X-MAP:URI="${injector.uri(3)}/init.mp4"`)
    expect(injector.size).equals(3)
  })

  it('keeps a piece two playlists name while either is in use', async function () {
    serveSegments()
    playlists.set('/api/v1/videos/v1/hls/video.m3u8', segmentsPlaylist(true))
    proxy.setFault('no-audio')
    await get('/api/v1/videos/v1/hls/index.m3u8')
    now += STREAM_IDLE_MS
    // Only the second playlist is read since: its pieces are the first's.
    proxy.setFault('frozen-video')
    await get('/api/v1/videos/v1/hls/video.m3u8')
    expect(injector.size).equals(3)
    // The first playlist goes idle; the second still keeps every piece.
    proxy.setFault(null)
    proxy.setFault('no-audio')
    expect(injector.size).equals(3)
    expect((await get(injector.uri(2))).status).equals(200)
  })

  it('reduces each moof of a segment by its own removed trafs', async function () {
    const one = moof(
      1,
      traf({ track: 1, offset: 500 }),
      traf({ track: 2, offset: 600 })
    )
    const two = moof(
      2,
      traf({ track: 2, offset: 700 }),
      traf({ track: 3, offset: 750 }),
      traf({ track: 1, offset: 800 })
    )
    const source = Buffer.concat([
      box('styp', Buffer.from('msdh')),
      sidx(),
      one,
      mdat(1),
      sidx(),
      two,
      mdat(2)
    ])
    const stripped = stripToVideo(source, 1)
    expect(top(stripped)).deep.equals(['styp', 'moof', 'mdat', 'moof', 'mdat'])
    const trafSize = find(one, ['moof', 'traf'])[1].length
    expect(dataOffsets(stripped)).deep.equals([
      500 - trafSize,
      800 - 2 * trafSize
    ])
  })

  it('reads the video track from the map, and refuses one with no video', function () {
    expect(videoTrackIdOf(INIT)).equals(1)
    expect(() => videoTrackIdOf(box('ftyp'))).throws('no moov')
    expect(() => videoTrackIdOf(box('moov', trak(2, 'soun')))).throws(
      'no video trak'
    )
    expect(() => stripToVideo(INIT, 9)).throws('no trak 9')
    expect(() => stripToVideo(box('mdat'), 1)).throws('neither a map')
    expect(() => stripToVideo(moof(1, traf({ track: 2 })), 1)).throws(
      'no traf of track 1'
    )
    expect(() => stripToVideo(moof(1, box('traf')), 1)).throws('no tfhd')
    const broken = box('moof')
    broken.writeUInt32BE(64, 0)
    expect(() => stripToVideo(broken, 1)).throws('runs past')
  })

  it('keeps a 64-bit box header as long as it was', function () {
    const body = Buffer.concat([
      full('mfhd', 0, 0, u32(1)),
      traf({ track: 1, offset: 300 }),
      traf({ track: 2, offset: 400 })
    ])
    const large = Buffer.concat([
      u32(1),
      Buffer.from('moof'),
      u64(16 + body.length),
      body
    ])
    const stripped = stripToVideo(large, 1)
    expect(stripped.readUInt32BE(0)).equals(1)
    expect(Number(stripped.readBigUInt64BE(8))).equals(stripped.length)
    const trafSize = traf({ track: 2, offset: 400 }).length
    expect(stripped.length).equals(large.length - trafSize)
  })

  const refusals: Array<[string, Partial<TrafShape>, string]> = [
    [
      'base-data-offset-present',
      { tfhdFlags: 0x020039 },
      'has base-data-offset-present'
    ],
    [
      'no default-base-is-moof',
      { tfhdFlags: 0x000038 },
      'lacks default-base-is-moof'
    ],
    [
      'a trun without data-offset-present',
      { trunFlags: 0xa04 },
      'lacks data-offset-present'
    ]
  ]
  for (const [name, video, reason] of refusals) {
    it(`serves the original bytes of a segment it must refuse: ${name}`, async function () {
      serveSegments()
      const source = segment(0, { video })
      files.set('/videos/v1/src0.m4s', source)
      proxy.setFault('no-audio')
      await get('/api/v1/videos/v1/hls/index.m3u8')
      const served = await get(injector.uri(1))
      expect(served.body.equals(source)).equals(true)
      // Served as it came: not an injection, only the playlist was.
      expect(proxy.injections.map(row => row.path)).deep.equals([
        '/api/v1/videos/v1/hls/index.m3u8'
      ])
      expect(lines).includes(
        `stream no-audio cannot strip 1: track 1's ${reason.startsWith('lacks data') ? 'trun' : 'tfhd'} ${reason}`
      )
    })
  }

  it('serves the original map when it has no video trak to keep', async function () {
    serveSegments()
    const audioOnly = box('moov', trak(2, 'soun'))
    files.set('/videos/v1/init.mp4', audioOnly)
    proxy.setFault('no-audio')
    await get('/api/v1/videos/v1/hls/index.m3u8')
    expect((await get(injector.uri(0))).body.equals(audioOnly)).equals(true)
    expect((await get(injector.uri(1))).body.equals(segment(0))).equals(true)
    expect(lines).includes(
      'stream no-audio cannot strip 0: the map has no video trak'
    )
    expect(lines).includes(
      "stream no-audio cannot strip 1: its map's video track is unknown"
    )
  })

  it('reads the map first when a segment is asked for before it', async function () {
    serveSegments()
    proxy.setFault('no-audio')
    await get('/api/v1/videos/v1/hls/index.m3u8')
    const stripped = (await get(injector.uri(1))).body
    expect(trafIds(stripped)).deep.equals([1])
    expect(asked.map(row => new URL(row.url, 'http://s').pathname)).deep.equals(
      ['/videos/v1/src0.m4s', '/videos/v1/init.mp4']
    )
    // The map was cached on the way.
    await get(injector.uri(0))
    expect(asked.length).equals(2)
  })

  it('answers 404 for an unknown <n>, and passes on a source the Space refuses', async function () {
    proxy.setFault('no-audio')
    const unknown = await get(injector.uri(7))
    expect(unknown.status).equals(404)
    expect(lines).deep.equals(['stream no-audio unknown 7'])
    serveSegments()
    files.delete('/videos/v1/src0.m4s')
    await get('/api/v1/videos/v1/hls/index.m3u8')
    const refused = await get(injector.uri(1))
    expect([refused.status, refused.body.toString()]).deep.equals([
      403,
      'denied'
    ])
    expect(lines).includes('stream no-audio upstream 1 answered 403')
    // Not cached: once the Space has it, it is served.
    files.set('/videos/v1/src0.m4s', segment(0))
    expect((await get(injector.uri(1))).status).equals(200)
  })

  describe('a byte-range (single-file) playlist', function () {
    const MOV = Buffer.concat([
      INIT,
      segment(0),
      segment(30720),
      segment(61440)
    ])
    const at = (n: number): number =>
      [INIT.length, segment(0).length, segment(30720).length]
        .slice(0, n)
        .reduce((a, b) => a + b, 0)
    const single = (): string =>
      [
        '#EXTM3U',
        '#EXT-X-TARGETDURATION:2',
        `#EXT-X-MAP:URI="${spaceUrl}/videos/v3/video.mp4?sig=1",BYTERANGE="${INIT.length}@0"`,
        '#EXTINF:2.0,',
        `#EXT-X-BYTERANGE:${segment(0).length}@${at(1)}`,
        `${spaceUrl}/videos/v3/video.mp4?sig=1`,
        '#EXTINF:2.0,',
        `#EXT-X-BYTERANGE:${segment(30720).length}`,
        `${spaceUrl}/videos/v3/video.mp4?sig=1`,
        '#EXTINF:2.0,',
        `#EXT-X-BYTERANGE:${segment(61440).length}`,
        `${spaceUrl}/videos/v3/video.mp4?sig=1`,
        '#EXT-X-ENDLIST',
        ''
      ].join('\n')
    const serveSingle = (): void => {
      playlists.set('/api/v1/videos/v3/hls/video.m3u8', single())
      files.set('/videos/v3/video.mp4', MOV)
    }

    it('rewrites each range to its own <n>, with no byte range left', async function () {
      serveSingle()
      proxy.setFault('frozen-video')
      const text = (
        await get('/api/v1/videos/v3/hls/video.m3u8')
      ).body.toString()
      expect(text).not.includes('BYTERANGE')
      expect(text).includes(`#EXT-X-MAP:URI="${injector.uri(0)}/video.mp4"`)
      expect(streamUris(text)).deep.equals(
        [1, 2, 3].map(n => `${injector.uri(n)}/video.mp4`)
      )
      for (const n of [0, 1]) await get(injector.uri(n))
      expect(asked.map(row => row.range)).deep.equals([
        `bytes=0-${INIT.length - 1}`,
        `bytes=${at(1)}-${at(2) - 1}`
      ])
      const held = fetch(`${proxy.url}${injector.uri(2)}`).then(
        reply => reply.status,
        () => 'let go'
      )
      await new Promise(resolve => setTimeout(resolve, 100))
      expect(lines).includes('stream frozen-video held 2')
      proxy.setFault(null)
      expect(await held).equals(200)
    })

    it('serves each range whole, stripped under no-audio, a Range from the player ignored', async function () {
      serveSingle()
      proxy.setFault('no-audio')
      await get('/api/v1/videos/v3/hls/video.m3u8')
      const map = await get(injector.uri(0))
      expect(find(map.body, ['moov', 'trak']).length).equals(1)
      const third = await get(injector.uri(3), { range: 'bytes=0-9' })
      expect(third.status).equals(200)
      expect(Number(third.headers.get('content-length'))).equals(
        third.body.length
      )
      expect(tfdts(third.body)).deep.equals([61440])
      expect(trafIds(third.body)).deep.equals([1])
      expect(asked.map(row => row.range)).deep.equals([
        `bytes=0-${INIT.length - 1}`,
        `bytes=${at(3)}-${MOV.length - 1}`
      ])
    })

    it('slices an upstream 200 locally, and answers 502 for a range of the wrong length', async function () {
      serveSingle()
      proxy.setFault('frozen-video')
      await get('/api/v1/videos/v3/hls/video.m3u8')
      rangeMode = 'ignore'
      expect((await get(injector.uri(1))).body.equals(segment(0))).equals(true)
      rangeMode = 'short'
      const short = await get(injector.uri(0))
      expect(short.status).equals(502)
      expect(
        lines.some(line =>
          line.startsWith('stream frozen-video upstream 0: a ')
        )
      ).equals(true)
      files.set('/videos/v3/video.mp4', MOV.subarray(0, 10))
      rangeMode = 'ignore'
      expect((await get(injector.uri(0))).status).equals(502)
    })
  })

  it('rewrites a map whose BYTERANGE comes first and resolves relative URIs', function () {
    const sources: unknown[] = []
    const rewritten = rewritePlaylist(
      '#EXTM3U\n#EXT-X-MAP:BYTERANGE="10",URI="video.mp4"\n#EXT-X-MAP:URI\n#EXT-X-BYTERANGE:5\nvideo.mp4\n',
      'http://api/api/v1/videos/v/hls/video.m3u8?t=x',
      (source, map) => sources.push({ ...source, map }) - 1
    )
    expect(rewritten?.text).equals(
      '#EXTM3U\n#EXT-X-MAP:URI="/__e2e/stream/0/video.mp4"\n#EXT-X-MAP:URI\n/__e2e/stream/1/video.mp4\n'
    )
    expect(sources).deep.equals([
      {
        kind: 'map',
        url: 'http://api/api/v1/videos/v/hls/video.mp4',
        offset: 0,
        length: 10,
        map: undefined
      },
      {
        kind: 'segment',
        url: 'http://api/api/v1/videos/v/hls/video.mp4',
        offset: 10,
        length: 5,
        map: 0
      }
    ])
  })
})
