import { execFile } from 'node:child_process'
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile
} from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

import { expect } from 'chai'
import type { Kysely } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import { migrations } from '../../migrate/migrations'
import { migrateUp } from '../../migrate/runner'
import { testDatabaseUrl } from '../../migrate/testDatabase'
import { answerListOrDelete } from '../../test/heldSpace'
import { addPerson } from '../../test/scoreboardKit'
import { listenScreenScopes } from '../../test/screenScopeNotices'
import type { Database } from '../db/database'
import { makeDatabase } from '../db/database'
import { KEEP_STREAM_TIMES } from '../media/ffmpeg'
import type { SpaceSettings } from '../media/spacesHls'
import type { LiveControllerOptions } from './controller'
import {
  finishStream,
  liveVideoDir,
  REPLACED_BY_UPLOAD,
  settleLiveWork,
  sweepLocalCopies,
  sync
} from './controller'
import {
  listedSegments,
  placeSegmentOnTimeline,
  timelineStartSec
} from './segmentClock'
import {
  LIVE_PLAYLIST_NAME,
  WRITER_INIT_NAME,
  WRITER_PLAYLIST_NAME
} from './splitter'

/**
 * The end of a game, from the moment the window shuts.
 *
 * This is the path with the most to go wrong in it and the least chance of
 * anybody noticing when it does: it runs after the stream has gone, with
 * nobody watching, and what it decides is whether a game that was filmed still
 * exists an hour later. So it is exercised whole — a real playlist ffmpeg
 * wrote, a real remux, a real upload to a stand-in Space — against a scratch
 * database, and skipped where there is no Postgres.
 */
const run = promisify(execFile)
const FFMPEG = process.env.TS_FFMPEG ?? '/opt/homebrew/bin/ffmpeg'
const adminUrl = testDatabaseUrl
const scratchName = `teamstation_finish_${Date.now()}`
const scratchUrl = adminUrl.replace(/\/[^/]*$/, `/${scratchName}`)

