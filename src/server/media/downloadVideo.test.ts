import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { after, before, describe, it } from 'mocha'

import { HttpError } from '../../common/errors'
import {
  DOWNLOAD_URL_TTL_SEC,
  type DownloadableVideo,
  type DownloadDeps,
  downloadedBy,
  joinedDownload,
  joinedPath,
  videoDownload
} from './downloadVideo'
import { parseMediaPath, verifyMediaPath } from './mediaTokens'

const USER = 'usr_demo'
const NOW = Date.parse('2026-09-21T18:00:00.400Z')
/** Ten minutes on, in the whole seconds a signature counts. */
const EXPIRES = '2026-09-21T18:10:00.000Z'

const MASTER = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=100000\nvideo.m3u8\n'
const ONE_FILE =
  '#EXTM3U\n#EXT-X-MAP:URI="video.mp4",BYTERANGE="4@0"\n#EXTINF:4,\n#EXT-X-BYTERANGE:8@4\nvideo.mp4\n#EXT-X-ENDLIST\n'
const SEGMENTS =
  '#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:4,\nseg000000.m4s\n#EXTINF:2,\nseg000001.m4s\n#EXT-X-ENDLIST\n'

/** A listing of a video's objects, as the Space answers one. */
const listing = (prefix: string, sizes: Record<string, number>): Response =>
  new Response(
    `<ListBucketResult>${Object.entries(sizes)
      .map(
        ([file, size]) =>
          `<Contents><Key>${prefix}${file}</Key><Size>${size}</Size><ETag>x</ETag></Contents>`
      )
      .join('')}<IsTruncated>false</IsTruncated></ListBucketResult>`
  )

