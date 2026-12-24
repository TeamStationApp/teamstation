import { execFile } from 'node:child_process'
import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

import { expect } from 'chai'
import { after, before, describe, it } from 'mocha'

import { type ApiKeyPermission, asApiKey } from '../../common/apiKeys'
import { userIdOfGumbo } from '../../common/userId'
import { type GroupFixture, groupFixture } from '../../test/groupFixtures'
import { encodeFragmented, FFMPEG } from '../../test/wallClockFixtures'
import { startFakeSpace } from '../dev/fakeSpace'
import { placeSegmentOnTimeline } from '../live/segmentClock'
import { joinedPath } from '../media/downloadVideo'
import { ffprobeFor, MEDIA_PLAYLIST, remuxToHls } from '../media/ffmpeg'
import type { MediaContext } from '../media/mediaContext'
import { signQueryToken } from '../media/mediaTokens'
import { apiKeyRoutes } from './apiKeys'
import { devMediaRoutes } from './devMedia'
import { directorUploadRoutes } from './directorUploads'
import { mediaRoutes } from './media'

const GAME = 'gam_download'
const SECRET = 'b'.repeat(32)
const PIECES_SECRET = 'd'.repeat(32)
/** Long enough for three segments. */
const TAKE_SEC = 14
/** When a camera that went away is back, six seconds after its first take. */
const BACK_AT_SEC = 20
const FPS = 30
const run = promisify(execFile)

/**
 * A recording sent in and fetched back with an API key, over HTTP: the real
 * upload and media routes, FFmpeg, and a Space that checks signatures.
 */