describe('the end of a live stream', function () {
  this.timeout(120000)

  let admin: Pool | undefined
  let db: Kysely<Database> | undefined
  let mediaRoot = ''
  let space: Server | undefined
  const held = new Map<string, Buffer>()
  let options: LiveControllerOptions | undefined

  before(async function () {
    admin = new Pool({ connectionString: adminUrl })
    try {
      await admin.query('select 1')
    } catch {
      await admin.end()
      admin = undefined
      this.skip()
      return
    }
    await admin.query(`create database ${scratchName}`)
    const pool = new Pool({ connectionString: scratchUrl })
    await migrateUp(pool, migrations)
    await pool.end()
    db = makeDatabase(scratchUrl)
    mediaRoot = await mkdtemp(join(tmpdir(), 'tsFinish-'))

    space = createServer((req, res) => {
      const key = (req.url ?? '').split('?')[0] ?? ''
      if (answerListOrDelete(held, req, res)) return
      if (req.method === 'PUT') {
        const chunks: Buffer[] = []
        req.on('data', chunk => chunks.push(chunk as Buffer))
        req.on('end', () => {
          held.set(key, Buffer.concat(chunks))
          res.writeHead(200).end()
        })
        return
      }
      const body = held.get(key)
      if (body == null) {
        res.writeHead(404).end()
        return
      }
      if (req.headers.range != null) {
        res
          .writeHead(206, {
            'content-range': `bytes 0-0/${body.length}`,
            'content-length': '1'
          })
          .end(body.subarray(0, 1))
        return
      }
      res.writeHead(200, { 'content-length': String(body.length) }).end(body)
    })
    await new Promise<void>(resolve => {
      space?.listen(0, '127.0.0.1', resolve)
    })
    const address = space.address()
    const port =
      typeof address === 'object' && address != null ? address.port : 0
    const settings: SpaceSettings = {
      endpoint: `http://127.0.0.1:${port}`,
      region: 'sfo3',
      bucket: 'teamstation',
      accessKeyId: 'AKIAEXAMPLE000000000',
      secretAccessKey: 'secret',
      pathStyle: true
    }
    options = {
      db,
      live: {
        enabled: true,
        bindHost: '127.0.0.1',
        port: 1936,
        app: 'live',
        segmentSeconds: 2,
        freeDiskFloorGb: 1
      },
      ffmpegPath: FFMPEG,
      mediaRoot,
      workDir: join(mediaRoot, 'work'),
      sessionSecret: 'a'.repeat(32),
      space: settings,
      log: () => undefined
    }
  })

  after(async function () {
    space?.close()
    if (db != null) await db.destroy()
    if (mediaRoot !== '') await rm(mediaRoot, { recursive: true, force: true })
    if (admin != null) {
      await admin.query(`drop database if exists ${scratchName}`)
      await admin.end()
    }
  })

  /** A live stream and the hidden video it writes into, as `create` makes them. */
  async function makeStream(options: {
    id: string
    videoId: string
    published: boolean
  }): Promise<void> {
    const now = new Date()
    for (const side of ['home', 'away']) {
      await db
        ?.insertInto('teams')
        .values({
          id: `tem_${side}_${options.id}`,
          name: side === 'home' ? 'Demo Home' : 'Demo Away',
          created_at: now,
          updated_at: now
        })
        .execute()
    }
    await db
      ?.insertInto('games')
      .values({
        id: `gam_${options.id}`,
        home_team_id: `tem_home_${options.id}`,
        away_team_id: `tem_away_${options.id}`,
        start_at: now,
        created_at: now,
        updated_at: now
      })
      .execute()
    await db
      ?.insertInto('videos')
      .values({
        id: options.videoId,
        game_id: `gam_${options.id}`,
        kind: 'live',
        title: 'Demo Away at Demo Home',
        storage: 'local',
        status: 'processing',
        hidden: !options.published,
        created_at: now,
        updated_at: now
      })
      .execute()
    // A key publishes video as somebody.
    const owner = await addPerson(db!, `owner_${options.id}`)
    await db
      ?.insertInto('live_streams')
      .values({
        id: options.id,
        game_id: `gam_${options.id}`,
        team_id: `tem_home_${options.id}`,
        user_id: owner.userId,
        key_hash: `hash_${options.id}`,
        key_prefix: 'ts_demo',
        key_cipher: 'v1.x.y.z',
        state: options.published ? 'publishing' : 'idle',
        opens_at: new Date(now.getTime() - 3_600_000),
        closes_at: new Date(now.getTime() + 3_600_000),
        video_id: options.videoId,
        first_published_at: options.published ? now : null,
        last_published_at: options.published ? now : null,
        created_at: now,
        updated_at: now
      })
      .execute()
  }

  /**
   * Six seconds of real HEVC, written the way the live output writes it.
   *
   * `lateSound` adds sound from 3 s, either kept at its stream time as the
   * live leg writes it, or stamped from 0 s as it was before.
   */
  async function recordSomething(
    videoId: string,
    lateSound?: 'kept' | 'reset'
  ): Promise<string> {
    const dir = liveVideoDir(mediaRoot, videoId)
    await mkdir(dir, { recursive: true })
    const sound =
      lateSound == null
        ? []
        : [
            '-f',
            'lavfi',
            '-itsoffset',
            '3',
            '-i',
            'sine=frequency=1000:sample_rate=48000:duration=3'
          ]
    await run(
      FFMPEG,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'testsrc2=size=320x240:rate=30:duration=6',
        ...sound,
        '-c:v',
        'libx265',
        '-x265-params',
        'log-level=none',
        // A keyframe a second, so each 2 s segment is its own fragment.
        '-g',
        '30',
        '-tag:v',
        'hvc1',
        '-pix_fmt',
        'yuv420p',
        ...(lateSound == null ? [] : ['-c:a', 'aac']),
        '-f',
        'hls',
        '-hls_time',
        '2',
        '-hls_playlist_type',
        'event',
        '-hls_segment_type',
        'fmp4',
        ...(lateSound === 'kept' ? KEEP_STREAM_TIMES : []),
        '-hls_flags',
        'independent_segments',
        '-hls_segment_filename',
        join(dir, 'seg%06d.m4s'),
        join(dir, LIVE_PLAYLIST_NAME)
      ],
      { maxBuffer: 1 << 22 }
    )
    // ffmpeg closes a playlist it finished; a stream that was cut off has no
    // ENDLIST, which is the case this path exists for.
    const path = join(dir, LIVE_PLAYLIST_NAME)
    const playlist = await readFile(path, 'utf8')
    await writeFile(path, playlist.replace('#EXT-X-ENDLIST\n', ''))
    return dir
  }

  it('throws away the placeholder of a stream nobody ever used', async function () {
    if (options == null) this.skip()
    await makeStream({
      id: 'liv_unused',
      videoId: 'vid_unused',
      published: false
    })

    const notices = await listenScreenScopes(db!)
    const mark = notices.mark()
    await finishStream(options, 'liv_unused', 'the stream window closed')
    await settleLiveWork()
    // The stream ending, then its placeholder going: each tells the game.
    const heard = await notices.since(mark)
    await notices.close()
    expect(
      heard.filter(payload => payload.gameId != null).map(p => p.gameId)
    ).deep.equals(['gam_liv_unused', 'gam_liv_unused'])
    // A video ending or going changes its division's count, so the game's
    // teams are told with it.
    expect(
      heard.filter(payload => payload.teamId != null).map(p => p.teamId)
    ).include.members(['tem_home_liv_unused', 'tem_away_liv_unused'])

    const video = await db
      ?.selectFrom('videos')
      .select(['id'])
      .where('id', '=', 'vid_unused')
      .executeTakeFirst()
    expect(video, 'no recording, no row').equals(undefined)
    const stream = await db
      ?.selectFrom('live_streams')
      .select(['state', 'last_error as lastError'])
      .where('id', '=', 'liv_unused')
      .executeTakeFirst()
    expect(stream?.state).equals('ended')
    expect(stream?.lastError).equals('the stream window closed')
  })

  it('closes the playlist, packs the game up and puts it in the Space', async function () {
    if (options == null) this.skip()
    await makeStream({
      id: 'liv_played',
      videoId: 'vid_played',
      published: true
    })
    const dir = await recordSomething('vid_played')

    const notices = await listenScreenScopes(db!)
    const mark = notices.mark()
    await finishStream(options, 'liv_played', 'the stream window closed')
    // The writer never closes a playlist; the end of the stream does, after
    // its last segment. Read before anything else waits: the packing behind
    // it rewrites the playlist.
    const closed = await readFile(join(dir, LIVE_PLAYLIST_NAME), 'utf8')
    expect(closed.trimEnd().split('\n').slice(-2)).deep.equals([
      'seg000002.m4s',
      '#EXT-X-ENDLIST'
    ])
    const heard = await notices.since(mark)
    await notices.close()
    expect(
      heard.filter(payload => payload.gameId != null).map(p => p.gameId)
    ).deep.equals(['gam_liv_played', 'gam_liv_played'])
    // The recording lands on its division's count: the game's teams are
    // told with it.
    expect(
      heard.filter(payload => payload.teamId != null).map(p => p.teamId)
    ).include.members(['tem_home_liv_played', 'tem_away_liv_played'])
    // The video is watchable the moment the stream ends; the packing and the
    // upload happen behind it.
    const ready = await db
      ?.selectFrom('videos')
      .select(['status', 'duration_sec as durationSec'])
      .where('id', '=', 'vid_played')
      .executeTakeFirst()
    expect(ready?.status, 'watchable at once').equals('ready')
    expect(ready?.durationSec ?? 0, 'as long as the game was').greaterThan(5.5)

    await settleLiveWork()

    // The recording, segments under a playlist with no byte ranges, in
    // `recording/` beside the live pieces it was made from.
    const recording = join(dir, 'recording')
    expect((await stat(join(recording, 'init.mp4'))).size).greaterThan(0)
    const media = await readFile(join(recording, 'video.m3u8'), 'utf8')
    expect(media).contains('seg000000.m4s')
    expect(media).does.not.contain('BYTERANGE')
    await stat(join(recording, 'video.mp4')).then(
      () => expect.fail('no single file'),
      () => undefined
    )
    // The live pieces stay for whoever is still watching the stream that
    // just ended; they go with the local copy, hours later.
    expect((await stat(join(dir, 'seg000000.m4s'))).size).greaterThan(0)

    const row = await db
      ?.selectFrom('videos')
      .select([
        'storage',
        'codecs',
        'width',
        'spaces_verified_at as verifiedAt',
        'status_message as message'
      ])
      .where('id', '=', 'vid_played')
      .executeTakeFirst()
    expect(row?.storage, 'the Space has it').equals('spaces')
    expect(row?.codecs).equals('hvc1')
    expect(row?.width).equals(320)
    expect(row?.verifiedAt).not.equals(null)
    expect(row?.message).equals(null)

    // And what it uploaded is the recording as it lies, not the live pieces
    // it was made of: the same files, byte for byte.
    // Its poster is kept beside it under `stills/`, which is not the recording.
    const sent = [...held.entries()].filter(
      ([key]) => key.includes('vid_played') && !key.includes('/stills/')
    )
    const byName = (a: string, b: string): number => a.localeCompare(b)
    const names = sent.map(([key]) => key.split('/').at(-1)!).sort(byName)
    expect(names).deep.equals((await readdir(recording)).sort(byName))
    if (process.env.TS_PROOF_TRACE != null) {
      console.log(
        `\n    a finish with no origin: recording/ ${names.join(', ')}; in the Space under videos/vid_played-…/: ${sent
          .map(([key, bytes]) => `${key.split('/').at(-1)} (${bytes.length})`)
          .join(', ')}`
      )
    }
    for (const [key, bytes] of sent) {
      const name = key.split('/').at(-1)!
      expect(bytes.equals(await readFile(join(recording, name))), name).equals(
        true
      )
    }
  })
  /**
   * What a writer continuing the recording leaves when this process dies
   * under it: its init segment, one closed segment, and its own playlist
   * naming it. `whole` false cuts the init segment's last byte off, and
   * `placed` false leaves the segment on the writer's own clock, at zero.
   */
  async function crashedWriter(
    videoId: string,
    { whole = true, placed = true } = {}
  ): Promise<{ dir: string; init: Buffer }> {
    const dir = await recordSomething(videoId)
    const other = await recordSomething(`${videoId}_writer`)
    const init = await readFile(join(other, 'init.mp4'))
    await writeFile(
      join(dir, WRITER_INIT_NAME),
      whole ? init : init.subarray(0, init.length - 1)
    )
    const recorded = listedSegments(
      await readFile(join(dir, LIVE_PLAYLIST_NAME), 'utf8')
    ).reduce((sum, segment) => sum + segment.durationSec, 0)
    await writeFile(
      join(dir, 'seg000003.m4s'),
      placeSegmentOnTimeline(
        init,
        await readFile(join(other, 'seg000000.m4s')),
        placed ? recorded : 0
      )!
    )
    await writeFile(
      join(dir, WRITER_PLAYLIST_NAME),
      [
        '#EXTM3U',
        `#EXT-X-MAP:URI="${WRITER_INIT_NAME}"`,
        '#EXTINF:2.000000,',
        'seg000003.m4s',
        ''
      ].join('\n')
    )
    return { dir, init }
  }

  it("lists a crashed writer's segment under init.mp4 before it closes the playlist", async function () {
    if (options == null) this.skip()
    await makeStream({ id: 'liv_crash', videoId: 'vid_crash', published: true })
    const { dir, init } = await crashedWriter('vid_crash')

    await finishStream(options, 'liv_crash', 'the stream window closed')
    const closed = await readFile(join(dir, LIVE_PLAYLIST_NAME), 'utf8')
    expect(closed.trimEnd().split('\n').slice(-5)).deep.equals([
      'seg000002.m4s',
      '#EXT-X-DISCONTINUITY',
      '#EXTINF:2.000000,',
      'seg000003.m4s',
      '#EXT-X-ENDLIST'
    ])
    expect(closed.match(/#EXT-X-MAP/g)).length(1)
    expect(await readFile(join(dir, 'init.mp4'))).deep.equals(init)
  })

  it("places and lists a crashed writer's segment that nothing had placed", async function () {
    if (options == null) this.skip()
    await makeStream({ id: 'liv_zero', videoId: 'vid_zero', published: true })
    const { dir, init } = await crashedWriter('vid_zero', { placed: false })
    const startOf = async (name: string): Promise<number> =>
      timelineStartSec(init, await readFile(join(dir, name))) ?? Number.NaN
    const said: string[] = []

    await finishStream(
      { ...options, log: message => said.push(message) },
      'liv_zero',
      'the stream window closed'
    )
    const closed = await readFile(join(dir, LIVE_PLAYLIST_NAME), 'utf8')
    expect(closed.trimEnd().split('\n').slice(-2)).deep.equals([
      'seg000003.m4s',
      '#EXT-X-ENDLIST'
    ])
    const last = listedSegments(closed).at(-2)!
    expect(await startOf('seg000003.m4s')).closeTo(
      (await startOf(last.name)) + last.durationSec,
      0.001
    )
    expect(said.join('\n')).not.contains('stay unlisted')
  })

  it('says what a crashed writer leaves unlisted when its init segment is not whole, and keeps it when the local copy goes', async function () {
    if (options == null) this.skip()
    await makeStream({ id: 'liv_held', videoId: 'vid_held', published: true })
    const { dir } = await crashedWriter('vid_held', { whole: false })
    const said: string[] = []

    await finishStream(
      { ...options, log: message => said.push(message) },
      'liv_held',
      'the stream window closed'
    )
    const closed = await readFile(join(dir, LIVE_PLAYLIST_NAME), 'utf8')
    expect(closed.trimEnd().split('\n').slice(-2)).deep.equals([
      'seg000002.m4s',
      '#EXT-X-ENDLIST'
    ])
    expect(said).contains(
      "live: vid_held: the last writer's init segment never went over init.mp4; seg000003.m4s stay unlisted"
    )

    // Hours after the Space has the rest, the local copy is swept.
    await settleLiveWork()
    const written = await readFile(join(dir, 'seg000003.m4s'))
    await db!
      .updateTable('videos')
      .set({ local_delete_after: new Date(Date.now() - 60_000) })
      .where('id', '=', 'vid_held')
      .where('spaces_verified_at', 'is not', null)
      .execute()
    await sweepLocalCopies({ ...options, log: message => said.push(message) })
    const names = await readdir(dir)
    expect(names).include.members([
      'seg000003.m4s',
      WRITER_INIT_NAME,
      WRITER_PLAYLIST_NAME
    ])
    expect(names).not.include.members(['seg000000.m4s'])
    expect(names).not.include.members(['recording'])
    expect(await readFile(join(dir, 'seg000003.m4s'))).deep.equals(written)
    expect(said).contains(
      `live: vid_held: seg000003.m4s kept in ${dir}: the recording does not list them`
    )
  })

  it('says so on the row when a late sound track was stamped from nought', async function () {
    if (options == null) this.skip()
    await makeStream({ id: 'liv_reset', videoId: 'vid_reset', published: true })
    await recordSomething('vid_reset', 'reset')
    const said: string[] = []

    await finishStream(
      { ...options, log: message => said.push(message) },
      'liv_reset',
      'the stream window closed'
    )
    const ready = await db
      ?.selectFrom('videos')
      .select(['status', 'status_message as message'])
      .where('id', '=', 'vid_reset')
      .executeTakeFirst()
    // The picture is whole, so it is still watchable.
    expect(ready?.status).equals('ready')
    expect(ready?.message).matches(/^sound is stamped \d\.\d s ahead of/)
    expect(
      said.some(line => line.includes('vid_reset: sound is stamped'))
    ).equals(true)

    // Copying it to the Space does not wipe what was found.
    await settleLiveWork()
    const stored = await db
      ?.selectFrom('videos')
      .select(['storage', 'status_message as message'])
      .where('id', '=', 'vid_reset')
      .executeTakeFirst()
    expect(stored?.storage).equals('spaces')
    expect(stored?.message).matches(/^sound is stamped/)
  })

  it('keeps a recording an upload replaced between publishes, and packs nothing up', async function () {
    if (options == null || db == null) this.skip()
    await makeStream({
      id: 'liv_replaced',
      videoId: 'vid_replaced',
      published: true
    })
    const dir = await recordSomething('vid_replaced')
    // The phone stopped, without End, and its own recording replaced the
    // live copy: what the upload's finish does to the stream and its video.
    const now = new Date()
    await db
      .insertInto('videos')
      .values({
        id: 'vid_upload',
        game_id: 'gam_liv_replaced',
        kind: 'program',
        title: 'Demo Away at Demo Home',
        storage: 'spaces',
        status: 'ready',
        hidden: false,
        created_at: now,
        updated_at: now
      })
      .execute()
    await db
      .updateTable('videos')
      .set({ hidden: true, replaced_by: 'vid_upload' })
      .where('id', '=', 'vid_replaced')
      .execute()
    await db
      .updateTable('live_streams')
      .set({ state: 'ended', closes_at: now, local_recording: 'uploaded' })
      .where('id', '=', 'liv_replaced')
      .execute()
    const uploadsBefore = held.size

    await sync(options)
    await settleLiveWork()

    const stream = await db
      .selectFrom('live_streams')
      .select(['state', 'ended_at as endedAt', 'last_error as lastError'])
      .where('id', '=', 'liv_replaced')
      .executeTakeFirstOrThrow()
    expect(stream.state).equals('ended')
    expect(stream.endedAt).not.equals(null)
    expect(stream.lastError, 'nobody took its permission away').equals(
      REPLACED_BY_UPLOAD
    )
    const video = await db
      .selectFrom('videos')
      .select(['status', 'storage', 'hidden'])
      .where('id', '=', 'vid_replaced')
      .executeTakeFirstOrThrow()
    // Whole and watchable here, should the replacement be undone, and never
    // remuxed or sent to the Space.
    expect(video).deep.equals({
      status: 'ready',
      storage: 'local',
      hidden: true
    })
    const closed = await readFile(join(dir, LIVE_PLAYLIST_NAME), 'utf8')
    expect(closed.trimEnd().endsWith('#EXT-X-ENDLIST')).equals(true)
    await stat(join(dir, 'recording')).then(
      () => expect.fail('nothing is packed up'),
      () => undefined
    )
    expect(held.size).equals(uploadsBefore)
  })

  it('packs up a replaced copy and sends it to the Space once its upload is deleted', async function () {
    if (options == null || db == null) this.skip()
    // The copy the case above kept: finished while replaced, so still in its
    // segments. Deleting the upload that replaced it does what the delete
    // route does — the foreign key clears the pointer, and the hiding and the
    // purge date are undone — and it is an ordinary finished live copy again.
    await db
      .updateTable('videos')
      .set({ hidden: false, purge_after: null })
      .where('replaced_by', '=', 'vid_upload')
      .execute()
    await db.deleteFrom('videos').where('id', '=', 'vid_upload').execute()
    // Past the wait before a retry.
    await db
      .updateTable('videos')
      .set({ updated_at: new Date(Date.now() - 3_600_000) })
      .where('id', '=', 'vid_replaced')
      .execute()

    await sweepLocalCopies(options)
    await settleLiveWork()

    const dir = liveVideoDir(mediaRoot, 'vid_replaced')
    expect((await stat(join(dir, 'recording', 'video.m3u8'))).size).greaterThan(
      0
    )
    const row = await db
      .selectFrom('videos')
      .select(['storage', 'replaced_by as replacedBy'])
      .where('id', '=', 'vid_replaced')
      .executeTakeFirstOrThrow()
    expect(row).deep.equals({ storage: 'spaces', replacedBy: null })
    const replaced = [...held.keys()].filter(key =>
      key.includes('vid_replaced')
    )
    expect(replaced.some(key => key.endsWith('/video.m3u8'))).equals(true)
    expect(replaced.some(key => key.endsWith('/video.mp4'))).equals(false)
  })

  it('says nothing about late sound kept at its stream time', async function () {
    if (options == null) this.skip()
    await makeStream({ id: 'liv_kept', videoId: 'vid_kept', published: true })
    await recordSomething('vid_kept', 'kept')

    await finishStream(options, 'liv_kept', 'the stream window closed')
    await settleLiveWork()
    const row = await db
      ?.selectFrom('videos')
      .select(['storage', 'status_message as message'])
      .where('id', '=', 'vid_kept')
      .executeTakeFirst()
    expect(row?.storage).equals('spaces')
    expect(row?.message).equals(null)
  })
})
