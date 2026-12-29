import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { expect } from 'chai'
import express from 'express'
import { CompiledQuery, Kysely, PostgresDialect, sql } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import { TeamStationClient } from '../../common/api'
import { makeId } from '../../common/ids'
import {
  type GameClock,
  joinCoverage,
  type WallTimeline
} from '../../common/wallTimeline'
import {
  addGame,
  addPerson,
  addTeam,
  type Person,
  scratchDatabase
} from '../../test/scoreboardKit'
import type { Database, VideoWallAnchorsTable } from '../db/database'
import { withActor } from '../middleware/withAuth'
import { errorHandler } from '../middleware/withErrors'
import { openApiDocument } from '../openapi'
import { mediaRoutes } from '../routes/media'
import {
  anchorSummaryQuery,
  bracketAnchors,
  bracketAnchorsQuery,
  cursorAnchorsQuery,
  gameClockOf,
  placementOf,
  SETTLE_LIMIT_MS,
  storeWallPoints,
  wallTimelineOf
} from './wallTimeline'

/**
 * `GET /videos/:videoId/wall-timeline` (U20): every row of the confidence
 * table, from points written straight into `video_wall_anchors` (the
 * scanners' own are tested beside them), the start fallback, `afterMs`, and the access the
 * video's playback has.
 */
