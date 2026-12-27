import { mkdtempSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import express from 'express'
import { CompiledQuery, Kysely, PostgresDialect, sql } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import { makeId } from '../../common/ids'
import { userIdOfGumbo } from '../../common/userId'
import { HOLE_MS, KEEP_EVERY_MS } from '../../common/wallTimeline'
import { migrations } from '../../migrate/migrations'
import { migrateUp } from '../../migrate/runner'
import { testDatabaseUrl } from '../../migrate/testDatabase'
import {
  type CrossDivisionWorld,
  crossDivisionWorld
} from '../../test/crossDivisionWorld'
import { mintUserId } from '../../test/historicalUserIds'
import { insertFixtureUsers } from '../../test/insertFixtureUsers'
import { hashToken } from '../auth/tokens'
import type { Database } from '../db/database'
import { makePool } from '../db/database'
import { attachInt8Parser } from '../db/int8'
import { leadFor } from '../highlights'
import { jsonBody } from '../jsonBody'
import type { MediaContext } from '../media/mediaContext'
import { storeWallPoints } from '../media/wallTimeline'
import { withActor } from '../middleware/withAuth'
import { errorHandler } from '../middleware/withErrors'
import { highlightSettings } from '../settings'
import { playerRoutes } from './players'
import { teamRoutes } from './teams'

/**
 * A player's highlights and a video's, through the real routers.
 *
 * Both are read from the credits the stored plays carry. A player is found
 * by the user id on the credit, under any row that is them, and a game whose
 * plays nobody has credited yet still shows its plays rather than an empty
 * list. A player's list narrows to a division, a team or a year as their stats
 * do.
 */
const adminUrl = testDatabaseUrl
const scratchName = `teamstation_highlights_${Date.now()}`
const scratchUrl = adminUrl.replace(/\/[^/]*$/, `/${scratchName}`)

const ADMIN = 'tok_highlights_admin_0000000000000000'

const admin = mintUserId(() => false)
const ada = mintUserId(id => id === admin.userId)
const bea = mintUserId(id => id === admin.userId || id === ada.userId)
const cal = mintUserId(
  id => id === admin.userId || id === ada.userId || id === bea.userId
)
const bee = mintUserId(
  id =>
    id === admin.userId ||
    id === ada.userId ||
    id === bea.userId ||
    id === cal.userId
)
const dee = mintUserId(
  id =>
    id === admin.userId ||
    id === ada.userId ||
    id === bea.userId ||
    id === cal.userId ||
    id === bee.userId
)
const eve = mintUserId(
  id =>
    id === admin.userId ||
    id === ada.userId ||
    id === bea.userId ||
    id === cal.userId ||
    id === bee.userId ||
    id === dee.userId
)
const fay = mintUserId(
  id =>
    id === admin.userId ||
    id === ada.userId ||
    id === bea.userId ||
    id === cal.userId ||
    id === bee.userId ||
    id === dee.userId ||
    id === eve.userId
)

/** When both recordings start. Every play is some minutes after it. */
const RECORDING = new Date('2026-05-02T18:00:00.000Z')
const minutesIn = (minutes: number, start = RECORDING): string =>
  new Date(start.getTime() + minutes * 60_000).toISOString()

/** The game whose highlights are worded from their credits' structure. */
const NAMED = new Date('2026-07-04T18:00:00.000Z')

/** Dee Gordon's three games, for the division, team and year filters. */
const DEE_AWAY = new Date('2026-05-09T18:00:00.000Z')
const DEE_DIVISION = new Date('2026-06-06T18:00:00.000Z')
const DEE_LAST_YEAR = new Date('2025-05-03T18:00:00.000Z')

describe('the highlight routes', function () {
  this.timeout(60000)

  let adminPool: Pool | undefined
  let db: Kysely<Database> | undefined
  let server: ReturnType<express.Express['listen']> | undefined
  let base = ''
  const home = makeId('team')
  const away = makeId('team')
  const creditedGame = makeId('game')
  const creditedVideo = makeId('video')
  const oldGame = makeId('game')
  const oldVideo = makeId('video')
  const other = makeId('team')
  const division = makeId('division')
  const replacedLive = makeId('video')
  const shownLive = makeId('video')
  const namedGame = { gameId: makeId('game'), videoId: makeId('video') }
  /** Every statement the routes send, for counting the names queries. */
  const queries: string[] = []
  /** The same, with their parameters, for running one again under explain. */
  const compiled: CompiledQuery[] = []
  const namesQueries = (): number =>
    queries.filter(sql => sql.includes('from "gumbo_ids" inner join "users"'))
      .length
  const deeGames = {
    away: { gameId: makeId('game'), videoId: makeId('video') },
    division: { gameId: makeId('game'), videoId: makeId('video') },
    lastYear: { gameId: makeId('game'), videoId: makeId('video') }
  }

  before(async function () {
    adminPool = new Pool({ connectionString: adminUrl })
    try {
      await adminPool.query('select 1')
    } catch {
      await adminPool.end()
      adminPool = undefined
      this.skip()
      return
    }
    await adminPool.query(`create database ${scratchName}`)
    const pool = new Pool({ connectionString: scratchUrl })
    try {
      await migrateUp(pool, migrations)
    } finally {
      await pool.end()
    }
    attachInt8Parser()
    db = new Kysely<Database>({
      dialect: new PostgresDialect({ pool: makePool(scratchUrl) }),
      log: event => {
        if (event.level === 'query') {
          queries.push(event.query.sql)
          compiled.push(event.query)
        }
      }
    })
    await seed(db)

    // No file and no Space, so warming stills after an answer finds nothing
    // to cut and makes no request.
    const mediaRoot = mkdtempSync(join(tmpdir(), 'tsHighlightRoutes-'))
    const media: MediaContext = {
      mediaRoot,
      ffmpegPath: 'ffmpeg',
      mediaSecret: 'secret',
      publicUrl: 'http://127.0.0.1',
      space: {
        endpoint: '',
        region: '',
        bucket: '',
        accessKeyId: '',
        secretAccessKey: '',
        pathStyle: true
      }
    }
    const app = express()
    app.use(jsonBody)
    app.use(withActor(db))
    app.use('/api/v1', playerRoutes(db, media))
    app.use('/api/v1', teamRoutes(db, media))
    app.use(errorHandler)
    server = app.listen(0, '127.0.0.1')
    await new Promise<void>(resolve => server?.once('listening', resolve))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`
  })

  after(async function () {
    const listening = server
    if (listening != null) {
      await new Promise(resolve => listening.close(resolve))
    }
    if (db != null) await db.destroy()
    if (adminPool != null) {
      await adminPool.query(
        `drop database if exists ${scratchName} with (force)`
      )
      await adminPool.end()
    }
  })

  async function get(path: string): Promise<{ status: number; body: any }> {
    const response = await fetch(`${base}${path}`, {
      headers: { authorization: `Bearer ${ADMIN}` }
    })
    return { status: response.status, body: await response.json() }
  }

  /** A statement this test writes whole, on the scratch database. */
  const adminDb = async (
    text: string,
    values?: unknown[]
  ): Promise<{ rows: Array<Record<string, string>> }> => {
    const pool = new Pool({ connectionString: scratchUrl })
    try {
      return await pool.query(text, values)
    } finally {
      await pool.end()
    }
  }

  const eventIdsOf = (body: {
    highlights: Array<{ eventId: string }>
  }): string[] => body.highlights.map(highlight => highlight.eventId)

  describe('placed by the wall anchors (M3)', function () {
    /** A point every 500 ms over media `[fromMs, toMs)`, `offsetMs` past `start`. */
    const sei = (
      fromMs: number,
      toMs: number,
      start: Date,
      offsetMs = 0
    ): Array<{
      mediaMs: number
      wallMs: number
      source: 'sei'
      corrected: boolean
    }> =>
      Array.from({ length: (toMs - fromMs) / 500 }, (_, i) => ({
        mediaMs: fromMs + i * 500,
        wallMs: start.getTime() + fromMs + i * 500 + offsetMs,
        source: 'sei' as const,
        corrected: true
      }))

    /** A game, its angles, and plays at wall times, by type, nobody credited. */
    const addGame = async (
      start: Date,
      angles: Array<{
        videoId: string
        durationSec: number | null
        live?: boolean
      }>,
      playWalls: Date[],
      prefix: string
    ): Promise<string> => {
      const gameId = makeId('game')
      await db!
        .insertInto('games')
        .values({
          id: gameId,
          home_team_id: home,
          away_team_id: away,
          start_at: start,
          status: 'final'
        })
        .execute()
      for (const [i, angle] of angles.entries()) {
        await db!
          .insertInto('videos')
          .values({
            id: angle.videoId,
            game_id: gameId,
            kind: angle.live === true ? 'live' : 'program',
            title: `Angle ${i + 1}`,
            storage: 'spaces',
            status: angle.live === true ? 'live' : 'ready',
            start_at: start,
            duration_sec: angle.durationSec
          })
          .execute()
      }
      const { lagSec } = await highlightSettings(db!, true)
      for (const [atBatIndex, wall] of playWalls.entries()) {
        // Tapped the node's lag after the play.
        const tap = new Date(wall.getTime() + lagSec * 1000).toISOString()
        await db!
          .insertInto('events')
          .values({
            id: `${prefix}_${atBatIndex}`,
            gameId,
            startTime: tap,
            battingTeamId: away,
            gumbo: {
              about: {
                atBatIndex,
                inning: 1,
                halfInning: 'top',
                isScoringPlay: false,
                startTime: tap
              },
              result: { eventType: 'single', awayScore: 0, homeScore: 0 }
            }
          })
          .execute()
      }
      return gameId
    }

    /** The statements of `run` that read the anchors. */
    const anchorStatements = async (
      run: () => Promise<unknown>
    ): Promise<CompiledQuery[]> => {
      const from = compiled.length
      await run()
      return compiled
        .slice(from)
        .filter(query => query.sql.includes('video_wall_anchors'))
    }

    it("offers a play in one angle's hole only on the other, from one anchor read that the stills and whyEmpty share", async function () {
      const start = new Date('2026-08-01T18:00:00.000Z')
      const at = (sec: number): Date => new Date(start.getTime() + sec * 1000)
      const holed = makeId('video')
      const whole = makeId('video')
      // The first angle's recording closed a 60 s reconnect ten minutes in.
      await addGame(
        start,
        [
          { videoId: holed, durationSec: 1200 },
          { videoId: whole, durationSec: 1260 }
        ],
        [at(300), at(630), at(900)],
        'evt_angles'
      )
      await storeWallPoints(db!, holed, [
        ...sei(0, 600_000, start),
        ...sei(600_000, 1_200_000, start, 60_000)
      ])
      await storeWallPoints(db!, whole, sei(0, 1_260_000, start))
      const settings = await highlightSettings(db!, true)

      let holedAnswer: any
      const read = await anchorStatements(async () => {
        holedAnswer = (await get(`/videos/${holed}/highlights`)).body
      })
      // One placement: each angle's ends, the anchors around each wall time,
      // and the holes of each play's stretch.
      expect(read.length, read.map(q => q.sql).join('\n')).equals(3)
      expect(read[1].sql).includes('with ordinality')
      expect(read[2].sql).includes('lead(')
      const wholeAnswer = (await get(`/videos/${whole}/highlights`)).body

      expect(eventIdsOf(holedAnswer)).deep.equals([
        'evt_angles_0',
        'evt_angles_2'
      ])
      expect(eventIdsOf(wholeAnswer)).deep.equals([
        'evt_angles_0',
        'evt_angles_1',
        'evt_angles_2'
      ])
      const offsets = (answer: any): number[] =>
        answer.highlights.map((h: any) => h.playOffsetSec)
      // The play after the outage at its anchored position on the first angle.
      expect(offsets(holedAnswer)).deep.equals([300, 840])
      expect(offsets(wholeAnswer)).deep.equals([300, 630, 900])
      // The same wall times on both angles: the play's own.
      const walls = (answer: any, id: string): number[] => {
        const h = answer.highlights.find((one: any) => one.eventId === id)
        return [h.startWallMs, h.playWallMs, h.endWallMs]
      }
      const playMs = at(900).getTime()
      expect(walls(holedAnswer, 'evt_angles_2')).deep.equals([
        playMs - leadFor('single', settings) * 1000,
        playMs,
        playMs + settings.tailSec * 1000
      ])
      expect(walls(wholeAnswer, 'evt_angles_2')).deep.equals(
        walls(holedAnswer, 'evt_angles_2')
      )
      // Each still is the frame at the play on its own angle.
      for (const answer of [holedAnswer, wholeAnswer])
        for (const h of answer.highlights)
          expect(h.stillUrl).includes(
            `/stills/${Math.round(h.playOffsetSec)}.jpg`
          )
      expect(holedAnswer.withheld).equals(null)

      // A game whose only play is in the hole: outside the recording, said so.
      const lone = makeId('video')
      await addGame(
        start,
        [{ videoId: lone, durationSec: 1200 }],
        [at(630)],
        'evt_lone'
      )
      await storeWallPoints(db!, lone, [
        ...sei(0, 600_000, start),
        ...sei(600_000, 1_200_000, start, 60_000)
      ])
      let loneAnswer: any
      const loneRead = await anchorStatements(async () => {
        loneAnswer = (await get(`/videos/${lone}/highlights`)).body
      })
      expect(loneAnswer.highlights).deep.equals([])
      expect(loneAnswer.withheld).equals('scoredAfterRecording')
      expect(loneRead.length).lessThanOrEqual(3)
    })

    it('examines at most one read of a recording with minutes of closed time, and a few points per wall time of one with none', async function () {
      this.timeout(180_000)
      const start = new Date('2026-08-08T18:00:00.000Z')
      const at = (sec: number): Date => new Date(start.getTime() + sec * 1000)
      const closed = makeId('video')
      const clean = makeId('video')
      // Forty plays from an hour in, forty seconds apart.
      const plays = Array.from({ length: 40 }, (_, i) => at(3600 + i * 40))
      await addGame(
        start,
        [
          { videoId: closed, durationSec: null, live: true },
          { videoId: clean, durationSec: 5400 }
        ],
        plays,
        'evt_size'
      )
      // An hour and a half on the wall, live, whose five reconnects each
      // closed a minute before the plays: 85 minutes of media.
      const minute = 60_000
      await storeWallPoints(db!, closed, [
        ...[0, 1, 2, 3, 4, 5].flatMap(k =>
          sei(
            k * 10 * minute,
            k === 5 ? 85 * minute : (k + 1) * 10 * minute,
            start,
            k * minute
          )
        )
      ])
      // Beside it an hour and a half with no gap: 10,800 points.
      await storeWallPoints(db!, clean, sei(0, 90 * minute, start))
      // And the other recordings a server holds: thirty more of half an hour
      // each, in a game of their own, so the table is not mostly these two
      // and a scan of all of it is no bargain.
      const others = Array.from({ length: 30 }, () => makeId('video'))
      await addGame(
        new Date('2026-08-09T18:00:00.000Z'),
        others.map(videoId => ({ videoId, durationSec: 1800 })),
        [],
        'evt_others'
      )
      await sql`
        insert into video_wall_anchors (video_id, media_ms, wall, source)
        select v, n * 500, ${start}::timestamptz + n * interval '500 milliseconds', 'sei'
        from unnest(${others}::text[]) as v, generate_series(0, 3599) as n`.execute(
        db!
      )
      await sql`analyze video_wall_anchors`.execute(db!)

      interface Node {
        'Relation Name'?: string
        'Actual Rows': number
        'Actual Loops': number
        'Rows Removed by Filter'?: number
        'Rows Removed by Index Recheck'?: number
        Plans?: Node[]
      }
      /** The anchor rows a statement examines, run again under explain. */
      const examined = async (query: CompiledQuery): Promise<number> => {
        const explained = await db!.executeQuery<{ 'QUERY PLAN': unknown }>(
          CompiledQuery.raw(`explain (analyze, format json) ${query.sql}`, [
            ...query.parameters
          ])
        )
        const [root] = explained.rows[0]['QUERY PLAN'] as Array<{
          Plan: Node
        }>
        let rows = 0
        const walk = (node: Node): void => {
          if (node['Relation Name'] === 'video_wall_anchors') {
            rows +=
              (node['Actual Rows'] +
                (node['Rows Removed by Filter'] ?? 0) +
                (node['Rows Removed by Index Recheck'] ?? 0)) *
              node['Actual Loops']
          }
          for (const child of node.Plans ?? []) walk(child)
        }
        walk(root.Plan)
        return Math.round(rows)
      }

      let closedAnswer: any
      const closedRead = await anchorStatements(async () => {
        closedAnswer = (await get(`/videos/${closed}/highlights`)).body
      })
      expect(closedAnswer.highlights.length).equals(40)
      // The closed minutes are not in the media: the first play is five
      // minutes earlier in it than on the wall.
      expect(closedAnswer.highlights[0].playOffsetSec).equals(3300)
      expect(closedRead.length).equals(2)
      expect(closedRead[1].sql).includes('as whole(video_id)')
      const closedRows = await Promise.all(closedRead.map(examined))
      expect(closedRows[1]).equals(85 * 120)
      expect(closedRows[0] + closedRows[1]).lessThanOrEqual(10_800)

      let cleanAnswer: any
      const cleanRead = await anchorStatements(async () => {
        cleanAnswer = (await get(`/videos/${clean}/highlights`)).body
      })
      expect(cleanAnswer.highlights.length).equals(40)
      expect(cleanAnswer.highlights[0].playOffsetSec).equals(3600)
      expect(cleanRead.length).equals(3)
      expect(cleanRead[1].sql).includes('with ordinality')
      expect(cleanRead[2].sql).includes('lead(')
      const [ends, brackets, stretches] = await Promise.all(
        cleanRead.map(examined)
      )
      // The first statement reads two points on the key, the first and the
      // last; the brackets a few points per wall time.
      expect(ends).lessThanOrEqual(2)
      expect(brackets).lessThanOrEqual(3 * 40 * (HOLE_MS / KEEP_EVERY_MS + 2))
      // Holes are not indexed: each play's stretch, lead-in to tail, is
      // examined, with `HOLE_MS` past each end, the point before it and the
      // one after; and on a recording with no hole nothing comes back.
      const settings = await highlightSettings(db!, true)
      const longestMs =
        (Math.max(
          settings.leadSec,
          ...Object.values(settings.leadSecByEventType)
        ) +
          settings.tailSec) *
        1000
      expect(stretches).lessThanOrEqual(
        40 * ((longestMs + 2 * HOLE_MS) / KEEP_EVERY_MS + 4)
      )
      expect((await db!.executeQuery(cleanRead[2])).rows).deep.equals([])
      // Still less than one read of the recording.
      expect(ends + brackets + stretches).lessThan(10_800)
      // And each play is where a whole read of the recording places it.
      expect(closedAnswer.highlights.map((h: any) => h.playWallMs)).deep.equals(
        cleanAnswer.highlights.map((h: any) => h.playWallMs)
      )
    })
  })

  it('answers for a player credited on more plays than a statement has parameters', async function () {
    const copies = 65_600
    const copy = async (
      table: string,
      fixed: string[],
      values: string,
      source: string
    ): Promise<void> => {
      const { rows } = await adminDb(
        `select column_name as name from information_schema.columns
         where table_schema = 'public' and table_name = '${table}'
           and is_generated = 'NEVER' and column_name <> all($1)`,
        [fixed]
      )
      const others = rows.map(row => `"${row.name}"`).join(', ')
      await adminDb(
        `insert into "${table}" (${fixed.map(name => `"${name}"`).join(', ')}, ${others})
         select ${values}, ${others} from "${table}" source, generate_series(1, ${copies}) g
         where ${source}`
      )
    }
    await adminDb('alter table events disable trigger user')
    await adminDb('alter table "eventCredits" disable trigger user')
    try {
      await copy(
        'events',
        ['id', 'gumbo'],
        `'evt_bulk' || g, jsonb_set(gumbo, '{about,atBatIndex}', to_jsonb(100000 + g))`,
        `source.id = 'evt_ada1'`
      )
      await copy(
        'eventCredits',
        ['id', 'eventId'],
        `'cre_bulk' || g, 'evt_bulk' || g`,
        `source."eventId" = 'evt_ada1' and source."creditGumboId" is not null limit ${copies}`
      )
      const answer = await get(
        `/players/${userIdOfGumbo(ada.userId)}/highlights?limit=1`
      )
      expect(answer.status).equals(200)
      expect(answer.body.highlights.length).equals(1)
    } finally {
      await adminDb(`delete from events where id like 'evt_bulk%'`)
      await adminDb('alter table "eventCredits" enable trigger user')
      await adminDb('alter table events enable trigger user')
    }
  })

  it("finds a player's plays by our own user id, newest first, a page at a time", async function () {
    const first = await get(
      `/players/${userIdOfGumbo(ada.userId)}/highlights?limit=2`
    )
    expect(first.status).equals(200)
    expect(eventIdsOf(first.body)).deep.equals(['evt_ada3', 'evt_ada2'])
    expect(first.body.nextBefore).equals(`${minutesIn(30)}|evt_ada2`)
    expect(first.body.withoutVideo).equals(0)
    expect(first.body.highlights[0].videoId).equals(creditedVideo)
    expect(first.body.highlights[0].outcome).is.a('string')
    // Stops the node's 5 s past the play, wherever it starts.
    for (const highlight of first.body.highlights)
      expect(highlight.endOffsetSec).equals(highlight.playOffsetSec + 5)

    const second = await get(
      `/players/${userIdOfGumbo(ada.userId)}/highlights?limit=2&before=${encodeURIComponent(
        first.body.nextBefore
      )}`
    )
    expect(eventIdsOf(second.body)).deep.equals(['evt_ada1'])
    expect(second.body.nextBefore).equals(null)
  })

  it("times a player's plays on the program file a game is watched on, never on a hidden recording it replaced", async function () {
    const answer = await get(`/players/${userIdOfGumbo(dee.userId)}/highlights`)
    expect(answer.status).equals(200)
    const byEvent = new Map(
      (
        answer.body.highlights as Array<{
          eventId: string
          videoId: string
          startOffsetSec: number
        }>
      ).map(highlight => [highlight.eventId, highlight])
    )
    // Replaced and hidden: the game page never shows it, so a highlight
    // named on it could never open there.
    expect(byEvent.get('evt_dee_away')?.videoId).equals(deeGames.away.videoId)
    // Shown beside the program file, still not the one chosen.
    expect(byEvent.get('evt_dee_division')?.videoId).equals(
      deeGames.division.videoId
    )
    // Timed on the program file, as the game page's own list times it.
    const own = await get(`/videos/${deeGames.away.videoId}/highlights`)
    const listed = (
      own.body.highlights as Array<{ eventId: string; startOffsetSec: number }>
    ).find(highlight => highlight.eventId === 'evt_dee_away')
    expect(byEvent.get('evt_dee_away')?.startOffsetSec).equals(
      listed?.startOffsetSec
    )
  })

  it('finds a player credited under a row merged into them', async function () {
    const answer = await get(`/players/${userIdOfGumbo(bea.userId)}/highlights`)
    expect(answer.status).equals(200)
    expect(eventIdsOf(answer.body)).deep.equals(['evt_bea'])
  })

  it('answers an empty page for somebody credited with nothing', async function () {
    const answer = await get(`/players/${userIdOfGumbo(cal.userId)}/highlights`)
    expect(answer.body).deep.equals({
      highlights: [],
      nextBefore: null,
      withoutVideo: 0
    })
  })

  it('answers 400 for a malformed user id', async function () {
    expect((await get('/players/not-a-user/highlights')).status).equals(400)
  })

  describe("narrowed as the player's stats are", function () {
    const dees = async (query = ''): Promise<string[]> => {
      const answer = await get(
        `/players/${userIdOfGumbo(dee.userId)}/highlights${query}`
      )
      expect(answer.status).equals(200)
      return eventIdsOf(answer.body)
    }

    it('answers every game with no filter', async function () {
      expect(await dees()).deep.equals([
        'evt_dee_division',
        'evt_dee_away',
        'evt_dee_last_year'
      ])
    })

    it('narrows to a division', async function () {
      expect(await dees(`?divisionId=${division}`)).deep.equals([
        'evt_dee_division'
      ])
    })

    it('narrows to the team they played for, not a team they played against', async function () {
      expect(await dees(`?teamId=${away}`)).deep.equals([
        'evt_dee_division',
        'evt_dee_away'
      ])
      expect(await dees(`?teamId=${other}`)).deep.equals(['evt_dee_last_year'])
      // Home was in every one of Dee's games, and Dee never played for it.
      expect(await dees(`?teamId=${home}`)).deep.equals([])
    })

    it('leaves a play whose credit names no team to the teams in its game', async function () {
      const eves = async (teamId: string): Promise<string[]> =>
        eventIdsOf(
          (
            await get(
              `/players/${userIdOfGumbo(eve.userId)}/highlights?teamId=${teamId}`
            )
          ).body
        )
      expect(await eves(away)).deep.equals(['evt_eve'])
      expect(await eves(other)).deep.equals([])
    })

    it('narrows to a calendar year', async function () {
      expect(await dees('?year=2025')).deep.equals(['evt_dee_last_year'])
      expect(await dees('?year=2026')).deep.equals([
        'evt_dee_division',
        'evt_dee_away'
      ])
    })

    it('ignores a year that is not one, and empty values, as the stats do', async function () {
      const career = await dees()
      expect(await dees('?year=26')).deep.equals(career)
      expect(await dees('?year=twenty')).deep.equals(career)
      expect(await dees('?divisionId=&teamId=&year=')).deep.equals(career)
    })

    it('narrows before the page is cut, and pages through what is left', async function () {
      const first = await get(
        `/players/${userIdOfGumbo(dee.userId)}/highlights?teamId=${away}&limit=1`
      )
      expect(eventIdsOf(first.body)).deep.equals(['evt_dee_division'])
      expect(first.body.nextBefore).equals(
        `${minutesIn(10, DEE_DIVISION)}|evt_dee_division`
      )

      const second = await get(
        `/players/${userIdOfGumbo(dee.userId)}/highlights?teamId=${away}&limit=1&before=${encodeURIComponent(
          first.body.nextBefore
        )}`
      )
      expect(eventIdsOf(second.body)).deep.equals(['evt_dee_away'])
      expect(second.body.nextBefore).equals(null)
    })

    it('answers an empty page when nothing is left', async function () {
      const answer = await get(
        `/players/${userIdOfGumbo(dee.userId)}/highlights?divisionId=${division}&year=2025`
      )
      expect(answer.body).deep.equals({
        highlights: [],
        nextBefore: null,
        withoutVideo: 0
      })
    })
  })

  describe('in a game between teams of two divisions', function () {
    // Gus plays for c1 of division C, in the C-vs-B game filed in B.
    const gus = mintUserId(id =>
      [admin, ada, bea, cal, bee, dee, eve, fay].some(
        made => made.userId === id
      )
    )
    let world: CrossDivisionWorld
    const guss = async (query: string): Promise<string[]> => {
      const answer = await get(
        `/players/${userIdOfGumbo(gus.userId)}/highlights${query}`
      )
      expect(answer.status).equals(200)
      return eventIdsOf(answer.body)
    }

    before(async function () {
      const the = db!
      world = await crossDivisionWorld(the, 'hl')
      const start = world.startAt.cbInB
      await insertFixtureUsers(the, {
        id: gus.userId,
        legacyId: gus.legacyId,
        display_name: 'Gus Cross'
      })
      await the
        .insertInto('videos')
        .values({
          id: makeId('video'),
          game_id: world.games.cbInB,
          kind: 'program',
          title: 'B One vs C One',
          storage: 'spaces',
          status: 'ready',
          start_at: start,
          duration_sec: 7200
        })
        .execute()
      // One play credited to him on c1, one on no team.
      const plays: Array<[string, number, string | null]> = [
        ['evt_xd_c1', 10, world.teams.c1],
        ['evt_xd_none', 20, null]
      ]
      for (const [id, minutes, teamId] of plays)
        await the
          .insertInto('events')
          .values({
            id,
            gameId: world.games.cbInB,
            startTime: minutesIn(minutes, start),
            battingTeamId: world.teams.c1,
            gumbo: {
              about: {
                atBatIndex: minutes,
                inning: 1,
                halfInning: 'top',
                isScoringPlay: false,
                startTime: minutesIn(minutes, start)
              },
              result: { eventType: 'single', awayScore: 0, homeScore: 0 },
              credits: [
                {
                  eventType: 'single',
                  label: 'Single: Gus C',
                  teamId,
                  creditUserId: gus.userId,
                  credit: { name: 'Gus C', role: 'batter', position: null },
                  head: 'Single'
                }
              ]
            }
          })
          .execute()
    })

    it('lists a play credited to his team under the division his team counts it in', async function () {
      expect(await guss(`?divisionId=${world.c}`)).deep.equals(['evt_xd_c1'])
      expect(await guss(`?divisionId=${world.b}`)).not.include('evt_xd_c1')
    })

    it('lists a play credited to no team under the division its game is filed in', async function () {
      expect(await guss(`?divisionId=${world.b}`)).deep.equals(['evt_xd_none'])
      expect(await guss(`?divisionId=${world.c}`)).not.include('evt_xd_none')
    })

    it('keeps his team’s play from a game filed in the division a filter names with the team', async function () {
      expect(
        await guss(`?divisionId=${world.b}&teamId=${world.teams.c1}`)
      ).include('evt_xd_c1')
    })
  })

  it("lists a video's credited plays", async function () {
    const answer = await get(`/videos/${creditedVideo}/highlights`)
    expect(answer.status).equals(200)
    expect(eventIdsOf(answer.body)).deep.equals([
      'evt_ada1',
      'evt_bea',
      'evt_ada2',
      'evt_ada3'
    ])
    expect(answer.body.withheld).equals(null)
    for (const highlight of answer.body.highlights)
      expect(highlight.endOffsetSec).equals(highlight.playOffsetSec + 5)
  })

  it('keeps the highlights of a game whose plays nobody has credited yet', async function () {
    const answer = await get(`/videos/${oldVideo}/highlights`)
    expect(answer.status).equals(200)
    expect(eventIdsOf(answer.body)).deep.equals(['evt_old'])
    expect(answer.body.droppedCount).equals(0)
  })

  describe('worded from the credits’ structure and the accounts', function () {
    const rename = async (first: string, last: string): Promise<void> => {
      await db!
        .updateTable('users')
        .set({
          display_name: `${first} ${last}`,
          first_name: first,
          last_name: last
        })
        .where('id', '=', userIdOfGumbo(fay.userId))
        .execute()
    }
    const videoAnswer = async (): Promise<
      Array<{ title: string; description: string }>
    > => {
      queries.length = 0
      const answer = await get(`/videos/${namedGame.videoId}/highlights`)
      expect(answer.status).equals(200)
      // Every name of the answer in one query.
      expect(namesQueries()).equals(1)
      return answer.body.highlights.map(
        (highlight: { title: string; description: string }) => ({
          title: highlight.title,
          description: highlight.description
        })
      )
    }
    const playerAnswer = async (): Promise<
      Array<{ eventId: string; title: string; outcome: string }>
    > => {
      queries.length = 0
      const answer = await get(
        `/players/${userIdOfGumbo(fay.userId)}/highlights`
      )
      expect(answer.status).equals(200)
      expect(namesQueries()).equals(1)
      return answer.body.highlights.map(
        (highlight: { eventId: string; title: string; outcome: string }) => ({
          eventId: highlight.eventId,
          title: highlight.title,
          outcome: highlight.outcome
        })
      )
    }

    after(async () => {
      await rename('Fernando', 'Tatis')
    })

    // Read by the site administrator, who reads every name in full; a video's
    // highlights read signed out name them in the public format.
    it("words a video's titles and descriptions, naming each person once", async function () {
      expect(await videoAnswer()).deep.equals([
        {
          title: 'Home run: Fernando Tatis',
          description:
            'Top 1st: Fernando Tatis hits a home run. Fernando Tatis scores. 0–0'
        },
        {
          title: 'Out at 1st: Fernando Tatis (1B) from Adam LaRoche (SS)',
          description:
            'Top 1st: Out at 1st, Fernando Tatis (1B) from Adam LaRoche (SS). 0–0'
        },
        {
          title: 'Single: Kyle Tucker',
          description: 'Top 1st: Kyle Tucker singles. Kyle Tucker scores. 0–0'
        }
      ])
      const signedOut = (await (
        await fetch(`${base}/videos/${namedGame.videoId}/highlights`)
      ).json()) as { highlights: Array<{ title: string }> }
      expect(
        signedOut.highlights.map(highlight => highlight.title)
      ).deep.equals([
        'Home run: Fernando T',
        'Out at 1st: Fernando T (1B) from Adam L (SS)',
        'Single: Kyle Tucker'
      ])
    })

    it("words a player's titles and outcomes", async function () {
      expect(await playerAnswer()).deep.equals([
        {
          eventId: 'evt_named_out',
          title: 'Out at 1st: Fernando Tatis (1B) from Adam LaRoche (SS)',
          outcome: 'Out at 1st'
        },
        {
          eventId: 'evt_named_hr',
          title: 'Home run: Fernando Tatis',
          outcome: 'Home run'
        }
      ])
    })

    it('reads a rename on the next answer, with nothing stored rewritten', async function () {
      const stored = async (): Promise<unknown[]> =>
        (
          await db!
            .selectFrom('events')
            .select(['id', 'gumbo'])
            .where('gameId', '=', namedGame.gameId)
            .orderBy('id')
            .execute()
        ).map(row => row.gumbo)
      const before = await stored()
      await rename('Manny', 'Machado')
      expect(
        (await videoAnswer()).map(highlight => highlight.title)
      ).deep.equals([
        'Home run: Manny Machado',
        'Out at 1st: Manny Machado (1B) from Adam LaRoche (SS)',
        'Single: Kyle Tucker'
      ])
      expect((await videoAnswer())[0].description).equals(
        'Top 1st: Manny Machado hits a home run. Manny Machado scores. 0–0'
      )
      expect(
        (await playerAnswer()).map(highlight => highlight.title)
      ).deep.equals([
        'Out at 1st: Manny Machado (1B) from Adam LaRoche (SS)',
        'Home run: Manny Machado'
      ])
      expect(await stored()).deep.equals(before)
    })
  })

  /**
   * Adam is credited on three plays, Brett on one under a row merged into
   * him, and Cal on none; and an older game holds a play from before credits.
   */
  async function seed(db: Kysely<Database>): Promise<void> {
    const now = new Date()
    await insertFixtureUsers(
      db,
      [
        { made: admin, name: 'Adam Dunn', isAdmin: true },
        { made: ada, name: 'Adam LaRoche', isAdmin: false },
        { made: bea, name: 'Brett Butler', isAdmin: false },
        { made: cal, name: 'Cal Ripken', isAdmin: false },
        { made: bee, name: 'Brett B', isAdmin: false },
        { made: dee, name: 'Dee Gordon', isAdmin: false },
        { made: eve, name: 'Evan Longoria', isAdmin: false },
        { made: fay, name: 'Fernando Tatis', isAdmin: false }
      ].map(person => ({
        id: person.made.userId,
        legacyId: person.made.legacyId,
        display_name: person.name,
        is_admin: person.isAdmin,
        created_at: now,
        updated_at: now
      }))
    )
    await db
      .insertInto('auth_sessions')
      .values({
        id: makeId('authSession'),
        user_id: userIdOfGumbo(admin.userId),
        token_hash: hashToken(ADMIN),
        created_at: now,
        expires_at: new Date(now.getTime() + 3_600_000)
      })
      .execute()
    await db
      .insertInto('teams')
      .values([
        { id: home, name: 'Home', kind: 'full' },
        { id: away, name: 'Away', kind: 'full' },
        { id: other, name: 'Other', kind: 'full' }
      ])
      .execute()
    await db
      .insertInto('divisions')
      .values({
        starts_on: `2026-03-01`,
        ends_on: `2026-05-31`,
        id: division,
        name: 'Summer 2026',
        year: 2026
      })
      .execute()
    await db
      .updateTable('users')
      .set({ merged_into: userIdOfGumbo(bea.userId) })
      .where('id', '=', userIdOfGumbo(bee.userId))
      .execute()

    // Dee played for Away twice, once in a division, and for Other last year,
    // and Home was the other side every time.
    const games: Array<{
      gameId: string
      videoId: string
      start: Date
      divisionId?: string
      awayTeamId?: string
    }> = [
      { gameId: creditedGame, videoId: creditedVideo, start: RECORDING },
      { gameId: oldGame, videoId: oldVideo, start: RECORDING },
      { ...deeGames.away, start: DEE_AWAY },
      { ...deeGames.division, start: DEE_DIVISION, divisionId: division },
      { ...deeGames.lastYear, start: DEE_LAST_YEAR, awayTeamId: other },
      { ...namedGame, start: NAMED }
    ]
    for (const game of games) {
      await db
        .insertInto('games')
        .values({
          id: game.gameId,
          home_team_id: home,
          away_team_id: game.awayTeamId ?? away,
          division_id: game.divisionId ?? null,
          start_at: game.start,
          status: 'final'
        })
        .execute()
      await db
        .insertInto('videos')
        .values({
          id: game.videoId,
          game_id: game.gameId,
          kind: 'program',
          title: 'Home vs Away',
          storage: 'spaces',
          status: 'ready',
          start_at: game.start,
          duration_sec: 7200
        })
        .execute()
    }
    // Dee's away game was streamed live, and the stream's recording was
    // then replaced by the program file and hidden. Its own clock started
    // half a minute sooner, so a play timed on it would be wrong on the
    // program file.
    await db
      .insertInto('videos')
      .values({
        id: replacedLive,
        game_id: deeGames.away.gameId,
        kind: 'live',
        title: 'Home vs Away — Primary',
        storage: 'spaces',
        status: 'ready',
        start_at: new Date(DEE_AWAY.getTime() - 30_000),
        duration_sec: 7200,
        hidden: true,
        replaced_by: deeGames.away.videoId
      })
      .execute()
    // Dee's division game has a live recording that is still shown, beside
    // its program file: the program file is the one a game is watched on.
    await db
      .insertInto('videos')
      .values({
        id: shownLive,
        game_id: deeGames.division.gameId,
        kind: 'live',
        title: 'Home vs Away — Primary',
        storage: 'spaces',
        status: 'ready',
        start_at: new Date(DEE_DIVISION.getTime() - 30_000),
        duration_sec: 7200
      })
      .execute()

    const credit = (
      name: string,
      creditUserId: number,
      teamId: string | null = away
    ): Record<string, unknown> => ({
      eventType: 'single',
      label: `Single: ${name}`,
      teamId,
      creditUserId,
      credit: { name, role: 'batter', position: null },
      head: 'Single'
    })
    // As the engine stores them: the structure each label is worded from.
    const structured = (
      eventType: string,
      head: string,
      creditUserId: number | null,
      more: Record<string, unknown> = {}
    ): Record<string, unknown> => ({
      eventType,
      head,
      teamId: away,
      creditUserId,
      credit: {
        role: eventType === 'run' ? 'runner' : 'batter',
        position: null
      },
      assists: [],
      assistWord: 'from',
      ...more
    })
    const plays: Array<{
      id: string
      gameId: string
      atBatIndex: number
      minutes: number
      start?: Date
      credits?: unknown[]
    }> = [
      {
        id: 'evt_dee_away',
        gameId: deeGames.away.gameId,
        atBatIndex: 0,
        minutes: 10,
        start: DEE_AWAY,
        credits: [credit('Dee G', dee.userId)]
      },
      // Credited to Evan on a team we do not know.
      {
        id: 'evt_eve',
        gameId: deeGames.away.gameId,
        atBatIndex: 1,
        minutes: 20,
        start: DEE_AWAY,
        credits: [credit('Evan L', eve.userId, null)]
      },
      {
        id: 'evt_dee_division',
        gameId: deeGames.division.gameId,
        atBatIndex: 0,
        minutes: 10,
        start: DEE_DIVISION,
        credits: [credit('Dee G', dee.userId)]
      },
      {
        id: 'evt_dee_last_year',
        gameId: deeGames.lastYear.gameId,
        atBatIndex: 0,
        minutes: 10,
        start: DEE_LAST_YEAR,
        credits: [credit('Dee G', dee.userId, other)]
      },
      {
        id: 'evt_ada1',
        gameId: creditedGame,
        atBatIndex: 0,
        minutes: 10,
        credits: [credit('Adam L', ada.userId)]
      },
      {
        id: 'evt_bea',
        gameId: creditedGame,
        atBatIndex: 1,
        minutes: 20,
        credits: [credit('Brett B', bee.userId)]
      },
      {
        id: 'evt_ada2',
        gameId: creditedGame,
        atBatIndex: 2,
        minutes: 30,
        credits: [credit('Adam L', ada.userId)]
      },
      {
        id: 'evt_ada3',
        gameId: creditedGame,
        atBatIndex: 3,
        minutes: 40,
        credits: [credit('Adam L', ada.userId)]
      },
      // Stored before credits existed: no `credits` key at all.
      { id: 'evt_old', gameId: oldGame, atBatIndex: 0, minutes: 15 },
      // Fernando homers and scores, makes an out at first from Adam, and a
      // typed opponent singles and scores.
      {
        id: 'evt_named_hr',
        gameId: namedGame.gameId,
        atBatIndex: 0,
        minutes: 10,
        start: NAMED,
        credits: [
          structured('home_run', 'Home run', fay.userId),
          structured('run', 'Run', fay.userId)
        ]
      },
      {
        id: 'evt_named_out',
        gameId: namedGame.gameId,
        atBatIndex: 1,
        minutes: 20,
        start: NAMED,
        credits: [
          structured('field_out', 'Out at 1st', fay.userId, {
            credit: { role: 'fielder', position: '1B' },
            assists: [{ creditUserId: ada.userId, position: 'SS' }]
          })
        ]
      },
      {
        id: 'evt_named_typed',
        gameId: namedGame.gameId,
        atBatIndex: 2,
        minutes: 30,
        start: NAMED,
        credits: [
          structured('single', 'Single', null, {
            credit: { name: 'Kyle Tucker', role: 'batter', position: null }
          }),
          structured('run', 'Run', null, {
            credit: { name: 'Kyle Tucker', role: 'runner', position: null }
          })
        ]
      }
    ]
    for (const play of plays) {
      await db
        .insertInto('events')
        .values({
          id: play.id,
          gameId: play.gameId,
          startTime: minutesIn(play.minutes, play.start),
          battingTeamId: away,
          gumbo: {
            about: {
              atBatIndex: play.atBatIndex,
              inning: 1,
              halfInning: 'top',
              isScoringPlay: false,
              startTime: minutesIn(play.minutes, play.start)
            },
            result: { eventType: 'single', awayScore: 0, homeScore: 0 },
            ...(play.credits == null ? {} : { credits: play.credits })
          }
        })
        .execute()
    }
  }
})
