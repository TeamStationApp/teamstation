import { expect } from 'chai'
import { beforeEach, describe, it } from 'mocha'

import { stalledValkey } from '../../test/stalledValkey'
import {
  mediaBase,
  mediaVariant,
  PlaylistCache,
  rewriteMasterPlaylist,
  rewriteMediaPlaylist,
  spaceConfigured,
  spaceKey,
  SpacePlayback,
  type SpaceSettings
} from './spacesHls'
import type { VideoPath } from './videoPrefix'

const SECRET = '0123456789abcdef0123456789abcdef'

/** A video on its old path, with no secret. */
const old = (id: string): VideoPath => ({ id, spaceSecret: null })

const SPACE = {
  endpoint: 'https://sfo3.digitaloceanspaces.com',
  region: 'sfo3',
  bucket: 'example-media-bkt',
  accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
  secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'
}

// What the remux actually writes, copied from a real run.
const MEDIA_PLAYLIST = `#EXTM3U
#EXT-X-VERSION:7
#EXT-X-TARGETDURATION:6
#EXT-X-MEDIA-SEQUENCE:0
#EXT-X-PLAYLIST-TYPE:VOD
#EXT-X-INDEPENDENT-SEGMENTS
#EXT-X-MAP:URI="video.mp4",BYTERANGE="3775@0"
#EXTINF:6.000000,
#EXT-X-BYTERANGE:267727@3775
video.mp4
#EXTINF:6.000000,
#EXT-X-BYTERANGE:265119@271502
video.mp4
#EXT-X-ENDLIST
`

const MASTER_PLAYLIST = `#EXTM3U
#EXT-X-VERSION:7
#EXT-X-STREAM-INF:BANDWIDTH=364617,RESOLUTION=1280x720,CODECS="hvc1.1.6.L93.90,mp4a.40.2"
video.m3u8
`

/** An open live video's master: its variant is the playlist that grows. */
const OPEN_MASTER = MASTER_PLAYLIST.replace('video.m3u8', 'index.m3u8')

/** Playlist text with the line that offers delta updates, as it is served open. */
const offered = (text: string): string =>
  text.replace(
    '#EXT-X-TARGETDURATION:4\n',
    '$&#EXT-X-SERVER-CONTROL:CAN-SKIP-UNTIL=120.0\n'
  )

