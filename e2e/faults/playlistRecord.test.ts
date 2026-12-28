import { createServer, request, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import {
  MAX_PLAYLIST_ROWS,
  playerFamily,
  PlaylistRecord,
  type PlaylistRow,
  readAnswer
} from './playlistRecord'

const APPLE_TV = 'AppleCoreMedia/1.0.0.23J352 (Apple TV; U; CPU OS 19_0)'
const CHROME =
  'Mozilla/5.0 (Macintosh) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36'
const IPHONE_CHROME =
  'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/143.0 Mobile Safari/604.1'

const DATE = '#EXT-X-PROGRAM-DATE-TIME:2026-11-27T10:00:00.000Z'
const segments = (count: number): string[] =>
  Array.from({ length: count }, (_, n) => [
    DATE,
    '#EXTINF:4.000,',
    `https://space.example.test/seg${n}.m4s`
  ]).flat()
const FULL = ['#EXTM3U', '#EXT-X-TARGETDURATION:4', ...segments(3), ''].join(
  '\n'
)
const PLAIN = [
  '#EXTM3U',
  '#EXT-X-SKIP:SKIPPED-SEGMENTS=41',
  ...segments(2),
  ''
].join('\n')
const DATED = PLAIN.replace('#EXT-X-SKIP', `${DATE}\n#EXT-X-SKIP`)

describe('the playlist record', function () {
  let server: Server
  let record: PlaylistRecord
  let now = 0
  let answer: { status: number; chunks: Array<string | Buffer> }

  beforeEach(async function () {
    now = 1000
    answer = { status: 200, chunks: [FULL] }
    record = new PlaylistRecord(() => now)
    server = createServer((req, res) => {
      record.watch(req, res)
      now += 50
      res.writeHead(answer.status)
      for (const chunk of answer.chunks.slice(0, -1)) res.write(chunk)
      res.end(answer.chunks.at(-1))
    })
    await new Promise<void>(resolve => {
      server.listen(0, '127.0.0.1', resolve)
    })
  })

  afterEach(function () {
    server.close()
  })

  const ask = async (
    path: string,
    options: { agent?: string; method?: string } = {}
  ): Promise<string> =>
    await new Promise((resolve, reject) => {
      request(
        {
          host: '127.0.0.1',
          port: (server.address() as AddressInfo).port,
          path,
          method: options.method ?? 'GET',
          headers: options.agent == null ? {} : { 'user-agent': options.agent }
        },
        reply => {
          let body = ''
          reply.on('data', (chunk: Buffer) => (body += chunk.toString()))
          reply.on('end', () => {
            resolve(body)
          })
        }
      )
        .on('error', reject)
        .end()
    })

  it('counts what a full answer and each form of delta hold, passing them on unchanged', async function () {
    const path = '/api/v1/videos/v1/hls/index.m3u8?t=secret-token'
    expect(await ask(path, { agent: CHROME })).equals(FULL)
    // In pieces, one of them split inside the skip line.
    answer.chunks = [
      PLAIN.slice(0, 20),
      Buffer.from(PLAIN.slice(20, 60)),
      PLAIN.slice(60)
    ]
    expect(await ask(`${path}&_HLS_skip=YES`, { agent: APPLE_TV })).equals(
      PLAIN
    )
    answer.chunks = [DATED]
    await ask(`${path}&_HLS_skip=v2`, { agent: CHROME })
    const rows = record.since(0)
    expect(rows).deep.equals([
      {
        at: 1000,
        video: 'v1',
        player: 'chrome',
        asked: false,
        form: 'full',
        skipped: 0,
        listed: 3,
        bytes: FULL.length
      },
      {
        at: 1050,
        video: 'v1',
        player: 'applecoremedia',
        asked: true,
        form: 'plain',
        skipped: 41,
        listed: 2,
        bytes: PLAIN.length
      },
      {
        at: 1100,
        video: 'v1',
        player: 'chrome',
        asked: true,
        form: 'dated',
        skipped: 41,
        listed: 2,
        bytes: DATED.length
      }
    ])
    expect(JSON.stringify(rows)).not.match(/secret|Mozilla|127\.0\.0\.1/)
    expect(record.since(1050)).deep.equals(rows.slice(1))
  })

  it('leaves alone what is no answered media playlist', async function () {
    await ask('/api/v1/videos/v1/hls/master.m3u8')
    await ask('/api/v1/teams')
    await ask('/api/v1/videos/v1/hls/index.m3u8', { method: 'HEAD' })
    answer = { status: 403, chunks: ['#EXTM3U'] }
    await ask('/api/v1/videos/v1/hls/index.m3u8')
    answer = { status: 200, chunks: ['{}'] }
    await ask('/api/v1/videos/v1/hls/index.m3u8')
    expect(record.since(0)).deep.equals([])
  })

  it('drops the oldest rows past its cap', function () {
    const row: PlaylistRow = {
      at: 0,
      video: 'v1',
      player: 'other',
      asked: false,
      ...readAnswer(FULL)!
    }
    for (let at = 0; at < MAX_PLAYLIST_ROWS + 3; at++)
      record.add({ ...row, at })
    const rows = record.since(0)
    expect(rows).has.length(MAX_PLAYLIST_ROWS)
    expect(rows[0].at).equals(3)
  })

  it('names a player by its family alone', function () {
    expect(playerFamily(APPLE_TV)).equals('applecoremedia')
    expect(playerFamily(CHROME)).equals('chrome')
    expect(playerFamily(IPHONE_CHROME)).equals('safari')
    expect(
      playerFamily('TeamStation/1 (Linux;Android 16) AndroidXMedia3/1.9.0')
    ).equals('media3')
    expect(playerFamily('node')).equals('other')
    expect(playerFamily(undefined)).equals('other')
  })
})