describe('uploading and downloading a recording with an API key', function () {
  this.timeout(120000)
  let f: GroupFixture
  let root = ''
  let media: MediaContext
  let store: Awaited<ReturnType<typeof startFakeSpace>> | undefined

  before(async function () {
    root = await mkdtemp(join(tmpdir(), 'tsVideoDownload-'))
    f = await groupFixture(undefined, undefined, (app, fixture) => {
      media = fixture.media
      media.mediaRoot = join(root, 'media')
      app.use(
        '/api/v1',
        apiKeyRoutes(fixture.db, { sessionSecret: 'download-test' })
      )
      app.use('/api/v1', mediaRoutes(fixture.db, media))
      app.use(
        '/api/v1',
        directorUploadRoutes(fixture.db, {
          uploadsDir: join(root, 'uploads'),
          mediaRoot: media.mediaRoot,
          ffmpegPath: FFMPEG,
          space: media.space
        })
      )
      app.use(devMediaRoutes(media.mediaRoot, media.mediaSecret))
    })
    store = await startFakeSpace({ space: f.h.space, dir: join(root, 'space') })
    f.h.space.endpoint = store.url
    await f.h.db
      .insertInto('games')
      .values({
        id: GAME,
        home_team_id: f.teamA,
        away_team_id: f.teamB,
        start_at: new Date()
      })
      .execute()

    await encodeFragmented(join(root, 'take.mp4'), {
      codec: 'h264',
      seconds: TAKE_SEC,
      sound: true
    })
    for (const layout of ['single-file', 'segments'] as const) {
      await mkdir(join(root, layout))
      await remuxToHls(FFMPEG, {
        input: join(root, 'take.mp4'),
        outDir: join(root, layout),
        videoTag: null,
        layout
      })
    }
    await writeReturned(join(root, 'segments'), join(root, 'returned'))
    const inSpace = join(root, 'space/videos')
    const onHost = join(media.mediaRoot, 'work/videos')
    for (const [id, storage, layout, more] of [
      ['vid_space', 'spaces', 'single-file', {}],
      ['vid_secret', 'spaces', 'single-file', { space_secret: SECRET }],
      ['vid_host', 'local', 'single-file', {}],
      ['vid_pieces', 'spaces', 'segments', {}],
      [
        'vid_piecesSecret',
        'spaces',
        'segments',
        { space_secret: PIECES_SECRET }
      ],
      ['vid_piecesHost', 'local', 'segments', {}],
      ['vid_returned', 'spaces', 'returned', {}],
      ['vid_hidden', 'spaces', 'single-file', { hidden: true }],
      ['vid_live', 'spaces', 'single-file', { status: 'live' }]
    ] as const) {
      const secret = 'space_secret' in more ? `-${more.space_secret}` : ''
      await cp(
        join(root, layout),
        join(storage === 'local' ? onHost : inSpace, `${id}${secret}`),
        { recursive: true }
      )
      await f.h.db
        .insertInto('videos')
        .values({
          id,
          title: 'Demo Hawks: final',
          game_id: GAME,
          kind: 'program',
          status: 'ready',
          storage,
          ...more
        })
        .execute()
    }
  })

  after(async function () {
    store?.server.close()
    await f?.h.close()
    if (root !== '') await rm(root, { recursive: true, force: true })
  })

  const keyFor = async (
    person: number,
    permissions: ApiKeyPermission[]
  ): Promise<string> => {
    await f.h.resetLimits()
    const made = await f.h.request(
      'POST',
      '/me/api-keys',
      { name: 'Recordings', permissions },
      person
    )
    expect(made.status).equals(201)
    return asApiKey(await made.json()).secret ?? ''
  }

  const download = async (
    id: string,
    token: string | number | null
  ): Promise<{ status: number; body: any }> => {
    const answer = await f.h.request(
      'GET',
      `/videos/${id}/download`,
      undefined,
      token
    )
    return { status: answer.status, body: await answer.json() }
  }

  const linkTo = async (id: string): Promise<URL> =>
    new URL((await download(id, 101)).body.url, f.h.origin)

  /**
   * `from` as a camera that went away and came back leaves it: its segments
   * again after a break, moved on along the clock, under the same init.
   */
  async function writeReturned(from: string, to: string): Promise<void> {
    await cp(from, to, { recursive: true })
    const init = await readFile(join(from, 'init.mp4'))
    const playlist = await readFile(join(from, MEDIA_PLAYLIST), 'utf8')
    const names = (await readdir(from))
      .filter(name => name.endsWith('.m4s'))
      .sort()
    expect(names).length(3)
    const later = (name: string): string =>
      `seg${String(Number(name.slice(3, 9)) + names.length).padStart(6, '0')}.m4s`
    for (const name of names) {
      const moved = placeSegmentOnTimeline(
        init,
        await readFile(join(from, name)),
        BACK_AT_SEC
      )
      await writeFile(join(to, later(name)), moved!)
    }
    const lines = playlist.trim().split('\n')
    const media = lines.slice(
      lines.findIndex(line => line.startsWith('#EXTINF:')),
      lines.indexOf('#EXT-X-ENDLIST')
    )
    await writeFile(
      join(to, MEDIA_PLAYLIST),
      [
        ...lines.slice(0, -1),
        '#EXT-X-DISCONTINUITY',
        ...media.map(line => (line.startsWith('#') ? line : later(line))),
        '#EXT-X-ENDLIST',
        ''
      ].join('\n')
    )
  }

  /** What a layout's pieces make, end to end. */
  const joinedOf = async (layout: string): Promise<Buffer> => {
    const dir = join(root, layout)
    const names = (await readdir(dir)).filter(name => name.endsWith('.m4s'))
    return Buffer.concat(
      await Promise.all(
        ['init.mp4', ...names.sort()].map(
          async name => await readFile(join(dir, name))
        )
      )
    )
  }

  /** Every frame of a file decoded, and how long it says it runs. */
  const watched = async (
    file: string
  ): Promise<{ frames: number; sound: number; durationSec: number }> => {
    // Any decoding error at all fails it.
    const { stderr } = await run(FFMPEG, [
      ...['-v', 'error', '-xerror', '-i', file, '-f', 'null', '-']
    ])
    expect(stderr).equals('')
    const { stdout } = await run(ffprobeFor(FFMPEG), [
      ...['-v', 'error', '-count_frames', '-of', 'json'],
      ...['-show_entries', 'stream=codec_type,nb_read_frames:format=duration'],
      file
    ])
    const { streams, format } = JSON.parse(stdout)
    const counted = (type: string): number =>
      Number(
        streams.find((one: any) => one.codec_type === type)?.nb_read_frames
      )
    return {
      frames: counted('video'),
      sound: counted('audio'),
      durationSec: Number(format.duration)
    }
  }

  const audited = async (
    id: string
  ): Promise<Array<{ by: string | null; key: string | null; row: string }>> =>
    (
      await f.h.db
        .selectFrom('audit_log')
        .selectAll()
        .where('entity_type', '=', 'video')
        .where('entity_id', '=', id)
        .where('path', '=', `/api/v1/videos/${id}/download`)
        .execute()
    ).map(row => ({
      by: row.actor_user_id,
      key: row.user_api_key_id,
      row: JSON.stringify(row)
    }))

  it('hands a video read key the whole file, from the Space and from this host', async function () {
    const key = await keyFor(101, ['video:read'])
    const whole = await readFile(join(root, 'single-file/video.mp4'))
    for (const id of ['vid_space', 'vid_secret', 'vid_host']) {
      const asked = Date.now()
      const { status, body } = await download(id, key)
      expect(status, id).equals(200)
      expect(Object.keys(body).sort()).deep.equals([
        'expiresAt',
        'filename',
        'sizeBytes',
        'url',
        'videoId'
      ])
      expect(body.videoId).equals(id)
      expect(body.filename).equals('Demo Hawks final.mp4')
      expect(body.sizeBytes).equals(whole.length)
      expect(Date.parse(body.expiresAt) - asked).within(598_000, 605_000)
      // Nothing but the URL is needed to fetch it.
      const file = await fetch(new URL(body.url, f.h.origin))
      expect(file.status, id).equals(200)
      expect(
        Buffer.from(await file.arrayBuffer()).equals(whole),
        `${id}'s bytes`
      ).equals(true)

      // The request is recorded, with the key that made it and never the URL.
      const rows = await audited(id)
      expect(rows, id).length(1)
      expect(rows[0].by).equals(userIdOfGumbo(101))
      expect(rows[0].key).not.equals(null)
      expect(rows[0].row).not.includes('X-Amz')
      expect(rows[0].row).not.includes('/media/')
      expect(rows[0].row).not.includes(SECRET)
    }
  })

  it('refuses whoever may not watch it, as playback does', async function () {
    const outsider = await keyFor(103, ['video:read'])
    for (const [id, token, status] of [
      ['vid_space', null, 401],
      ['vid_space', outsider, 403],
      ['vid_space', 103, 403],
      ['vid_hidden', 101, 404],
      ['vid_none', 101, 404]
    ] as const) {
      const answer = await download(id, token)
      expect(answer.status, `${id} ${String(status)}`).equals(status)
      expect(answer.body.url).equals(undefined)
      const playback = await f.h.request(
        'GET',
        `/videos/${id}/playback`,
        undefined,
        token
      )
      expect(playback.status, `${id} playback`).equals(status)
    }
    expect((await download('vid_space', outsider)).body.code).equals(
      'membersOnly'
    )
    // A key without the area never reaches the route.
    const other = await keyFor(101, ['schedule:write', 'live:write'])
    const refused = await download('vid_space', other)
    expect(refused.status).equals(403)
    expect(refused.body.message).equals('This API key cannot do that')
  })

  it('joins one kept as segments into one file while it is sent, and keeps no copy', async function () {
    const key = await keyFor(101, ['video:read'])
    for (const [id, layout, takes, lastsSec] of [
      ['vid_pieces', 'segments', 1, TAKE_SEC],
      ['vid_piecesSecret', 'segments', 1, TAKE_SEC],
      ['vid_piecesHost', 'segments', 1, TAKE_SEC],
      ['vid_returned', 'returned', 2, BACK_AT_SEC + TAKE_SEC]
    ] as const) {
      const whole = await joinedOf(layout)
      const { status, body } = await download(id, key)
      expect(status, id).equals(200)
      expect(body.sizeBytes).equals(whole.length)
      const url = new URL(body.url, f.h.origin)
      expect(url.pathname).equals(`/api/v1/videos/${id}/download/file`)
      expect(body.url).not.includes(PIECES_SECRET)
      const rows = await audited(id)
      expect(rows, id).length(1)
      expect(rows[0].row).not.includes(url.searchParams.get('t'))

      const before = await readdir(root, { recursive: true })
      // Nothing but the URL is needed to fetch it.
      const file = await fetch(url)
      expect(file.status, id).equals(200)
      expect(file.headers.get('content-length')).equals(String(whole.length))
      expect(file.headers.get('content-disposition')).equals(
        'attachment; filename="Demo Hawks final.mp4"'
      )
      const bytes = Buffer.from(await file.arrayBuffer())
      expect(bytes.equals(whole), `${id}'s bytes`).equals(true)
      expect(await readdir(root, { recursive: true })).deep.equals(before)

      // One transfer that broke off goes on from where it was.
      const middle = Math.floor(whole.length / 2)
      const rest = await fetch(url, {
        headers: {
          range: `bytes=${middle}-`,
          'if-range': file.headers.get('etag') ?? ''
        }
      })
      expect(rest.status).equals(206)
      expect(
        Buffer.from(await rest.arrayBuffer()).equals(whole.subarray(middle)),
        `${id}'s second half`
      ).equals(true)

      // And it is a video: every frame, with the time the camera was away.
      const saved = join(root, 'saved.mp4')
      await writeFile(saved, bytes)
      const seen = await watched(saved)
      await rm(saved)
      expect(seen.frames, id).equals(takes * TAKE_SEC * FPS)
      expect(seen.sound, id).greaterThan(takes * TAKE_SEC * 45)
      expect(seen.durationSec, id).within(lastsSec - 0.2, lastsSec + 0.2)
    }
  })

  it('sends the joined file only to a link that is good, for a video still there', async function () {
    const at = await linkTo('vid_pieces')
    const status = async (url: URL | string): Promise<number> => {
      const answer = await fetch(url)
      await answer.body?.cancel()
      return answer.status
    }
    const bare = at.origin + at.pathname
    const past = signQueryToken(
      media.mediaSecret,
      `download:vid_pieces:${at.searchParams.get('by') ?? ''}`,
      Date.now() - 3_600_000,
      600
    )
    for (const url of [
      bare,
      `${bare}?t=nonsense`,
      `${bare}?by=${at.searchParams.get('by') ?? ''}&t=${past}`,
      // Its own token, under another account's mark or none.
      at.href.replace('by=', 'by=x'),
      `${bare}?t=${at.searchParams.get('t') ?? ''}`,
      // Another video's link, and a player's token for this one.
      at.href.replace('vid_pieces', 'vid_returned'),
      `${bare}?t=${signQueryToken(media.mediaSecret, 'hls:vid_pieces')}`
    ])
      expect(await status(url), url).equals(403)
    expect(await status(at)).equals(200)

    // One read that fails is tried again, and the file is whole.
    store!.faults.set({
      method: 'GET',
      key: /vid_pieces\/seg000001\.m4s$/,
      status: 503,
      times: 1
    })
    const file = await fetch(at)
    expect(
      Buffer.from(await file.arrayBuffer()).equals(await joinedOf('segments'))
    ).equals(true)

    const set = async (values: {
      hidden?: boolean
      status?: 'ready' | 'live'
    }): Promise<void> => {
      await f.h.db
        .updateTable('videos')
        .set(values)
        .where('id', '=', 'vid_pieces')
        .execute()
    }
    await set({ hidden: true })
    expect(await status(at)).equals(404)
    await set({ hidden: false, status: 'live' })
    expect(await status(at)).equals(409)
    await set({ status: 'ready' })
  })

  it('sends only so many joined files at once from one worker, and fewer to one account', async function () {
    const at = await linkTo('vid_pieces')
    const linkOf = (user: string): URL =>
      new URL(
        joinedPath(media.mediaSecret, 'vid_pieces', user, Date.now()),
        at.origin
      )
    store!.faults.set({ key: /vid_pieces\/init\.mp4$/, delayMs: 1500 })
    try {
      const refused = async (url: URL, says: string): Promise<void> => {
        const answer = await fetch(url)
        expect(answer.status).equals(503)
        expect(answer.headers.get('retry-after')).equals('60')
        expect((await answer.json()).message).includes(says)
      }
      const four = (url: URL): Array<Promise<Response>> =>
        Array.from({ length: 4 }, async () => await fetch(url))
      const held = four(at)
      await new Promise(resolve => setTimeout(resolve, 300))
      // Another link of the same account's is no way round it.
      await refused(await linkTo('vid_pieces'), 'You are downloading several')
      for (const user of ['usr_b', 'usr_c', 'usr_d'])
        held.push(...four(linkOf(user)))
      await new Promise(resolve => setTimeout(resolve, 400))
      await refused(linkOf('usr_e'), 'Too many recordings')
      for (const answer of await Promise.all(held)) {
        expect(answer.status).equals(200)
        await answer.arrayBuffer()
      }
    } finally {
      store!.faults.clear()
    }
    const after = await fetch(at)
    expect(after.status).equals(200)
    await after.arrayBuffer()
  })

  it('answers 409 with the reason for one still live, or that changed its format', async function () {
    await f.h.db
      .insertInto('videos')
      .values({
        id: 'vid_changed',
        title: 'Demo Hawks: two cameras',
        game_id: GAME,
        kind: 'live',
        status: 'ready',
        storage: 'spaces'
      })
      .execute()
    const dir = join(root, 'space/videos/vid_changed')
    await cp(join(root, 'returned'), dir, { recursive: true })
    await cp(join(dir, 'init.mp4'), join(dir, 'init000003.mp4'))
    const playlist = await readFile(join(dir, MEDIA_PLAYLIST), 'utf8')
    await writeFile(
      join(dir, MEDIA_PLAYLIST),
      playlist.replace(
        '#EXT-X-DISCONTINUITY',
        '#EXT-X-DISCONTINUITY\n#EXT-X-MAP:URI="init000003.mp4"'
      )
    )
    for (const [id, reason] of [
      ['vid_changed', 'changed its video format'],
      ['vid_live', 'still live']
    ]) {
      const { status, body } = await download(id, 101)
      expect(status, id).equals(409)
      expect(body.message).includes(reason)
      expect(await audited(id), `${id}'s audit rows`).deep.equals([])
    }
  })

  it('answers 503 while the Space cannot be read, and 409 only once it says a recording is not there', async function () {
    const inSpace = join(root, 'space/videos')
    for (const id of ['vid_away', 'vid_gone']) {
      if (id === 'vid_away')
        await cp(join(root, 'segments'), join(inSpace, id), { recursive: true })
      await f.h.db
        .insertInto('videos')
        .values({
          id,
          title: 'Demo Hawks: practice',
          game_id: GAME,
          kind: 'program',
          status: 'ready',
          storage: 'spaces'
        })
        .execute()
    }
    const playlist = /vid_away\/.*\.m3u8$/
    for (const status of [503, 403]) {
      store!.faults.set({ key: playlist, status })
      const failed = await download('vid_away', 101)
      expect(failed.status, `the Space's ${status}`).equals(503)
      expect(failed.body.url).equals(undefined)
      store!.faults.clear()
    }
    const at = f.h.space.endpoint
    f.h.space.endpoint = 'http://127.0.0.1:1'
    try {
      expect((await download('vid_away', 101)).status).equals(503)
    } finally {
      f.h.space.endpoint = at
    }
    // Back, it is read, and has a link. A worker shares one
    // read of an unverified video's playlist, a failed one too, for a second.
    let back = await download('vid_away', 101)
    for (let tries = 0; tries < 20 && back.status === 503; tries += 1) {
      await new Promise(resolve => setTimeout(resolve, 250))
      back = await download('vid_away', 101)
    }
    expect(back.status).equals(200)
    const gone = await download('vid_gone', 101)
    expect(gone.status).equals(409)
    expect(gone.body.message).includes('no file')
  })

  it('takes a recording in with video write, which can be downloaded once it is ready', async function () {
    const take = await readFile(join(root, 'take.mp4'))
    const opening = {
      gameId: GAME,
      title: 'Demo take',
      filename: 'take.mp4',
      sizeBytes: take.length,
      startAt: new Date().toISOString()
    }
    const reader = await keyFor(101, ['video:read'])
    expect(
      (await f.h.request('POST', '/director/uploads', opening, reader)).status
    ).equals(403)
    // The routes' own check still stands: 103 films neither team.
    const outsider = await keyFor(103, ['video:write'])
    expect(
      (await f.h.request('POST', '/director/uploads', opening, outsider)).status
    ).equals(404)

    const key = await keyFor(101, ['video:write'])
    const opened = await f.h.request('POST', '/director/uploads', opening, key)
    expect(opened.status).equals(201)
    const { uploadId, partSize, parts } = await opened.json()
    for (let index = 0; index < parts; ++index) {
      const sent = await fetch(
        `${f.h.origin}/api/v1/director/uploads/${uploadId}/parts/${index}`,
        {
          method: 'PUT',
          headers: {
            authorization: `Bearer ${key}`,
            'content-type': 'application/octet-stream'
          },
          body: take.subarray(index * partSize, (index + 1) * partSize)
        }
      )
      expect(sent.status, `part ${index}`).equals(200)
    }
    const finish = await f.h.request(
      'POST',
      `/director/uploads/${uploadId}/finish`,
      {},
      key
    )
    expect(finish.status).equals(202)

    let state: any
    const deadline = Date.now() + 60_000
    do {
      await new Promise(resolve => setTimeout(resolve, 250))
      const answer = await f.h.request(
        'GET',
        `/director/uploads/${uploadId}`,
        undefined,
        key
      )
      expect(answer.status).equals(200)
      state = await answer.json()
    } while (state.state === 'assembling' && Date.now() < deadline)
    expect(state.state, state.message).equals('ready')

    const playback = await f.h.request(
      'GET',
      `/videos/${state.videoId}/playback`,
      undefined,
      key
    )
    expect(playback.status).equals(200)
    expect((await playback.json()).unavailable).equals(false)
    const { status, body } = await download(state.videoId, key)
    expect(status).equals(200)
    const file = await fetch(new URL(body.url, f.h.origin))
    const saved = join(root, 'sent.mp4')
    await writeFile(saved, Buffer.from(await file.arrayBuffer()))
    expect((await watched(saved)).frames).equals(TAKE_SEC * FPS)
  })
})