describe('serving HLS out of a Space', function () {
  it('is not attempted without a key', function () {
    expect(spaceConfigured(SPACE)).equals(true)
    expect(spaceConfigured({ ...SPACE, accessKeyId: '' })).equals(false)
    expect(spaceConfigured({ ...SPACE, secretAccessKey: '' })).equals(false)
    expect(spaceConfigured({ ...SPACE, bucket: '' })).equals(false)
  })

  it('names a video’s objects under its secret path, or its id alone with none', function () {
    expect(spaceKey(old('vid_abc'), 'master.m3u8')).equals(
      'videos/vid_abc/master.m3u8'
    )
    expect(
      spaceKey({ id: 'vid_abc', spaceSecret: SECRET }, 'master.m3u8')
    ).equals(`videos/vid_abc-${SECRET}/master.m3u8`)
  })

  it('points every reference to the video at the presigned URL', function () {
    const signed = 'https://space.example/video.mp4?X-Amz-Signature=abc'
    const out = rewriteMediaPlaylist(MEDIA_PLAYLIST, 'video.mp4', signed)

    // Both the init map and each byte-range entry.
    expect(out).contains(`#EXT-X-MAP:URI="${signed}",BYTERANGE="3775@0"`)
    expect(out.split('\n').filter(line => line === signed)).has.length(2)
    // Nothing may still refer to the bare name.
    expect(out).does.not.match(/^video\.mp4$/m)

    // The ranges and durations are the muxer's and must be untouched.
    expect(out).contains('#EXT-X-BYTERANGE:267727@3775')
    expect(out).contains('#EXT-X-BYTERANGE:265119@271502')
    expect(out).contains('#EXTINF:6.000000,')
    expect(out).contains('#EXT-X-ENDLIST')
  })

  it('keeps the token on the variant a master playlist points to', function () {
    const variant =
      'https://tube2.example/api/v1/videos/v1/hls/video.m3u8?t=9.x'
    const out = rewriteMasterPlaylist(MASTER_PLAYLIST, variant)
    expect(out).contains(variant)
    expect(out).does.not.match(/^video\.m3u8$/m)
    // The stream information line is the player's, not ours to touch.
    expect(out).contains('CODECS="hvc1.1.6.L93.90,mp4a.40.2"')
  })

  it('fetches a playlist once and then remembers it', async function () {
    let calls = 0
    let lastUrl = ''
    const cache = new PlaylistCache({
      space: SPACE,
      expiresSec: 3600,
      fetch: (async (url: string) => {
        calls += 1
        lastUrl = String(url)
        return { ok: true, text: async () => MEDIA_PLAYLIST }
      }) as unknown as typeof fetch
    })

    expect(await cache.get(old('vid_abc'), 'video.m3u8')).equals(MEDIA_PLAYLIST)
    expect(await cache.get(old('vid_abc'), 'video.m3u8')).equals(MEDIA_PLAYLIST)
    expect(calls).equals(1)
    expect(lastUrl).contains(
      'https://example-media-bkt.sfo3.digitaloceanspaces.com/videos/vid_abc/video.m3u8?'
    )
    expect(lastUrl).contains('X-Amz-Signature=')
  })

  it('does not cache a playlist that was not there', async function () {
    let calls = 0
    const cache = new PlaylistCache({
      space: SPACE,
      expiresSec: 3600,
      fetch: (async () => {
        calls += 1
        return { ok: false, text: async () => '' }
      }) as unknown as typeof fetch
    })

    expect(await cache.get(old('vid_missing'), 'video.m3u8')).equals(undefined)
    expect(await cache.get(old('vid_missing'), 'video.m3u8')).equals(undefined)
    expect(calls).equals(2)
  })
})
describe('live Space playback cache', function () {
  it('rewrites every fragment and init URI while preserving timing tags', function () {
    const body =
      '#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXT-X-DISCONTINUITY\n#EXTINF:4,\nseg000000.m4s\n#EXTINF:3,\nseg000001.m4s\n'
    const result = rewriteMediaPlaylist(
      body,
      uri => `https://objects.example.test/${uri}?signed=1`
    )
    expect(result).contains(
      'URI="https://objects.example.test/init.mp4?signed=1"'
    )
    expect(result).contains(
      '#EXT-X-DISCONTINUITY\n#EXTINF:4,\nhttps://objects.example.test/seg000000.m4s?signed=1'
    )
    expect(result).contains(
      '#EXTINF:3,\nhttps://objects.example.test/seg000001.m4s?signed=1'
    )
  })

  it('recognizes only the two supported single variants', function () {
    expect(mediaVariant(MASTER_PLAYLIST)).equals('video.m3u8')
    expect(
      mediaVariant(MASTER_PLAYLIST.replace('video.m3u8', 'index.m3u8'))
    ).equals('index.m3u8')
    expect(mediaVariant('#EXTM3U\n')).equals(undefined)
    expect(mediaVariant('#EXTM3U\n../wrong.m3u8\n')).equals(undefined)
  })

  it('shares slow reads, refreshes grace closes, and caches only verified finals', async function () {
    let time = 900_000
    let requests = 0
    let release!: () => void
    let body = MEDIA_PLAYLIST
    const cache = new SpacePlayback(
      {
        space: SPACE,
        expiresSec: 3600,
        fetch: async () => {
          requests++
          if (requests === 1)
            await new Promise<void>(resolve => {
              release = resolve
            })
          return new Response(body)
        }
      },
      () => time
    )
    const first = cache.get(old('live'), 'index.m3u8', false)
    time += 5000
    const second = cache.get(old('live'), 'index.m3u8', false)
    expect(requests).equals(1)
    release()
    expect(await first).equals(await second)
    await cache.get(old('live'), 'index.m3u8', false)
    expect(requests).equals(1)
    time += 1000
    body = MEDIA_PLAYLIST.replace('#EXT-X-ENDLIST', '')
    expect(await cache.get(old('live'), 'index.m3u8', false)).not.contains(
      '#EXT-X-ENDLIST'
    )
    expect(requests).equals(2)
    body = MEDIA_PLAYLIST
    expect(await cache.get(old('live'), 'index.m3u8', true)).contains(
      '#EXT-X-ENDLIST'
    )
    time += 60_001
    await cache.get(old('other'), 'index.m3u8', false)
    await cache.get(old('live'), 'index.m3u8', true)
    expect(requests).equals(4)
    await cache.get(old('live'), 'video.m3u8', false)
    expect(requests).equals(5)
    cache.playlists.clear()
    await cache.get(old('live'), 'index.m3u8', true)
    expect(requests).equals(6)
  })

  it('memoizes signatures and rewritten bodies for fifteen-minute windows', function () {
    let time = 900_001
    const cache = new SpacePlayback(
      { space: SPACE, expiresSec: 3600 },
      () => time
    )
    const one = cache.sign(old('live'), 'video.mp4')
    const url = new URL(one)
    expect(url.searchParams.get('X-Amz-Date')).equals('19700101T001500Z')
    expect(url.searchParams.get('X-Amz-Expires')).equals('4500')
    const rewritten = cache.rewrite(old('live'), 'video.m3u8', MEDIA_PLAYLIST)
    expect(cache.rewrite(old('live'), 'video.m3u8', MEDIA_PLAYLIST)).equals(
      rewritten
    )
    expect(rewritten.split(one)).length(4)
    time += 899_998
    expect(cache.sign(old('live'), 'video.mp4')).equals(one)
    time += 1
    expect(cache.sign(old('live'), 'video.mp4')).not.equals(one)
    expect(cache.rewrite(old('live'), 'video.m3u8', MEDIA_PLAYLIST)).not.equals(
      rewritten
    )
    expect(cache.sign(old('live'), 'init000012.mp4')).contains('init000012.mp4')
    expect(() => cache.sign(old('live'), 'init12.mp4')).throws('Invalid media')
    expect(() => cache.sign(old('live'), '../other/video.mp4')).throws(
      'Invalid media'
    )
  })

  it('retries missing or failed live reads after the refresh interval', async function () {
    let time = 0
    let calls = 0
    const cache = new SpacePlayback(
      {
        space: SPACE,
        expiresSec: 3600,
        fetch: async () => {
          if (++calls === 1) return new Response('missing', { status: 404 })
          if (calls === 2) throw new Error('disconnected')
          return new Response(MEDIA_PLAYLIST)
        }
      },
      () => time
    )
    expect(await cache.get(old('live'), 'index.m3u8', false)).equals(undefined)
    time += 1000
    try {
      await cache.get(old('live'), 'index.m3u8', false)
      throw new Error('Expected failure')
    } catch (error) {
      expect(String(error)).contains('disconnected')
    }
    time += 1000
    expect(await cache.get(old('live'), 'index.m3u8', false)).equals(
      MEDIA_PLAYLIST
    )
  })

  it('reads an open master again after a second, and returns a rewritten one', async function () {
    let time = 0
    let requests = 0
    let body = OPEN_MASTER
    const cache = new SpacePlayback(
      {
        space: SPACE,
        expiresSec: 3600,
        fetch: async () => {
          requests++
          return new Response(body)
        }
      },
      () => time
    )
    const read = async (): Promise<string | undefined> =>
      await cache.get(old('live'), 'master.m3u8', false)
    expect(await read()).equals(OPEN_MASTER)
    body = OPEN_MASTER.replace('1280x720', '1920x1080')
    time += 999
    expect(await read()).equals(OPEN_MASTER)
    expect(requests).equals(1)
    time += 1
    expect(await read()).equals(body)
    expect(requests).equals(2)
  })

  it('shares one read of an open master, apart from its media playlist’s', async function () {
    const requests: string[] = []
    let release!: () => void
    const held = new Promise<void>(resolve => {
      release = resolve
    })
    const cache = new SpacePlayback(
      {
        space: SPACE,
        expiresSec: 3600,
        fetch: async input => {
          const file = new URL(input as string).pathname.split('/').pop()!
          requests.push(file)
          await held
          return new Response(
            file === 'master.m3u8' ? OPEN_MASTER : MEDIA_PLAYLIST
          )
        }
      },
      () => 0
    )
    const masters = Array.from(
      { length: 5 },
      async () => await cache.get(old('live'), 'master.m3u8', false)
    )
    const index = cache.get(old('live'), 'index.m3u8', false)
    release()
    expect(await Promise.all(masters)).deep.equals(
      Array.from({ length: 5 }, () => OPEN_MASTER)
    )
    expect(await index).equals(MEDIA_PLAYLIST)
    // Still within the second: each answers from its own held read.
    expect(await cache.get(old('live'), 'master.m3u8', false)).equals(
      OPEN_MASTER
    )
    expect(await cache.get(old('live'), 'index.m3u8', false)).equals(
      MEDIA_PLAYLIST
    )
    expect(requests).deep.equals(['master.m3u8', 'index.m3u8'])
  })

  it('keeps a verified master, and never one read while the video was open', async function () {
    let time = 0
    let requests = 0
    let body = OPEN_MASTER
    const cache = new SpacePlayback(
      {
        space: SPACE,
        expiresSec: 3600,
        fetch: async () => {
          requests++
          return new Response(body)
        }
      },
      () => time
    )
    expect(await cache.get(old('live'), 'master.m3u8', false)).equals(
      OPEN_MASTER
    )
    const final = OPEN_MASTER.replace('1280x720', '1920x1080')
    body = final
    expect(await cache.get(old('live'), 'master.m3u8', true)).equals(final)
    expect(requests).equals(2)
    body = 'changed after verification'
    time += 60_001
    expect(await cache.get(old('live'), 'master.m3u8', true)).equals(final)
    expect(requests).equals(2)
  })

  it('asks again after a second for an open master that is missing or fails', async function () {
    let time = 0
    let requests = 0
    const cache = new SpacePlayback(
      {
        space: SPACE,
        expiresSec: 3600,
        fetch: async () => {
          requests++
          if (requests === 1) return new Response('missing', { status: 404 })
          if (requests === 2) throw new Error('disconnected')
          return new Response(OPEN_MASTER)
        }
      },
      () => time
    )
    const read = async (): Promise<string | undefined> =>
      await cache.get(old('live'), 'master.m3u8', false)
    expect(await read()).equals(undefined)
    expect(await read()).equals(undefined)
    expect(requests).equals(1)
    time += 1000
    const failure = await read().then(
      () => 'no failure',
      (error: unknown) => String(error)
    )
    expect(failure).contains('disconnected')
    time += 1000
    expect(await read()).equals(OPEN_MASTER)
    expect(requests).equals(3)
  })

  it('serves the last good open master while the Space fails, until it is gone or an hour old', async function () {
    let time = 0
    let answer = async (): Promise<Response> => new Response(OPEN_MASTER)
    const cache = new SpacePlayback(
      {
        space: SPACE,
        expiresSec: 3600,
        fetch: async () => await answer()
      },
      () => time
    )
    const read = async (file = 'master.m3u8'): Promise<string | undefined> => {
      time += 1000
      return await cache.get(old('live'), file, false)
    }
    const unavailable = async (): Promise<Response> =>
      new Response('slow down', { status: 503 })
    expect(await read()).equals(OPEN_MASTER)
    answer = unavailable
    expect(await read()).equals(OPEN_MASTER)
    // Its media playlist is never answered from an old copy.
    expect(await read('index.m3u8')).equals(undefined)
    answer = async () => {
      throw new Error('disconnected')
    }
    expect(await read()).equals(OPEN_MASTER)
    // Gone is an answer: the copy goes with it.
    answer = async () => new Response('missing', { status: 404 })
    expect(await read()).equals(undefined)
    answer = unavailable
    expect(await read()).equals(undefined)
    // A copy is dropped an hour after its last good read.
    answer = async () => new Response(OPEN_MASTER)
    expect(await read()).equals(OPEN_MASTER)
    answer = unavailable
    time += 60 * 60_000
    expect(await read()).equals(undefined)
  })

  it('serves the open master it holds while a read hangs, and keeps what the read finds', async function () {
    this.timeout(5000)
    const newer = OPEN_MASTER.replace(/BANDWIDTH=\d+/, 'BANDWIDTH=9000000')
    expect(newer).not.equals(OPEN_MASTER)
    let time = 0
    let requests = 0
    let release = (_response: Response): void => {}
    const cache = new SpacePlayback(
      {
        space: SPACE,
        expiresSec: 3600,
        fetch: async () => {
          requests++
          if (requests === 1) return new Response(OPEN_MASTER)
          if (requests > 2) return new Response('slow down', { status: 503 })
          return await new Promise<Response>(resolve => {
            release = resolve
          })
        }
      },
      () => time
    )
    const read = async (): Promise<string | undefined> => {
      time += 1000
      return await cache.get(old('live'), 'master.m3u8', false)
    }
    expect(await read()).equals(OPEN_MASTER)
    expect(await read()).equals(OPEN_MASTER)
    // The hung read is still shared, and nobody waits for it again.
    const started = Date.now()
    expect(await read()).equals(OPEN_MASTER)
    expect(Date.now() - started).lessThan(500)
    expect(requests).equals(2)
    release(new Response(newer))
    await new Promise(resolve => setImmediate(resolve))
    // The next read fails, so this is what the hung one found in the end.
    expect(await read()).equals(newer)
    expect(requests).equals(3)
  })
})
describe('a Space read that hangs', function () {
  /** A fetch that answers only when its signal aborts it. */
  const hanging =
    (calls: { count: number }): typeof fetch =>
    async (_url: unknown, init?: RequestInit) => {
      calls.count++
      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(init.signal?.reason)
        })
      })
    }

  it('rejects a hung finished playlist at its timeout, caching nothing', async function () {
    const calls = { count: 0 }
    let fetcher = hanging(calls)
    const playlists = new PlaylistCache({
      space: SPACE,
      expiresSec: 3600,
      timeoutMs: 50,
      fetch: async (url, init) => await fetcher(url, init)
    })
    try {
      await playlists.get(old('done'), 'video.m3u8')
      throw new Error('Expected failure')
    } catch (error) {
      expect(String(error)).contains('TimeoutError')
    }
    fetcher = async () => new Response(MEDIA_PLAYLIST)
    expect(await playlists.get(old('done'), 'video.m3u8')).equals(
      MEDIA_PLAYLIST
    )
    expect(calls.count).equals(1)
  })

  it('gives each read a deadline by default', async function () {
    let signal: AbortSignal | undefined
    const playlists = new PlaylistCache({
      space: SPACE,
      expiresSec: 3600,
      fetch: async (_url, init) => {
        signal = init?.signal ?? undefined
        return new Response(MEDIA_PLAYLIST)
      }
    })
    await playlists.get(old('done'), 'video.m3u8')
    expect(signal).instanceOf(AbortSignal)
    expect(signal?.aborted).equals(false)
  })
})
describe('media under a secret path', function () {
  const LIVE_BODY =
    '#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:4,\nseg000000.m4s\n#EXTINF:4,\nseg000001.m4s\n'
  const video = { id: 'vid_live-1', spaceSecret: SECRET }

  /** Every URI a rewritten playlist lists, maps included. */
  const uris = (body: string): string[] =>
    body
      .split('\n')
      .flatMap(line =>
        line.startsWith('#EXT-X-MAP:')
          ? [/URI="([^"]+)"/.exec(line)?.[1] ?? '']
          : line === '' || line.startsWith('#')
            ? []
            : [line]
      )

  it('lists plain URLs on mediaBaseUrl, with no query string, maps too', function () {
    const playback = new SpacePlayback({
      space: { ...SPACE, mediaBaseUrl: 'https://media.example.test' },
      expiresSec: 3600
    })
    const out = playback.rewrite(video, 'index.m3u8', LIVE_BODY)
    expect(uris(out)).deep.equals([
      `https://media.example.test/videos/vid_live-1-${SECRET}/init.mp4`,
      `https://media.example.test/videos/vid_live-1-${SECRET}/seg000000.m4s`,
      `https://media.example.test/videos/vid_live-1-${SECRET}/seg000001.m4s`
    ])
    expect(out).not.contains('?')
    expect(out).contains('#EXTINF:4,')
  })

  it('rewrites a finished video.mp4 playlist the same way', function () {
    const playback = new SpacePlayback({
      space: { ...SPACE, mediaBaseUrl: 'https://media.example.test/' },
      expiresSec: 3600
    })
    const out = playback.rewrite(video, 'video.m3u8', MEDIA_PLAYLIST)
    const url = `https://media.example.test/videos/vid_live-1-${SECRET}/video.mp4`
    expect(out).contains(`#EXT-X-MAP:URI="${url}",BYTERANGE="3775@0"`)
    expect(out.split('\n').filter(line => line === url)).has.length(2)
    expect(out).contains('#EXT-X-BYTERANGE:267727@3775')
  })

  it('keeps a path in mediaBaseUrl, and uses the bucket’s own base when it is empty', function () {
    const key = `videos/vid_live-1-${SECRET}/seg000000.m4s`
    const sign = (space: SpaceSettings): string =>
      new SpacePlayback({ space, expiresSec: 60 }).sign(video, 'seg000000.m4s')
    expect(
      sign({ ...SPACE, mediaBaseUrl: 'https://cdn.example.test/media/' })
    ).equals(`https://cdn.example.test/media/${key}`)
    expect(sign(SPACE)).equals(
      `https://example-media-bkt.sfo3.digitaloceanspaces.com/${key}`
    )
    expect(sign({ ...SPACE, mediaBaseUrl: '' })).equals(
      `https://example-media-bkt.sfo3.digitaloceanspaces.com/${key}`
    )
    expect(
      sign({ ...SPACE, endpoint: 'http://127.0.0.1:9199', pathStyle: true })
    ).equals(`http://127.0.0.1:9199/example-media-bkt/${key}`)
    expect(
      mediaBase({
        ...SPACE,
        endpoint: 'http://127.0.0.1:9199',
        pathStyle: true
      })
    ).equals('http://127.0.0.1:9199/example-media-bkt')
  })

  it('signs a video with no secret, as before', function () {
    const playback = new SpacePlayback({
      space: { ...SPACE, mediaBaseUrl: 'https://media.example.test' },
      expiresSec: 3600
    })
    const out = playback.rewrite(old('vid_old'), 'index.m3u8', LIVE_BODY)
    for (const uri of uris(out)) {
      const url = new URL(uri)
      expect(url.host).equals('example-media-bkt.sfo3.digitaloceanspaces.com')
      expect(url.pathname).matches(/^\/videos\/vid_old\/(?:init|seg)/)
      expect(url.searchParams.get('X-Amz-Signature')).not.equals(null)
    }
  })

  it('keeps signed URLs for a read-only-source object', function () {
    const readOnlySource = {
      endpoint: 'https://nyc3.digitaloceanspaces.com',
      region: 'nyc3',
      bucket: 'shared-media-bkt',
      accessKeyId: 'AKIAREADONLYEXAMPLE0',
      secretAccessKey: 'readonly',
      keys: ['videos/demo/video.mp4', `videos/vid_live-1-${SECRET}/init.mp4`]
    }
    const playback = new SpacePlayback({
      space: {
        ...SPACE,
        mediaBaseUrl: 'https://media.example.test',
        readOnlySource
      },
      expiresSec: 3600
    })
    const demo = new URL(playback.sign(old('demo'), 'video.mp4'))
    expect(demo.host).equals('shared-media-bkt.nyc3.digitaloceanspaces.com')
    expect(demo.searchParams.get('X-Amz-Signature')).not.equals(null)
    // Even under a secret path, an object the read-only source names is
    // in that other bucket, and not public.
    const listed = new URL(playback.sign(video, 'init.mp4'))
    expect(listed.host).equals('shared-media-bkt.nyc3.digitaloceanspaces.com')
    expect(listed.searchParams.get('X-Amz-Signature')).not.equals(null)
    expect(playback.sign(video, 'seg000000.m4s')).equals(
      `https://media.example.test/videos/vid_live-1-${SECRET}/seg000000.m4s`
    )
  })

  it('reads a secret-path video’s playlists from its secret prefix, signed', async function () {
    const asked: string[] = []
    const playback = new SpacePlayback({
      space: SPACE,
      expiresSec: 3600,
      fetch: async (url: string | URL | Request) => {
        asked.push(url instanceof Request ? url.url : url.toString())
        return new Response(LIVE_BODY)
      }
    })
    await playback.get(video, 'index.m3u8', false)
    await playback.playlists.get(video, 'master.m3u8')
    expect(asked.map(url => new URL(url).pathname)).deep.equals([
      `/videos/vid_live-1-${SECRET}/index.m3u8`,
      `/videos/vid_live-1-${SECRET}/master.m3u8`
    ])
    for (const url of asked) expect(url).contains('X-Amz-Signature=')
  })
})
describe('live playlists when Valkey stalls', function () {
  this.timeout(10000)
  const HEADER =
    '#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-TARGETDURATION:4\n#EXT-X-PLAYLIST-TYPE:EVENT\n#EXT-X-MAP:URI="init.mp4"\n'
  const piece = (n: number): string =>
    `#EXTINF:4,\nseg${String(n).padStart(6, '0')}.m4s\n`
  const body = (count: number): string =>
    HEADER + Array.from({ length: count }, (_, n) => piece(n)).join('')
  const video = { id: 'vid_stall', spaceSecret: SECRET }
  const space = { ...SPACE, mediaBaseUrl: 'https://media.example.test' }
  const prefix = 'ts:stall'

  let time: number
  let logged: string[]
  let valkey: ReturnType<typeof stalledValkey>
  let playback: SpacePlayback
  beforeEach(async function () {
    time = 0
    logged = []
    valkey = stalledValkey(video.id)
    playback = new SpacePlayback(
      {
        space,
        expiresSec: 3600,
        fetch: async () => new Response(body(1))
      },
      () => time,
      {
        client: valkey.client,
        subscriber: valkey.subscriber,
        prefix,
        log: line => logged.push(line)
      }
    )
    // The subscribe's reply.
    await new Promise(resolve => setImmediate(resolve))
  })
  const rewritten = (text: string): string =>
    offered(rewriteMediaPlaylist(text, uri => playback.sign(video, uri)))
  const fromSpace = (): string => rewritten(body(1))

  it('ignores a late answer, and serves what the next read finds', async function () {
    const stalled = new SpacePlayback(
      { space, expiresSec: 3600, fetch: async () => new Response(body(1)) },
      () => time,
      {
        client: valkey.client,
        subscriber: valkey.subscriber,
        prefix,
        readTimeoutMs: 20,
        log: line => logged.push(line)
      }
    )
    await new Promise(resolve => setImmediate(resolve))
    expect(await stalled.live(video)).equals(fromSpace())
    // A second on, the next request asks Valkey again, and it answers.
    time += 1000
    const next = stalled.live(video)
    await new Promise(resolve => setImmediate(resolve))
    expect(valkey.reloads).length(2)
    valkey.reloads[1].resolve([[body(2)], '2'])
    expect(await next).equals(rewritten(body(2)))
    // The first read's answer, stale, lands after it timed out.
    valkey.reloads[0].resolve([[body(7)], '1'])
    valkey.reloads.length = 0
    await new Promise(resolve => setImmediate(resolve))
    expect(await stalled.live(video)).equals(rewritten(body(2)))
    expect(stalled.following?.size).equals(1)
    expect(valkey.reloads).length(0)
  })

  it('drops a copy whose update stalls, and ignores its late entries', async function () {
    const stalled = new SpacePlayback(
      { space, expiresSec: 3600, fetch: async () => new Response(body(1)) },
      () => time,
      {
        client: valkey.client,
        subscriber: valkey.subscriber,
        prefix,
        readTimeoutMs: 20,
        log: line => logged.push(line)
      }
    )
    await new Promise(resolve => setImmediate(resolve))
    const first = stalled.live(video)
    await new Promise(resolve => setImmediate(resolve))
    valkey.reloads[0].resolve([[body(2)], '3'])
    expect(await first).equals(rewritten(body(2)))
    valkey.notify(3, 3)
    await new Promise(resolve => setImmediate(resolve))
    // The update's read of the new entries and the generation, one MULTI.
    expect(valkey.reloads).length(2)
    expect(await stalled.live(video)).equals(fromSpace())
    expect(stalled.following?.size).equals(0)
    // It answers late, on a copy nobody holds: not applied.
    valkey.reloads[1].resolve([[piece(2)], '3'])
    await new Promise(resolve => setImmediate(resolve))
    time += 1000
    const again = stalled.live(video)
    await new Promise(resolve => setImmediate(resolve))
    expect(valkey.reloads).length(3)
    valkey.reloads[2].resolve([[body(4)], '4'])
    expect(await again).equals(rewritten(body(4)))
    // Logged once a minute per video, however many reads stall.
    time += 1000
    valkey.notify(5, 4)
    await stalled.live(video)
    expect(logged).length(1)
    time += 60_000
    await stalled.live(video)
    await stalled.live({ id: 'vid_other', spaceSecret: SECRET })
    expect(logged).length(3)
  })

  it('ignores a late failure of a copy it already dropped', async function () {
    const stalled = new SpacePlayback(
      { space, expiresSec: 3600, fetch: async () => new Response(body(1)) },
      () => time,
      {
        client: valkey.client,
        subscriber: valkey.subscriber,
        prefix,
        readTimeoutMs: 20,
        log: line => logged.push(line)
      }
    )
    await new Promise(resolve => setImmediate(resolve))
    expect(await stalled.live(video)).equals(fromSpace())
    time += 1000
    const next = stalled.live(video)
    await new Promise(resolve => setImmediate(resolve))
    valkey.reloads[1].resolve([[body(3)], '1'])
    expect(await next).equals(rewritten(body(3)))
    valkey.reloads[0].reject(new Error('connection reset'))
    await new Promise(resolve => setImmediate(resolve))
    // Still served from the copy, with no second of Space reads.
    expect(await stalled.live(video)).equals(rewritten(body(3)))
    expect(logged).length(1)
  })
})