describe('videoDownload', function () {
  let mediaRoot = ''

  before(async function () {
    mediaRoot = await mkdtemp(join(tmpdir(), 'tsDownload-'))
    const put = async (
      id: string,
      file: string,
      body: string
    ): Promise<void> => {
      const dir = join(mediaRoot, 'work/videos', id)
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, file), body)
    }
    await put('vid_one', 'master.m3u8', MASTER)
    await put('vid_one', 'video.mp4', 'twelve bytes')
    await put('vid_pieces', 'master.m3u8', MASTER)
    await put('vid_pieces', 'video.m3u8', SEGMENTS)
    await put('vid_pieces', 'init.mp4', 'init')
    await put('vid_pieces', 'seg000000.m4s', 'segment 0')
    await put('vid_pieces', 'seg000001.m4s', 'segment 1.')
    await put('vid_short', 'master.m3u8', MASTER)
    await put('vid_short', 'video.m3u8', SEGMENTS)
    await put('vid_short', 'init.mp4', 'init')
    await put('vid_nolist', 'master.m3u8', MASTER)
    await put('vid_odd', 'master.m3u8', '#EXTM3U\nother.m3u8\n')
  })
  after(async function () {
    await rm(mediaRoot, { recursive: true, force: true })
  })

  const video = (more: Partial<DownloadableVideo> = {}): DownloadableVideo => ({
    id: 'vid_one',
    title: 'Demo recording',
    storage: 'spaces',
    status: 'ready',
    spaceSecret: 'a'.repeat(32),
    verified: true,
    ...more
  })

  /**
   * The Space holding `playlists`, answering a read of the file with `answer`,
   * and one of a playlist it does not hold with `missing`.
   */
  const deps = (
    playlists: Record<string, string> = {},
    answer: () => Promise<Response> = async () =>
      new Response('x', {
        status: 206,
        headers: { 'content-range': 'bytes 0-0/12345' }
      }),
    missing: () => Promise<Response> = async () =>
      new Response('', { status: 404 })
  ): DownloadDeps & { asked: Array<{ url: string; range: string | null }> } => {
    const asked: Array<{ url: string; range: string | null }> = []
    return {
      asked,
      mediaRoot,
      mediaSecret: 'media-secret',
      publicUrl: 'https://app.example.test',
      space: {
        endpoint: 'https://space.example.test',
        region: 'test',
        bucket: 'test',
        accessKeyId: 'example',
        secretAccessKey: 'example'
      },
      playlists: { get: async (_video, file) => playlists[file] },
      fetch: async (input, init) => {
        const url = input instanceof Request ? input.url : input.toString()
        asked.push({ url, range: new Headers(init?.headers).get('range') })
        return await (new URL(url).pathname.endsWith('.m3u8')
          ? missing()
          : answer())
      }
    }
  }

  const refusal = async (pending: Promise<unknown>): Promise<HttpError> => {
    try {
      await pending
    } catch (error: unknown) {
      expect(error).instanceOf(HttpError)
      return error as HttpError
    }
    throw new Error('expected a refusal')
  }

  it('presigns a recording the Space keeps as one file, for ten minutes', async function () {
    const from = deps({ 'master.m3u8': MASTER, 'video.m3u8': ONE_FILE })
    const answer = await videoDownload(from, video(), USER, NOW)
    const url = new URL(answer.url)
    expect(url.pathname).equals(`/videos/vid_one-${'a'.repeat(32)}/video.mp4`)
    expect(url.searchParams.get('X-Amz-Expires')).equals('600')
    expect(url.searchParams.get('X-Amz-Date')).equals('20260921T180000Z')
    expect(answer).deep.equals({
      videoId: 'vid_one',
      url: answer.url,
      expiresAt: EXPIRES,
      filename: 'Demo recording.mp4',
      sizeBytes: 12345
    })
    // Only a byte of it is read, to learn its length.
    expect(from.asked).deep.equals([{ url: answer.url, range: 'bytes=0-0' }])
  })

  it('signs the path of a single file on this host, for the same time', async function () {
    const from = deps()
    const answer = await videoDownload(
      from,
      video({ storage: 'local' }),
      USER,
      NOW
    )
    const path = answer.url.replace('https://app.example.test', '')
    expect(answer.expiresAt).equals(EXPIRES)
    expect(answer.sizeBytes).equals(12)
    const media = parseMediaPath(path)
    expect(media?.dir).equals('work/videos/vid_one')
    expect(media?.rest).equals('video.mp4')
    const end = Date.parse(EXPIRES)
    expect(media?.expires).equals(end / 1000)
    expect(verifyMediaPath('media-secret', path, end - 1).ok).equals(true)
    expect(verifyMediaPath('media-secret', path, end).ok).equals(false)
    expect(DOWNLOAD_URL_TTL_SEC).equals(600)
    expect(from.asked).deep.equals([])
  })

  const PREFIX = `videos/vid_one-${'a'.repeat(32)}/`
  const SIZES = { 'init.mp4': 4, 'seg000000.m4s': 100, 'seg000001.m4s': 50 }

  it('links to one kept as segments by a signed URL of our own, with the length they add up to', async function () {
    const kept = { 'master.m3u8': MASTER, 'video.m3u8': SEGMENTS }
    const from = deps(kept, async () =>
      // Stills and playlists are listed beside them, and are not counted.
      listing(PREFIX, { ...SIZES, 'video.m3u8': 900, 'other.jpg': 7 })
    )
    const end = Date.parse(EXPIRES)
    for (const [row, sizeBytes] of [
      [video(), 154],
      [video({ id: 'vid_pieces', storage: 'local' }), 23]
    ] as const) {
      const answer = await videoDownload(from, row, USER, NOW)
      const url = new URL(answer.url)
      expect(url.origin).equals('https://app.example.test')
      expect(url.pathname).equals(`/api/v1/videos/${row.id}/download/file`)
      expect(answer.expiresAt).equals(EXPIRES)
      expect(answer.filename).equals('Demo recording.mp4')
      expect(answer.sizeBytes, row.storage).equals(sizeBytes)
      const query = Object.fromEntries(url.searchParams)
      const by = (
        id: string,
        now: number,
        asked: { by?: unknown; t?: unknown } = query
      ): string | undefined => downloadedBy('media-secret', id, asked, now)
      const mark = by(row.id, end - 1)
      expect(mark).equals(query.by).not.equals(undefined)
      expect(by(row.id, end)).equals(undefined)
      expect(by('vid_other', NOW)).equals(undefined)
      expect(by(row.id, NOW, { t: query.t })).equals(undefined)
      expect(by(row.id, NOW, { ...query, by: 'another' })).equals(undefined)
      // Each link of one account has its mark, which is not its id.
      expect(answer.url).not.includes(USER)
      const markOf = (id: string, user: string): string | null =>
        new URL(
          joinedPath('media-secret', id, user, NOW),
          url.origin
        ).searchParams.get('by')
      expect(markOf('vid_other', USER)).equals(mark)
      expect(markOf(row.id, 'usr_other')).not.equals(mark)

      const { recording, filename } = await joinedDownload(from, row, NOW)
      expect(filename).equals(answer.filename)
      expect(recording.sizeBytes).equals(sizeBytes)
      expect(recording.pieces.map(({ file }) => file)).deep.equals([
        'init.mp4',
        'seg000000.m4s',
        'seg000001.m4s'
      ])
    }
    // Each asked the Space for one listing, and nothing of each segment.
    expect(from.asked).length(2)
    for (const { url } of from.asked)
      expect(new URL(url).searchParams.get('prefix')).equals(PREFIX)
  })

  it('lists a recording lent by another store where it is', async function () {
    const from = deps(
      { 'master.m3u8': MASTER, 'video.m3u8': SEGMENTS },
      async () => listing('videos/vid_one/', SIZES)
    )
    from.space = {
      ...from.space,
      readOnlySource: {
        ...from.space,
        bucket: 'lent',
        keys: Object.keys(SIZES).map(file => `videos/vid_one/${file}`)
      }
    }
    const answer = await videoDownload(
      from,
      video({ spaceSecret: null }),
      USER,
      NOW
    )
    expect(answer.sizeBytes).equals(154)
    expect(new URL(from.asked[0].url).host).equals('lent.space.example.test')
  })

  it('refuses pieces that do not make one file, and says why', async function () {
    const changed = SEGMENTS.replace(
      '#EXTINF:2,',
      '#EXT-X-DISCONTINUITY\n#EXT-X-MAP:URI="init000001.mp4"\n#EXTINF:2,'
    )
    const spaced = (
      playlist: string,
      answer?: () => Promise<Response>
    ): ReturnType<typeof deps> =>
      deps({ 'master.m3u8': MASTER, 'video.m3u8': playlist }, answer)
    const local = (id: string): DownloadableVideo =>
      video({ id, storage: 'local' })
    for (const [from, row, code, reason] of [
      [spaced(changed), video(), 'conflict', 'changed its video format'],
      [
        spaced(SEGMENTS.replace('#EXT-X-ENDLIST\n', '')),
        video(),
        'conflict',
        'being processed'
      ],
      [spaced('#EXTM3U\n#EXT-X-ENDLIST\n'), video(), 'conflict', 'no file'],
      // One segment the playlist lists is not there.
      [
        spaced(SEGMENTS, async () =>
          listing(PREFIX, { 'init.mp4': 4, 'seg000000.m4s': 100 })
        ),
        video(),
        'conflict',
        'no file'
      ],
      [
        spaced(SEGMENTS, async () => new Response('', { status: 503 })),
        video(),
        'unavailable',
        'try again'
      ],
      [deps(), local('vid_short'), 'conflict', 'no file'],
      [deps(), local('vid_nolist'), 'conflict', 'no file'],
      [deps(), local('vid_odd'), 'conflict', 'no file']
    ] as const) {
      for (const ask of [
        async () => await videoDownload(from, row, USER, NOW),
        async () => await joinedDownload(from, row, NOW)
      ]) {
        const error = await refusal(ask())
        expect(error.code, reason).equals(code)
        expect(error.message).includes(reason).not.includes('example.test')
      }
    }
    // A file of its own is fetched from where it is, not through here.
    const one = await refusal(joinedDownload(spaced(ONE_FILE), video(), NOW))
    expect(one.message).includes('no file')
  })

  it('refuses a video that is live, being processed, or without its files', async function () {
    const whole = { 'master.m3u8': MASTER, 'video.m3u8': ONE_FILE }
    const unset = deps(whole)
    unset.space = { ...unset.space, bucket: '' }
    for (const [from, row, reason] of [
      [deps(whole), video({ status: 'live' }), 'still live'],
      [deps(whole), video({ status: 'processing' }), 'being processed'],
      [deps(whole), video({ status: 'error' }), 'no file'],
      [deps(whole), video({ status: 'unavailable' }), 'no file'],
      [deps(), video(), 'no file'],
      [deps({ 'master.m3u8': MASTER }), video(), 'no file'],
      [unset, video(), 'no file'],
      [
        deps(whole, async () => new Response('', { status: 404 })),
        video(),
        'no file'
      ],
      [deps(), video({ id: 'vid_none', storage: 'local' }), 'no file']
    ] as const) {
      const error = await refusal(videoDownload(from, row, USER, NOW))
      expect(error.code, reason).equals('conflict')
      expect(error.message).includes(reason)
    }
  })

  it('says to try again when the Space cannot be read, never naming the URL', async function () {
    const whole = { 'master.m3u8': MASTER, 'video.m3u8': ONE_FILE }
    for (const answer of [
      async () => new Response('', { status: 503 }),
      // A whole file for a range says nothing about its length.
      async () => new Response('x', { status: 200 }),
      async () => {
        throw new Error('https://space.example.test/secret timed out')
      }
    ]) {
      const error = await refusal(
        videoDownload(deps(whole, answer), video(), USER, NOW)
      )
      expect(error.code).equals('unavailable')
      expect(error.message).not.includes('example.test')
    }
  })

  it('says to try again when a playlist cannot be read, and that there is no file only when it is not there', async function () {
    const away = async (): Promise<never> => {
      throw new Error('https://space.example.test/secret timed out')
    }
    // The cache answers nothing for each of these alike.
    const kept: Array<[Record<string, string>, string]> = [
      [{}, 'master.m3u8'],
      [{ 'master.m3u8': MASTER }, 'video.m3u8']
    ]
    for (const [held, file] of kept) {
      for (const [missing, code] of [
        [async () => new Response('', { status: 503 }), 'unavailable'],
        [async () => new Response('', { status: 403 }), 'unavailable'],
        [away, 'unavailable'],
        // Back by the time it is asked: the next request reads it.
        [async () => new Response('#', { status: 206 }), 'unavailable'],
        [async () => new Response('', { status: 404 }), 'conflict']
      ] as const) {
        const from = deps(held, undefined, missing)
        const error = await refusal(videoDownload(from, video(), USER, NOW))
        expect(error.code, file).equals(code)
        expect(error.message).not.includes('example.test')
        expect(
          from.asked.map(({ url, range }) => [
            new URL(url).pathname.split('/').at(-1),
            range
          ])
        ).deep.equals([[file, 'bytes=0-0']])
      }
      // The read itself failed, and nothing more is asked.
      const failing = deps()
      failing.playlists = {
        get: async (_video, name) => (name === file ? await away() : held[name])
      }
      const error = await refusal(videoDownload(failing, video(), USER, NOW))
      expect(error.code, file).equals('unavailable')
      expect(error.message).not.includes('example.test')
      expect(failing.asked).deep.equals([])
    }
  })

  it('names the file for the title, without what a file system refuses', async function () {
    const named = async (title: string): Promise<string> =>
      (
        await videoDownload(
          deps(),
          video({ storage: 'local', title }),
          USER,
          NOW
        )
      ).filename
    expect(await named('Demo Hawks / Demo Owls: "Final"\n')).equals(
      'Demo Hawks Demo Owls Final.mp4'
    )
    expect(await named('../../etc/passwd')).equals('etc passwd.mp4')
    expect(await named(' /:* ')).equals('vid_one.mp4')
    expect(await named('x'.repeat(300))).equals(`${'x'.repeat(100)}.mp4`)
  })
})