describe("a video's wall-clock timeline (U20)", function () {
  this.timeout(60_000)

  const T0 = Date.parse('2026-05-02T18:00:00.000Z')
  let db: Kysely<Database>
  let url = ''
  let homeId = ''
  let drop: (() => Promise<void>) | undefined
  let server: Server | undefined
  let base = ''
  let owner: Person
  let stranger: Person
  let gameId = ''

  before(async function () {
    ;({ db, drop, url } = await scratchDatabase('wall_timeline'))
    const home = await addTeam(db, 'Pioneers')
    homeId = home
    owner = await addPerson(db, 'owner', { owns: home })
    stranger = await addPerson(db, 'stranger')
    gameId = await addGame(db, {
      homeTeamId: home,
      awayTeamId: await addTeam(db, 'Visitors'),
      startAt: new Date(T0)
    })
    const app = express()
    app.use(withActor(db))
    app.use(
      '/api/v1',
      mediaRoutes(db, {
        ffmpegPath: '/usr/bin/ffmpeg',
        mediaRoot: '/var/app/media',
        mediaSecret: 'secret',
        publicUrl: 'http://127.0.0.1',
        space: {
          endpoint: '',
          region: '',
          bucket: '',
          accessKeyId: '',
          secretAccessKey: '',
          pathStyle: false
        }
      })
    )
    app.use(errorHandler)
    server = app.listen(0, '127.0.0.1')
    await new Promise<void>(resolve => server?.once('listening', resolve))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`
  })

  after(async function () {
    const listening = server
    if (listening != null)
      await new Promise(resolve => listening.close(resolve))
    await drop?.()
  })

  async function addVideo(
    fields: {
      startAt?: Date | null
      syncOffsetSec?: number
      clockOffsetMs?: number | null
      status?: 'live' | 'ready'
      hidden?: boolean
      game?: string
      title?: string
      durationSec?: number | null
      replacedBy?: string
    } = {}
  ): Promise<string> {
    const id = makeId('video')
    const now = new Date()
    await db
      .insertInto('videos')
      .values({
        id,
        game_id: fields.game ?? gameId,
        kind: fields.status === 'live' ? 'live' : 'program',
        title: fields.title ?? 'Programme',
        duration_sec: fields.durationSec ?? null,
        replaced_by: fields.replacedBy ?? null,
        storage: 'spaces',
        status: fields.status ?? 'ready',
        start_at: fields.startAt === undefined ? new Date(T0) : fields.startAt,
        sync_offset_sec: fields.syncOffsetSec ?? 0,
        start_at_clock_offset_ms: fields.clockOffsetMs ?? null,
        hidden: fields.hidden ?? false,
        created_at: now,
        updated_at: now
      })
      .execute()
    return id
  }

  async function addAnchors(
    videoId: string,
    points: Array<[number, number, VideoWallAnchorsTable['source'], boolean?]>
  ): Promise<void> {
    await db
      .insertInto('video_wall_anchors')
      .values(
        points.map(([mediaMs, wallMs, source, corrected]) => ({
          video_id: videoId,
          media_ms: mediaMs,
          wall: new Date(wallMs),
          source,
          ...(corrected == null ? {} : { corrected })
        }))
      )
      .execute()
  }

  async function timeline(
    videoId: string,
    query = '',
    who: Person | null = owner
  ): Promise<{ status: number; body: any }> {
    const response = await fetch(
      `${base}/videos/${videoId}/wall-timeline${query}`,
      {
        headers: who == null ? {} : { authorization: `Bearer ${who.token}` }
      }
    )
    return { status: response.status, body: await response.json() }
  }

  async function answer(videoId: string, query = ''): Promise<WallTimeline> {
    const got = await timeline(videoId, query)
    expect(got.status, JSON.stringify(got.body)).equals(200)
    return got.body as WallTimeline
  }

  it('is frame-exact from SEI stamped on the server clock throughout', async function () {
    const videoId = await addVideo()
    await addAnchors(videoId, [
      [500, T0 + 1_500, 'sei'],
      [0, T0 + 1_000, 'sei'],
      [60_000, T0 + 81_000, 'sei']
    ])
    expect(await answer(videoId)).deep.equals({
      anchors: [
        [0, T0 + 1_000],
        [500, T0 + 1_500],
        [60_000, T0 + 81_000]
      ],
      source: 'sei',
      confidence: 'frame',
      live: false,
      startAt: new Date(T0).toISOString()
    })
  })

  it('is approximate from SEI when any of it was stamped without an offset', async function () {
    const videoId = await addVideo()
    await addAnchors(videoId, [
      [0, T0, 'sei'],
      [500, T0 + 500, 'sei', false]
    ])
    const got = await answer(videoId)
    expect([got.source, got.confidence]).deep.equals(['sei', 'approximate'])
    expect(got.anchors).deep.equals([
      [0, T0],
      [500, T0 + 500]
    ])
  })

  it('is approximate from arrival, and live while streaming', async function () {
    const videoId = await addVideo({ status: 'live' })
    await addAnchors(videoId, [
      [0, T0 + 2_000, 'arrival'],
      [4_000, T0 + 6_100, 'arrival']
    ])
    const got = await answer(videoId)
    expect([got.source, got.confidence, got.live]).deep.equals([
      'arrival',
      'approximate',
      true
    ])
    // A stream that carried SEI and then a segment that did not.
    const mixed = await addVideo()
    await addAnchors(mixed, [
      [0, T0, 'sei'],
      [4_000, T0 + 4_200, 'arrival']
    ])
    const both = await answer(mixed)
    expect([both.source, both.confidence]).deep.equals([
      'arrival',
      'approximate'
    ])
  })

  it('answers only the points after afterMs, described as the whole video', async function () {
    const videoId = await addVideo({ status: 'live' })
    await addAnchors(videoId, [
      [0, T0, 'sei'],
      [4_000, T0 + 4_000, 'sei'],
      [8_000, T0 + 8_000, 'sei', false]
    ])
    const got = await answer(videoId, '?afterMs=4000')
    expect(got.anchors).deep.equals([[8_000, T0 + 8_000]])
    expect([got.source, got.confidence]).deep.equals(['sei', 'approximate'])
    expect((await answer(videoId, '?afterMs=8000')).anchors).deep.equals([])
    expect((await answer(videoId, '?afterMs=0')).anchors).has.length(2)
  })

  it('falls back to the start, by the clock when its offset was measured', async function () {
    const videoId = await addVideo({ clockOffsetMs: 1234, syncOffsetSec: 2 })
    expect(await answer(videoId)).deep.equals({
      anchors: [[0, T0 - 2_000]],
      source: 'start',
      confidence: 'clock',
      live: false,
      startAt: new Date(T0).toISOString()
    })
    // A live player already holds the start's point.
    expect((await answer(videoId, '?afterMs=0')).anchors).deep.equals([])
  })

  it('falls back to the start, approximately, without an offset or a start', async function () {
    const plain = await answer(await addVideo())
    expect([plain.anchors, plain.source, plain.confidence]).deep.equals([
      [[0, T0]],
      'start',
      'approximate'
    ])
    const startless = await answer(
      await addVideo({ startAt: null, clockOffsetMs: 1234 })
    )
    expect(startless).deep.equals({
      anchors: [],
      source: 'start',
      confidence: 'approximate',
      live: false,
      startAt: null
    })
  })

  it('answers as the playback does: a token, a video to be seen and a caller who may', async function () {
    const videoId = await addVideo()
    expect((await timeline(videoId, '', null)).status).equals(401)
    expect((await timeline('vid_nothere')).status).equals(404)
    expect((await timeline(await addVideo({ hidden: true }))).status).equals(
      404
    )
    const unseen = await timeline(videoId, '', stranger)
    expect(unseen.status).equals(403)
    expect(unseen.body.code).equals('membersOnly')
    for (const query of [
      '?afterMs=-1',
      '?afterMs=soon',
      '?afterMs=1.5',
      // Past what a point's media time can hold.
      '?afterMs=2147483648',
      '?afterMs=3000000000'
    ]) {
      expect((await timeline(videoId, query)).status, query).equals(400)
    }
    expect((await timeline(videoId, '?afterMs=2147483647')).status).equals(200)
  })

  it('is described in the API document, with the upload field it reads', function () {
    const paths = openApiDocument('test').paths as Record<string, any>
    const route = paths['/videos/{videoId}/wall-timeline'].get
    expect(route.parameters.map((p: { name: string }) => p.name)).deep.equals([
      'videoId',
      'afterMs'
    ])
    expect(Object.keys(route.responses)).includes.members([
      '400',
      '401',
      '403',
      '404'
    ])
    const open = paths['/director/uploads'].post
    expect(
      open.requestBody.content['application/json'].schema.properties
    ).has.property('serverClockOffsetMs')
  })

  /**
   * The answer as it was read before the summary came from indexes: one
   * count and two `bool_and`s over every point of the video.
   */
  async function aggregated(
    videoId: string,
    afterMs?: number
  ): Promise<WallTimeline> {
    const row = await db
      .selectFrom('videos')
      .select([
        'id',
        'status',
        'start_at as startAt',
        'sync_offset_sec as syncOffsetSec',
        'start_at_clock_offset_ms as clockOffsetMs'
      ])
      .where('id', '=', videoId)
      .executeTakeFirstOrThrow()
    const summary = await db
      .selectFrom('video_wall_anchors')
      .select([
        sql<number>`count(*)::int`.as('count'),
        sql<boolean>`coalesce(bool_and(source = 'sei'), true)`.as('allSei'),
        sql<boolean>`coalesce(bool_and(corrected), true)`.as('allCorrected')
      ])
      .where('video_id', '=', videoId)
      .executeTakeFirstOrThrow()
    let query = db
      .selectFrom('video_wall_anchors')
      .select(['media_ms as mediaMs', 'wall'])
      .where('video_id', '=', videoId)
      .orderBy('media_ms')
    if (afterMs != null) query = query.where('media_ms', '>', afterMs)
    const stored = (await query.execute()).map((point): [number, number] => [
      point.mediaMs,
      new Date(point.wall).getTime()
    ])
    return wallTimelineOf(
      { ...row, syncOffsetSec: Number(row.syncOffsetSec) },
      {
        any: summary.count > 0,
        allSei: summary.allSei,
        allCorrected: summary.allCorrected
      },
      stored,
      afterMs
    )
  }

  it('answers exactly as the whole-video aggregate did, for every row of the table, with and without afterMs', async function () {
    const cases: Array<{
      name: string
      video: Parameters<typeof addVideo>[0]
      points: Array<[number, number, VideoWallAnchorsTable['source'], boolean?]>
    }> = [
      {
        name: 'SEI, all corrected',
        video: { status: 'live' },
        points: [
          [0, T0, 'sei'],
          [4_000, T0 + 4_000, 'sei'],
          [8_000, T0 + 8_000, 'sei']
        ]
      },
      {
        name: 'SEI, the oldest uncorrected',
        video: {},
        points: [
          [0, T0, 'sei', false],
          [4_000, T0 + 4_000, 'sei'],
          [8_000, T0 + 8_000, 'sei']
        ]
      },
      {
        name: 'SEI, the newest uncorrected',
        video: {},
        points: [
          [0, T0, 'sei'],
          [4_000, T0 + 4_000, 'sei'],
          [8_000, T0 + 8_000, 'sei', false]
        ]
      },
      {
        name: 'arrival',
        video: { status: 'live' },
        points: [
          [0, T0 + 900, 'arrival'],
          [4_000, T0 + 4_950, 'arrival'],
          [8_000, T0 + 9_000, 'arrival']
        ]
      },
      {
        name: 'SEI, then an arrival long before the poll',
        video: { status: 'live' },
        points: [
          [0, T0 + 700, 'arrival'],
          [4_000, T0 + 4_000, 'sei'],
          [8_000, T0 + 8_000, 'sei']
        ]
      },
      {
        name: 'arrival, uncorrected SEI and corrected SEI',
        video: {},
        points: [
          [0, T0, 'sei', false],
          [4_000, T0 + 4_100, 'arrival'],
          [8_000, T0 + 8_000, 'sei']
        ]
      },
      {
        name: 'no points, offset recorded',
        video: { clockOffsetMs: 1234, syncOffsetSec: 2 },
        points: []
      },
      { name: 'no points, no offset', video: {}, points: [] },
      {
        name: 'no points, no start',
        video: { startAt: null, clockOffsetMs: 1234 },
        points: []
      }
    ]
    for (const one of cases) {
      const videoId = await addVideo(one.video)
      if (one.points.length > 0) await addAnchors(videoId, one.points)
      for (const afterMs of [undefined, 0, 2_000, 4_000, 8_000, 60_000]) {
        const query = afterMs == null ? '' : `?afterMs=${afterMs}`
        expect(await answer(videoId, query), `${one.name}${query}`).deep.equals(
          await aggregated(videoId, afterMs)
        )
      }
    }
  })

  it('sums up a three-hour programme from a few index pages, not its twenty thousand points', async function () {
    const videoId = await addVideo({ status: 'live' })
    // Twenty thousand frame-exact points, one every 500 ms: three hours.
    await sql`
      insert into video_wall_anchors (video_id, media_ms, wall, source)
      select ${videoId}, n * 500,
        ${new Date(T0)}::timestamptz + n * interval '500 milliseconds', 'sei'
      from generate_series(0, 19999) as n`.execute(db)
    await sql`analyze video_wall_anchors`.execute(db)

    /** The plan of a query as run, and the pages its execution touched. */
    const executed = async (
      text: string,
      parameters: readonly unknown[]
    ): Promise<{ plan: string; pages: number }> => {
      const explained = await db.executeQuery<{ 'QUERY PLAN': unknown }>(
        CompiledQuery.raw(`explain (analyze, buffers, format json) ${text}`, [
          ...parameters
        ])
      )
      const [root] = explained.rows[0]['QUERY PLAN'] as Array<{
        Plan: Record<string, number>
      }>
      return {
        plan: JSON.stringify(root),
        pages: root.Plan['Shared Hit Blocks'] + root.Plan['Shared Read Blocks']
      }
    }
    const summary = anchorSummaryQuery(videoId).compile(db)
    const now = await executed(summary.sql, summary.parameters)
    // Every node of the plan reads at most one row: the summary never walks
    // the video's points, and the two questions about kind are each answered
    // by its partial index.
    const rowsRead = [
      ...now.plan.matchAll(/"Actual Rows":(\d+(?:\.\d+)?)/g)
    ].map(match => Number(match[1]))
    expect(rowsRead.length).greaterThan(0)
    expect(Math.max(...rowsRead), now.plan).lessThanOrEqual(1)
    expect(now.plan).includes('"Index Name":"video_wall_anchors_not_sei"')
    expect(now.plan).includes('"Index Name":"video_wall_anchors_uncorrected"')
    // A handful of pages, where the aggregate it replaced read every page of
    // the video's points.
    const before = await executed(
      `select count(*)::int, coalesce(bool_and(source = 'sei'), true),
         coalesce(bool_and(corrected), true)
       from video_wall_anchors where video_id = $1`,
      [videoId]
    )
    expect(now.pages, now.plan).lessThanOrEqual(8)
    expect(before.pages, before.plan).greaterThan(50)

    // And the poll still answers the newest points, described as the whole.
    const got = await answer(videoId, `?afterMs=${19_998 * 500}`)
    expect(got.anchors).deep.equals([[19_999 * 500, T0 + 19_999 * 500]])
    expect([got.source, got.confidence]).deep.equals(['sei', 'frame'])
  })

  it('takes a start written as text as readily as a date', function () {
    const got = wallTimelineOf(
      {
        id: 'vid_text',
        status: 'ready',
        startAt: '2026-05-02T18:00:00Z',
        syncOffsetSec: 0,
        clockOffsetMs: null
      },
      { any: false, allSei: true, allCorrected: true },
      []
    )
    expect(got.anchors).deep.equals([[0, T0]])
  })

  /** A game of its own, so no other test's videos are its angles. */
  async function newGame(startAt = new Date(T0)): Promise<string> {
    return await addGame(db, {
      homeTeamId: homeId,
      awayTeamId: await addTeam(db, 'Visitors'),
      startAt
    })
  }

  /** A point every `everyMs` of media over `[fromMs, toMs)`, at 1× from `wallMs`. */
  function seiPoints(
    fromMs: number,
    toMs: number,
    wallMs: number,
    everyMs = 500
  ): Array<{
    mediaMs: number
    wallMs: number
    source: 'sei'
    corrected: boolean
  }> {
    const out = []
    for (let ms = fromMs; ms < toMs; ms += everyMs)
      out.push({
        mediaMs: ms,
        wallMs: wallMs + (ms - fromMs),
        source: 'sei' as const,
        corrected: true
      })
    return out
  }

  async function gameClock(
    game: string,
    query = '',
    who: Person | null = owner
  ): Promise<{ status: number; body: any }> {
    const response = await fetch(`${base}/games/${game}/game-clock${query}`, {
      headers: who == null ? {} : { authorization: `Bearer ${who.token}` }
    })
    return { status: response.status, body: await response.json() }
  }

  describe('the game clock (M2)', function () {
    it('puts zero at the game start, opens at the earliest picture, and draws each angle as the spans it covers', async function () {
      const game = await newGame()
      // Starts a minute before the game and runs two minutes.
      const early = await addVideo({
        game,
        title: 'First base',
        startAt: new Date(T0 - 60_000),
        durationSec: 120
      })
      await storeWallPoints(db, early, seiPoints(0, 120_000, T0 - 60_000))
      // Starts a minute after it, live; 30 s, a 20 s reconnect closed in the
      // media, then 30 s more.
      const late = await addVideo({
        game,
        title: 'Third base',
        status: 'live',
        startAt: new Date(T0 + 60_000)
      })
      await storeWallPoints(db, late, [
        ...seiPoints(0, 30_000, T0 + 60_000),
        ...seiPoints(30_000, 60_000, T0 + 110_000)
      ])
      // Placed by its start alone, measured onto the server's clock.
      const started = await addVideo({
        game,
        title: 'Backstop',
        startAt: new Date(T0 + 300_000),
        durationSec: 30,
        clockOffsetMs: 12
      })

      const got = await gameClock(game)
      expect(got.status, JSON.stringify(got.body)).equals(200)
      const clock = got.body as GameClock
      expect(clock.zeroMs).equals(T0)
      expect(clock.firstPictureMs).equals(T0 - 60_000)
      expect(clock.live).equals(true)
      expect(clock.angles).deep.equals([
        {
          videoId: early,
          label: 'First base',
          spans: [[T0 - 60_000, T0 + 60_000]],
          source: 'sei',
          confidence: 'frame',
          live: false,
          throughMs: 119_500,
          unplaceable: false
        },
        {
          videoId: late,
          label: 'Third base',
          spans: [
            [T0 + 60_000, T0 + 90_000],
            [T0 + 110_000, T0 + 139_500]
          ],
          source: 'sei',
          confidence: 'frame',
          live: true,
          throughMs: 59_500,
          unplaceable: false
        },
        {
          videoId: started,
          label: 'Backstop',
          spans: [[T0 + 300_000, T0 + 330_000]],
          source: 'start',
          confidence: 'clock',
          live: false,
          throughMs: null,
          unplaceable: false
        }
      ])

      // Moving the game's start moves zero, and nothing else.
      await db
        .updateTable('games')
        .set({ start_at: new Date(T0 + 5_000) })
        .where('id', '=', game)
        .execute()
      const moved = (await gameClock(game)).body as GameClock
      expect(moved.zeroMs).equals(T0 + 5_000)
      expect(moved.angles).deep.equals(clock.angles)
    })

    it('says a stream that has ended is settling until its points are the recording’s own, for an hour at most', async function () {
      const game = await newGame()
      const id = await addVideo({ game, durationSec: 60 })
      const ended = new Date()
      const later = new Date(ended.getTime() + 1000)
      const settlingWith = async (
        fields: Partial<{
          kind: 'live' | 'program'
          status: 'live' | 'ready'
          storage: 'local' | 'spaces'
          published_at: Date | null
          updated_at: Date
          spaces_verified_at: Date | null
        }>
      ): Promise<boolean | undefined> => {
        await db
          .updateTable('videos')
          .set({
            kind: 'live',
            status: 'ready',
            storage: 'spaces',
            published_at: ended,
            updated_at: ended,
            spaces_verified_at: null,
            ...fields
          })
          .where('id', '=', id)
          .execute()
        const clock = (await gameClock(game)).body as GameClock
        return clock.angles[0].settling
      }
      expect(await settlingWith({})).equals(true)
      expect(await settlingWith({ updated_at: later })).equals(true)
      expect(await settlingWith({ spaces_verified_at: later })).equals(
        undefined
      )
      // Packed up here: done once its row is written again.
      expect(await settlingWith({ storage: 'local' })).equals(true)
      expect(
        await settlingWith({ storage: 'local', updated_at: later })
      ).equals(undefined)
      // One whose finish failed for good is not waited for all day.
      const old = new Date(ended.getTime() - SETTLE_LIMIT_MS - 60_000)
      expect(await settlingWith({ published_at: old, updated_at: old })).equals(
        undefined
      )
      expect(await settlingWith({ published_at: null })).equals(undefined)
      expect(await settlingWith({ status: 'live' })).equals(undefined)
      expect(await settlingWith({ kind: 'program' })).equals(undefined)
    })

    it('leaves out hidden and replaced videos', async function () {
      const game = await newGame()
      const kept = await addVideo({ game, durationSec: 60 })
      const replacement = await addVideo({
        game,
        hidden: true,
        durationSec: 60
      })
      await addVideo({ game, replacedBy: replacement, durationSec: 60 })
      await addVideo({
        game,
        hidden: true,
        replacedBy: replacement,
        durationSec: 60
      })
      const clock = (await gameClock(game)).body as GameClock
      expect(clock.angles.map(angle => angle.videoId)).deep.equals([kept])
    })

    it('lists a video with no start and no points as unplaceable, and opens at the others', async function () {
      const game = await newGame()
      const startless = await addVideo({ game, startAt: null, title: 'Phone' })
      await addVideo({
        game,
        startAt: new Date(T0 + 10_000),
        durationSec: 60
      })
      const clock = (await gameClock(game)).body as GameClock
      const angle = clock.angles.find(one => one.videoId === startless)
      expect(angle).deep.include({
        spans: [],
        unplaceable: true,
        source: 'start',
        confidence: 'approximate',
        throughMs: null
      })
      expect(clock.firstPictureMs).equals(T0 + 10_000)
      // With nothing placed there is no first picture.
      const empty = await newGame()
      await addVideo({ game: empty, startAt: null })
      expect(
        ((await gameClock(empty)).body as GameClock).firstPictureMs
      ).equals(null)
    })

    it("is the game's to read: 401 signed out, 404 to a non-member and for no game, 400 for a bad cursor", async function () {
      const game = await newGame()
      await addVideo({ game })
      expect((await gameClock(game, '', null)).status).equals(401)
      expect((await gameClock(game, '', stranger)).status).equals(404)
      expect((await gameClock('gam_nothere')).status).equals(404)
      for (const query of [
        '?after=vid_a',
        '?after=vid_a:-1',
        '?after=vid_a:1.5',
        '?after=vid_a:2147483648',
        '?after=:5',
        '?after=vid_a:1&after=vid_b:2',
        `?after=${Array.from({ length: 65 }, (_, i) => `vid_${i}:0`).join(',')}`
      ]) {
        expect((await gameClock(game, query)).status, query).equals(400)
      }
      expect((await gameClock(game, '?after=')).status).equals(200)
      expect(
        (await gameClock(game, '?after=vid_gone:2147483647')).status
      ).equals(200)
    })

    it('is described in the API document', function () {
      const paths = openApiDocument('test').paths as Record<string, any>
      const route = paths['/games/{gameId}/game-clock'].get
      expect(route.parameters.map((p: { name: string }) => p.name)).deep.equals(
        ['gameId', 'after']
      )
      expect(Object.keys(route.responses)).includes.members([
        '200',
        '400',
        '401',
        '404'
      ])
    })

    it('reads a three-hour game of three angles from their own cursors: one row per finished angle, the live one its new points, in four statements', async function () {
      this.timeout(180_000)
      const HOUR = 3_600_000
      const game = await newGame()
      // A: the whole game, finished. B: the first hour, finished. C: from an
      // hour in, live, two hours so far.
      const a = await addVideo({ game, title: 'A', durationSec: 3 * 3600 })
      // Listed after A: the game lists its videos by their starts.
      const b = await addVideo({
        game,
        title: 'B',
        durationSec: 3600,
        startAt: new Date(T0 + 1)
      })
      const c = await addVideo({
        game,
        title: 'C',
        status: 'live',
        startAt: new Date(T0 + HOUR)
      })
      await storeWallPoints(db, a, seiPoints(0, 3 * HOUR, T0))
      await storeWallPoints(db, b, seiPoints(0, HOUR, T0))
      await storeWallPoints(db, c, seiPoints(0, 2 * HOUR, T0 + HOUR))
      const { rows: counted } = await sql<{ video_id: string; n: number }>`
        select video_id, count(*)::int as n from video_wall_anchors
        where video_id in (${a}, ${b}, ${c}) group by video_id`.execute(db)
      expect(
        Object.fromEntries(counted.map(row => [row.video_id, row.n]))
      ).deep.equals({ [a]: 21_600, [b]: 7_200, [c]: 14_400 })
      await sql`analyze video_wall_anchors`.execute(db)

      const client = new TeamStationClient({
        baseUrl: base,
        token: owner.token
      })
      const first = await client.gameClock(game)
      const cursors = new Map(
        first.angles.map(angle => [angle.videoId, angle.throughMs!])
      )
      expect([...cursors.values()]).deep.equals([
        3 * HOUR - 500,
        HOUR - 500,
        2 * HOUR - 500
      ])
      // Eight points more on the live angle since the client's last read.
      await storeWallPoints(
        db,
        c,
        seiPoints(2 * HOUR, 2 * HOUR + 4_000, T0 + 3 * HOUR)
      )

      // The anchor statement, run as the poll runs it, examines a row per
      // finished angle and the live one's last read point and its new ones.
      const statement = cursorAnchorsQuery([
        [a, cursors.get(a)!],
        [b, cursors.get(b)!],
        [c, cursors.get(c)!]
      ]).compile(db)
      const explained = await db.executeQuery<{ 'QUERY PLAN': unknown }>(
        CompiledQuery.raw(`explain (analyze, format json) ${statement.sql}`, [
          ...statement.parameters
        ])
      )
      const [root] = explained.rows[0]['QUERY PLAN'] as Array<{ Plan: Node }>
      interface Node {
        'Relation Name'?: string
        'Actual Rows': number
        'Actual Loops': number
        'Rows Removed by Filter'?: number
        'Rows Removed by Index Recheck'?: number
        Plans?: Node[]
      }
      let examined = 0
      let scans = 0
      const walk = (node: Node): void => {
        if (node['Relation Name'] === 'video_wall_anchors') {
          scans += 1
          examined +=
            (node['Actual Rows'] +
              (node['Rows Removed by Filter'] ?? 0) +
              (node['Rows Removed by Index Recheck'] ?? 0)) *
            node['Actual Loops']
        }
        for (const child of node.Plans ?? []) walk(child)
      }
      walk(root.Plan)
      const plan = JSON.stringify(root)
      expect(scans, plan).greaterThan(0)
      expect(Math.round(examined), plan).lessThanOrEqual(1 + 1 + 9)

      // Four statements, as for one angle of one minute.
      const pool = new Pool({ connectionString: url, max: 1 })
      try {
        let statements = 0
        const logged = new Kysely<Database>({
          dialect: new PostgresDialect({ pool }),
          log: event => {
            if (event.level === 'query') statements += 1
          }
        })
        const poll = await gameClockOf(logged, game, cursors)
        expect(statements).equals(4)
        const small = await newGame()
        const minute = await addVideo({ game: small, durationSec: 60 })
        await storeWallPoints(db, minute, seiPoints(0, 60_000, T0))
        statements = 0
        await gameClockOf(logged, small)
        expect(statements).equals(4)

        // The live angle answered its last read point and the eight new ones.
        const live = poll.angles.find(angle => angle.videoId === c)!
        expect(live.throughMs).equals(2 * HOUR + 3_500)
        expect(live.spans).deep.equals([
          [T0 + 3 * HOUR - 500, T0 + 3 * HOUR + 3_500]
        ])

        // The spans the client joins equal a full read's.
        const whole = await client.gameClock(game)
        const joined = first.angles.map((held, i) =>
          joinCoverage(held.spans, poll.angles[i].spans)
        )
        expect(joined).deep.equals(whole.angles.map(angle => angle.spans))
        expect(poll.firstPictureMs).equals(whole.firstPictureMs)
        expect(poll.angles.map(angle => angle.throughMs)).deep.equals(
          whole.angles.map(angle => angle.throughMs)
        )

        // Naming no cursor for B reads B whole, and A and C from theirs.
        const withoutB = await client.gameClock(
          game,
          new Map([
            [a, cursors.get(a)!],
            [c, live.throughMs!]
          ])
        )
        const [readA, readB, readC] = withoutB.angles
        expect(readB.spans).deep.equals(whole.angles[1].spans)
        expect(readB.throughMs).equals(HOUR - 500)
        expect(readA.spans).deep.equals([[T0 + 3 * HOUR - 500, T0 + 3 * HOUR]])
        expect(readC.spans).deep.equals([
          [T0 + 3 * HOUR + 3_500, T0 + 3 * HOUR + 3_500]
        ])
        await logged.destroy()
      } finally {
        await pool.end().catch(() => undefined)
      }
    })
  })

  describe('placing wall times by the anchors around them (M3)', function () {
    /**
     * Ten minutes of pictures, a reconnect that closed 20 s, ten minutes,
     * one that closed 40 s, and ten more: 1,800 points, 60 s closed in all.
     */
    async function closedRecording(): Promise<{
      videoId: string
      video: {
        id: string
        startAt: Date
        syncOffsetSec: number
        durationSec: number
      }
    }> {
      const game = await newGame()
      const videoId = await addVideo({ game, durationSec: 1800 })
      await storeWallPoints(db, videoId, [
        ...seiPoints(0, 600_000, T0),
        ...seiPoints(600_000, 1_200_000, T0 + 620_000),
        ...seiPoints(1_200_000, 1_800_000, T0 + 1_260_000)
      ])
      await sql`analyze video_wall_anchors`.execute(db)
      return {
        videoId,
        video: {
          id: videoId,
          startAt: new Date(T0),
          syncOffsetSec: 0,
          durationSec: 1800
        }
      }
    }

    it('reads the two anchors around each wall time of a recording with closed gaps, and says a wall time in a hole or outside it is so', async function () {
      const { videoId, video } = await closedRecording()
      // On the pictures before the first gap, inside it, after it, inside
      // the second, after it.
      const walls = [300_250, 610_000, 700_000, 1_240_000, 1_300_000].map(
        ms => T0 + ms
      )
      const asks = walls.map(wallMs => ({
        videoId,
        wallMs,
        boundMs: wallMs - T0 + 2000
      }))
      const { rows } = await bracketAnchorsQuery(asks).execute(db)
      const around = rows
        .sort((a, b) => a.i - b.i)
        .map(row => [
          [row.lowMediaMs, new Date(row.lowWall!).getTime() - T0],
          [row.highMediaMs, new Date(row.highWall!).getTime() - T0]
        ])
      expect(around).deep.equals([
        [
          [300_000, 300_000],
          [300_500, 300_500]
        ],
        [
          [599_500, 599_500],
          [600_000, 620_000]
        ],
        [
          [680_000, 700_000],
          [680_500, 700_500]
        ],
        [
          [1_199_500, 1_219_500],
          [1_200_000, 1_260_000]
        ],
        [
          [1_240_000, 1_300_000],
          [1_240_500, 1_300_500]
        ]
      ])

      const placement = (
        await bracketAnchors(db, [
          {
            video,
            walls: [...walls, T0 - 5_000, T0 + 1_900_000]
          }
        ])
      ).get(videoId)!
      expect(placement.read).equals('bracket')
      expect(walls.map(wall => placement.place(wall))).deep.equals([
        { in: 'picture', mediaMs: 300_250 },
        { in: 'hole', stopMs: 600_000, resumeMs: 600_000 },
        { in: 'picture', mediaMs: 680_000 },
        { in: 'hole', stopMs: 1_200_000, resumeMs: 1_200_000 },
        { in: 'picture', mediaMs: 1_240_000 }
      ])
      // Before its first picture and after its end: outside the recording.
      expect(placement.place(T0 - 5_000)).deep.equals({ in: 'before' })
      expect(placement.place(T0 + 1_900_000)).deep.equals({
        in: 'after',
        endMs: 1_800_000
      })
    })

    it('reads only the holes of a stretch asked as a span, and bounds a stretch across a gap to the pictures around its wall time, as a whole read does', async function () {
      const { videoId, video } = await closedRecording()
      // A play 5 s before the first gap, its stretch running 40 s past it;
      // one 10 s after it, its stretch starting 15 s before it.
      const before = [T0 + 595_000, T0 + 590_000, T0 + 640_000] as const
      const after = [T0 + 630_000, T0 + 605_000, T0 + 635_000] as const
      const statements: CompiledQuery[] = []
      const pool = new Pool({ connectionString: url, max: 1 })
      const logged = new Kysely<Database>({
        dialect: new PostgresDialect({ pool }),
        log: event => {
          if (event.level === 'query') statements.push(event.query)
        }
      })
      try {
        const spanned = (
          await bracketAnchors(logged, [
            {
              video,
              walls: [...before, ...after],
              spans: [
                [before[1], before[2]],
                [after[1], after[2]]
              ]
            }
          ])
        ).get(videoId)!
        expect(spanned.read).equals('bracket')
        expect(statements.length).equals(3)
        expect(statements[2].sql).includes('lead(')
        // The two stretches overlap and are read as one, and only the pair
        // of points the gap parts comes back.
        expect((await db.executeQuery(statements[2])).rows.length).equals(1)
        const rows = await db
          .selectFrom('video_wall_anchors')
          .select(['media_ms', 'wall'])
          .where('video_id', '=', videoId)
          .orderBy('media_ms')
          .execute()
        const memory = placementOf(
          rows.map(row => [row.media_ms, new Date(row.wall).getTime()]),
          'sei',
          1_800_000
        )
        // The pictures stop at the gap: 600 s on the wall, and come back
        // 20 s later.
        expect(spanned.run(...before)).deep.equals([T0 + 590_000, T0 + 600_000])
        expect(spanned.run(...after)).deep.equals([T0 + 620_000, T0 + 635_000])
        for (const [play, from, to] of [before, after]) {
          const run = spanned.run(play, from, to)
          expect(run).deep.equals(memory.run(play, from, to))
          // Each wall time asked, and the ends the run answers.
          for (const wall of [play, from, to, ...run])
            expect(spanned.place(wall)).deep.equals(memory.place(wall))
        }
        // Wall times outside every stretch are left to their own brackets.
        expect(
          spanned.run(T0 + 300_000, T0 + 290_000, T0 + 310_000)
        ).deep.equals([T0 + 290_000, T0 + 310_000])
      } finally {
        await logged.destroy()
      }
    })

    it('reads a video whole once its closed time passes the cap, and places it the same', async function () {
      const { videoId, video } = await closedRecording()
      // 60 s closed: three wall times bracket (3 × 62 s is under its 30
      // minutes of media), forty read it whole (40 × 62 s is over).
      const few = [300_250, 610_000, 700_000].map(ms => T0 + ms)
      const many = Array.from(
        { length: 40 },
        (_, i) => T0 + 100_000 + i * 42_000
      )
      let statements: string[] = []
      const pool = new Pool({ connectionString: url, max: 1 })
      const logged = new Kysely<Database>({
        dialect: new PostgresDialect({ pool }),
        log: event => {
          if (event.level === 'query') statements.push(event.query.sql)
        }
      })
      try {
        const bracketed = (
          await bracketAnchors(logged, [{ video, walls: [...few, ...many] }])
        ).get(videoId)!
        expect(bracketed.read).equals('whole')
        expect(statements.length).equals(2)
        expect(statements[1]).includes('as whole(video_id)')
        statements = []
        const small = (
          await bracketAnchors(logged, [{ video, walls: few }])
        ).get(videoId)!
        expect(small.read).equals('bracket')
        expect(statements.length).equals(2)
        expect(statements[1]).includes('with ordinality')
        // Placed the same either way, and as a read of every point places it.
        const rows = await db
          .selectFrom('video_wall_anchors')
          .select(['media_ms', 'wall'])
          .where('video_id', '=', videoId)
          .orderBy('media_ms')
          .execute()
        const memory = placementOf(
          rows.map(row => [row.media_ms, new Date(row.wall).getTime()]),
          'sei',
          1_800_000
        )
        for (const wall of few) {
          expect(bracketed.place(wall)).deep.equals(small.place(wall))
          expect(bracketed.place(wall)).deep.equals(memory.place(wall))
        }
        for (const wall of many)
          expect(bracketed.place(wall)).deep.equals(memory.place(wall))

        // A video with no anchors is placed from its start, and reads one
        // statement; no videos read none.
        const bare = await addVideo({ game: await newGame() })
        statements = []
        const byStart = (
          await bracketAnchors(logged, [
            {
              video: {
                id: bare,
                startAt: new Date(T0),
                syncOffsetSec: 0,
                durationSec: null
              },
              walls: [T0 + 1000]
            }
          ])
        ).get(bare)!
        expect(byStart.read).equals('start')
        expect(byStart.place(T0 + 1000)).deep.equals({
          in: 'picture',
          mediaMs: 1000
        })
        expect(statements.length).equals(1)
        statements = []
        expect((await bracketAnchors(logged, [])).size).equals(0)
        expect(statements.length).equals(0)
      } finally {
        await logged.destroy()
      }
    })
  })
})