describe('delta updates of an open playlist', function () {
  const HEADER =
    '#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-TARGETDURATION:4\n#EXT-X-PLAYLIST-TYPE:EVENT\n#EXT-X-MAP:URI="init.mp4"\n'
  const name = (n: number): string => `seg${String(n).padStart(6, '0')}.m4s`
  const pieces = (from: number, to: number): string =>
    Array.from(
      { length: to - from },
      (_, i) => `#EXTINF:4,\n${name(from + i)}\n`
    ).join('')
  const body = (count: number): string => HEADER + pieces(0, count)
  const END = '#EXT-X-ENDLIST\n'
  const WINDOW_MS = 15 * 60_000
  const video = { id: 'vid_delta', spaceSecret: SECRET }
  const space = { ...SPACE, mediaBaseUrl: 'https://media.example.test' }
  /** The same bucket, with one of the video's pieces lent by another. */
  const lending = {
    ...space,
    readOnlySource: {
      endpoint: 'https://nyc3.digitaloceanspaces.com',
      region: 'nyc3',
      bucket: 'shared-media-bkt',
      accessKeyId: 'AKIAREADONLYEXAMPLE0',
      secretAccessKey: 'readonly',
      keys: [`videos/vid_delta-${SECRET}/${name(0)}`]
    }
  }

  let time: number
  let held: string
  beforeEach(function () {
    time = WINDOW_MS
    held = body(1)
  })

  /** Answers from the Space alone. */
  function fromSpace(settings: SpaceSettings = space): SpacePlayback {
    return new SpacePlayback(
      {
        space: settings,
        expiresSec: 3600,
        fetch: async () => new Response(held)
      },
      () => time
    )
  }
  /** Puts `next` in the Space, and moves past the second it is read once in. */
  function put(next: string, afterMs = 1000): void {
    held = next
    time += afterMs
  }
  const copiesOf = (playback: SpacePlayback): Map<string, unknown> =>
    (playback as unknown as { copies: Map<string, unknown> }).copies
  const tick = async (): Promise<void> => {
    await new Promise(resolve => setImmediate(resolve))
  }

  it('answers from the Space with a delta once the playlist has grown past the boundary, and in full when not asked (U9)', async function () {
    const playback = fromSpace()
    const rewritten = (text: string): string =>
      rewriteMediaPlaylist(text, uri => playback.sign(video, uri))
    expect(await playback.live(video, 'dated')).equals(
      offered(rewritten(body(1)))
    )
    put(body(60))
    const delta = await playback.live(video, 'dated')
    expect(delta).contains('#EXT-X-SKIP:SKIPPED-SEGMENTS=30\n')
    expect(delta!.endsWith(rewritten(pieces(30, 60)))).equals(true)
    expect(await playback.live(video)).equals(offered(rewritten(body(60))))
    // Closed: whole, and offering nothing.
    put(body(60) + END)
    expect(await playback.live(video, 'dated')).equals(
      rewritten(body(60) + END)
    )
    // Open again: a replacement, so whole until it grows past the boundary.
    put(body(61))
    expect(await playback.live(video, 'dated')).equals(
      offered(rewritten(body(61)))
    )
    put(body(92))
    expect(await playback.live(video, 'dated')).contains(
      'SKIPPED-SEGMENTS=62\n'
    )
  })

  it('answers in full after the Space’s copy went unread too long to have seen every change (U9)', async function () {
    const playback = fromSpace()
    await playback.live(video)
    put(body(40), 60_000)
    expect(await playback.live(video, 'plain')).contains('#EXT-X-SKIP:')
    put(body(60), 60_001)
    expect(await playback.live(video, 'plain')).not.contains('#EXT-X-SKIP:')
    put(body(91))
    expect(await playback.live(video, 'plain')).contains(
      'SKIPPED-SEGMENTS=61\n'
    )
  })

  it('answers from Valkey with a delta, and in full when not asked (U9)', async function () {
    const valkey = stalledValkey(video.id)
    const playback = new SpacePlayback(
      { space, expiresSec: 3600, fetch: async () => new Response(held) },
      () => time,
      {
        client: valkey.client,
        subscriber: valkey.subscriber,
        prefix: 'ts:delta'
      }
    )
    await tick()
    const first = playback.live(video, 'plain')
    await tick()
    valkey.reloads[0].resolve([[body(1)], '1'])
    expect(await first).not.contains('#EXT-X-SKIP:')
    valkey.notify(2, 1)
    await tick()
    valkey.reloads[1].resolve([[pieces(1, 60)], '1'])
    expect(await playback.live(video, 'plain')).contains(
      'SKIPPED-SEGMENTS=30\n'
    )
    expect(await playback.live(video)).equals(
      offered(rewriteMediaPlaylist(body(60), uri => playback.sign(video, uri)))
    )
    expect(copiesOf(playback).size).equals(0)
  })

  for (const [what, path, settings] of [
    ['a video with no secret path', old('vid_delta'), space],
    ['a secret-path video lent an object', video, lending]
  ] as const) {
    const presigned = (text: string): string =>
      /https:\S*X-Amz-Signature=\S*seg|https:\S*seg000000\.m4s\?\S+/.exec(
        text
      )![0]

    it(`answers in full from the Space for ${what}, signed again when the window turns (U9)`, async function () {
      const playback = fromSpace(settings)
      const first = (await playback.live(path, 'plain'))!
      expect(first).not.contains('SERVER-CONTROL')
      put(body(60))
      const grown = (await playback.live(path, 'plain'))!
      expect(grown).not.contains('SERVER-CONTROL')
      expect(grown).not.contains('#EXT-X-SKIP:')
      expect(presigned(grown)).equals(presigned(first))
      // The body is the same; its URLs are not.
      put(body(60), WINDOW_MS)
      const later = (await playback.live(path, 'plain'))!
      expect(later).not.contains('SERVER-CONTROL')
      expect(presigned(later)).not.equals(presigned(first))
    })

    it(`answers in full from Valkey for ${what}, signed again when the window turns (U9)`, async function () {
      const valkey = stalledValkey(video.id)
      const playback = new SpacePlayback(
        {
          space: settings,
          expiresSec: 3600,
          fetch: async () => {
            throw new Error('The Space is not read')
          }
        },
        () => time,
        {
          client: valkey.client,
          subscriber: valkey.subscriber,
          prefix: 'ts:delta'
        }
      )
      await tick()
      const reading = playback.live(path, 'plain')
      await tick()
      valkey.reloads[0].resolve([[body(1)], '1'])
      const first = (await reading)!
      valkey.notify(2, 1)
      await tick()
      valkey.reloads[1].resolve([[pieces(1, 60)], '1'])
      const grown = (await playback.live(path, 'plain'))!
      expect(grown).not.contains('SERVER-CONTROL')
      expect(grown).not.contains('#EXT-X-SKIP:')
      expect(presigned(grown)).equals(presigned(first))
      time += WINDOW_MS
      const again = playback.live(path, 'plain')
      await tick()
      expect(valkey.reloads).length(3)
      // It grew too, or it would be read from the Space as one gone still.
      valkey.reloads[2].resolve([[body(1), pieces(1, 60), pieces(60, 61)], '1'])
      const later = (await again)!
      expect(later).not.contains('SERVER-CONTROL')
      expect(presigned(later)).not.equals(presigned(first))
    })
  }

  it('goes on answering a public video with deltas from the Space as the signing window turns (U9)', async function () {
    time = WINDOW_MS * 2 - 1500
    const playback = fromSpace()
    await playback.live(video)
    put(body(60))
    expect(await playback.live(video, 'plain')).contains('#EXT-X-SKIP:')
    put(body(61))
    expect(time).above(WINDOW_MS * 2)
    expect(await playback.live(video, 'plain')).contains(
      'SKIPPED-SEGMENTS=31\n'
    )
  })

  it('drops a copy nobody has asked for in ten minutes, and one a minute after it closed (U9)', async function () {
    const playback = fromSpace()
    const other = { id: 'vid_other', spaceSecret: SECRET }
    const keys = (): string[] =>
      [...copiesOf(playback).keys()].map(key => key.split('-')[0])
    await playback.live(video)
    time += 10 * 60_000
    await playback.live(other)
    expect(keys()).deep.equals(['videos/vid_delta', 'videos/vid_other'])
    time += 1000
    await playback.live(other)
    expect(keys()).deep.equals(['videos/vid_other'])

    put(body(1) + END)
    await playback.live(video)
    time += 60_000
    await playback.live(video)
    const closed = copiesOf(playback).get(
      `videos/vid_delta-${SECRET}/index.m3u8`
    )
    expect(closed).not.equals(undefined)
    time += 1000
    await playback.live(other)
    expect(keys()).not.contain('videos/vid_delta')
  })
})
