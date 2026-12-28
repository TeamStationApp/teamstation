import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { expect } from 'chai'
import express from 'express'
import { Kysely, PostgresDialect } from 'kysely'
import { after, before, describe, it } from 'mocha'
import type { Pool } from 'pg'

import type { Database } from '../db/database'
import { signQueryToken } from '../media/mediaTokens'
import { errorHandler } from '../middleware/withErrors'
import { mediaRoutes } from './media'

const SECRET = '0123456789abcdef0123456789abcdef'
const MEDIA_SECRET = 'synthetic-media-secret'
const T0 = Date.parse('2026-10-19T18:00:00Z')

/** An open playlist of `count` dated 4 s segments. */
const body = (count: number): string =>
  '#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-TARGETDURATION:4\n#EXT-X-PLAYLIST-TYPE:EVENT\n#EXT-X-MAP:URI="init.mp4"\n' +
  Array.from(
    { length: count },
    (_, n) =>
      `#EXTINF:4,\n#EXT-X-PROGRAM-DATE-TIME:${new Date(
        T0 + n * 4000
      ).toISOString()}\nseg${String(n).padStart(6, '0')}.m4s\n`
  ).join('')

async function listening(server: Server): Promise<string> {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

describe('the open playlist route', function () {
  this.timeout(10_000)
  let held = body(1)
  let api: Server
  let space: Server
  let url = ''

  before(async function () {
    // Stands in for the Space: every object is the playlist as it is now.
    space = createServer((_req, res) => res.end(held))
    const endpoint = await listening(space)
    // The one query the route makes: the video's row.
    const query = async (): Promise<unknown> => ({
      command: 'SELECT',
      rowCount: 1,
      rows: [
        {
          hidden: false,
          storage: 'spaces',
          spaces_verified_at: null,
          space_secret: SECRET
        }
      ]
    })
    const pool = {
      connect: async () => ({ query, release: () => {} }),
      end: async () => {}
    } as unknown as Pool
    const app = express()
    app.use(
      mediaRoutes(
        new Kysely<Database>({ dialect: new PostgresDialect({ pool }) }),
        {
          mediaRoot: '/var/app/media',
          ffmpegPath: 'ffmpeg',
          mediaSecret: MEDIA_SECRET,
          publicUrl: 'https://app.example.test',
          space: {
            endpoint,
            region: 'sfo3',
            bucket: 'example-media-bkt',
            accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
            secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
            pathStyle: true
          }
        }
      )
    )
    app.use(errorHandler)
    api = createServer(app)
    const token = signQueryToken(MEDIA_SECRET, 'hls:vid_open')
    url = `${await listening(api)}/videos/vid_open/hls/index.m3u8?t=${token}`
  })
  after(function () {
    api?.close()
    space?.close()
  })

  const ask = async (
    query: string,
    userAgent = 'AndroidXMedia3/1.9.0'
  ): Promise<{ text: string; headers: Array<string | null> }> => {
    const response = await fetch(url + query, {
      headers: { 'user-agent': userAgent }
    })
    expect(response.status).equals(200)
    return {
      text: await response.text(),
      headers: ['content-type', 'cache-control'].map(name =>
        response.headers.get(name)
      )
    }
  }

  it('answers in full first, then with the delta each player reads, under the same headers (U20)', async function () {
    const first = await ask('&_HLS_skip=YES')
    expect(first.text).contains('CAN-SKIP-UNTIL=120.0\n')
    expect(first.text).not.contains('#EXT-X-SKIP:')

    held = body(60)
    // The Space is read at most once a second.
    await new Promise(resolve => setTimeout(resolve, 1050))
    const full = await ask('')
    expect(full.text.match(/#EXTINF:/g)).length(60)
    expect(full.text).not.contains('#EXT-X-SKIP:')
    expect(full.headers[0]).contains('application/vnd.apple.mpegurl')
    expect(full.headers[1]).equals('private, max-age=1')

    const start = `#EXT-X-PROGRAM-DATE-TIME:${new Date(T0).toISOString()}\n`
    const skip = '#EXT-X-SKIP:SKIPPED-SEGMENTS=30\n'
    const dated = await ask('&_HLS_skip=YES')
    expect(dated.text).contains(start + skip)
    expect(dated.headers).deep.equals(full.headers)
    for (const agent of [
      'AppleCoreMedia/1.0.0.24J5 (Apple TV; U; CPU OS 27_0)',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Mobile/15E148 Safari/604.1'
    ]) {
      const plain = await ask('&_HLS_skip=YES', agent)
      expect(plain.text).equals(dated.text.replace(start, ''))
      expect(plain.headers).deep.equals(full.headers)
    }
  })
})
