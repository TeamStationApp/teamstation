import type { AddressInfo } from 'node:net'

import { expect } from 'chai'
import express from 'express'
import { Kysely, PostgresDialect, sql } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import type { TagDocument } from '../../common/eventTags'
import { tagTargets } from '../../common/eventTags'
import { GAME_SOCKET_PROTOCOL, PROTOCOL_HEADER } from '../../common/gameSocket'
import { SCORING_FEATURES } from '../../common/scoring/actions'
import type { ScoringMutation } from '../../common/scoring/scoringMutation'
import { SCORING_FEATURE_HEADER } from '../../common/scoring/teamRecord'
import { userIdOfGumbo } from '../../common/userId'
import { migrations } from '../../migrate/migrations'
import { migrateUp } from '../../migrate/runner'
import { testDatabaseUrl } from '../../migrate/testDatabase'
import { mintUserId } from '../../test/historicalUserIds'
import { insertFixtureUsers } from '../../test/insertFixtureUsers'
import {
  addGame,
  addScorableTeams,
  scoreDirectly
} from '../../test/scoreboardKit'
import { hashToken } from '../auth/tokens'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import { makeDatabase } from '../db/database'
import { storeLegacyGame } from '../dev/legacyGame'
import { eventTagsNeedRepair } from '../events/eventTags'
import { postGamePlays } from '../events/postPlays'
import { jsonBody } from '../jsonBody'
import { withActor } from '../middleware/withAuth'
import { errorHandler } from '../middleware/withErrors'
import { announceNoted, noteScopeChange } from '../socket/syncRevision'
import { eventRoutes } from './events'

const adminUrl = testDatabaseUrl
const scratchName = `teamstation_events_read_${Date.now()}`
const scratchUrl = adminUrl.replace(/\/[^/]*$/, `/${scratchName}`)

const TOKEN = 'tok_eventsread_0000000000000000000000'
const admin = mintUserId(() => false)
const home = 'tem_events_read_home'
const away = 'tem_events_read_away'

function play(atBatIndex: number): Record<string, unknown> {
  return {
    about: {
      atBatIndex,
      inning: 1,
      halfInning: 'top',
      isScoringPlay: false
    },
    count: { outs: 0 },
    result: {
      eventType: 'single',
      awayScore: 0,
      homeScore: 0,
      description: 'Single'
    },
    playEvents: [{ isPitch: true }]
  }
}

interface Read {
  scoringMutation?: ScoringMutation
  status: number
  plays: Array<{ id: string; gumbo: TagDocument }>
  playsDigest: string
  generation: number
}

/** Fails rather than hangs when a read that must not wait, waits. */
async function atOnce<T>(work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const limit = new Promise<never>((resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error('A read waited on a lock'))
    }, 5000)
  })
  try {
    return await Promise.race([work, limit])
  } finally {
    clearTimeout(timer)
  }
}

describe('reading a game without taking its row', function () {
  this.timeout(30000)

  let adminPool: Pool | undefined
  let db: Kysely<Database>
  let server: ReturnType<express.Express['listen']> | undefined
  let base = ''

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
    await migrateUp(pool, migrations)
    await pool.end()
    db = makeDatabase(scratchUrl)
    const now = new Date()
    await insertFixtureUsers(db, [
      {
        id: userIdOfGumbo(admin.userId),
        legacyId: admin.legacyId,
        display_name: 'Read Tester',
        is_admin: true,
        created_at: now,
        updated_at: now
      }
    ])
    await db
      .insertInto('auth_sessions')
      .values({
        id: 'ses_events_read',
        user_id: userIdOfGumbo(admin.userId),
        token_hash: hashToken(TOKEN),
        created_at: now,
        expires_at: new Date(now.getTime() + 3_600_000)
      })
      .execute()
    await db
      .insertInto('teams')
      .values([
        { id: home, name: 'Home' },
        { id: away, name: 'Away' }
      ])
      .execute()
    const app = express()
    app.use(jsonBody)
    app.use(withActor(db))
    app.use('/api/v1', eventRoutes(db))
    app.use(errorHandler)
    server = app.listen(0, '127.0.0.1')
    await new Promise<void>(resolve => server?.once('listening', resolve))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`
  })

  after(async function () {
    server?.close()
    if (adminPool == null) return
    await db.destroy()
    await adminPool.query(`drop database if exists ${scratchName}`)
    await adminPool.end()
  })

  const newGame = async (id: string): Promise<string> => {
    await db
      .insertInto('games')
      .values({
        id,
        home_team_id: home,
        away_team_id: away,
        start_at: new Date(),
        status: 'scheduled'
      })
      .execute()
    return id
  }

  const read = async (id: string): Promise<Read> => {
    const response = await fetch(`${base}/games/${id}/events`, {
      headers: {
        authorization: `Bearer ${TOKEN}`,
        [PROTOCOL_HEADER]: String(GAME_SOCKET_PROTOCOL)
      }
    })
    const body = (await response.json()) as Omit<Read, 'status'>
    return { ...body, status: response.status }
  }

  const post = async (
    id: string,
    plays: unknown[]
  ): Promise<{ status: number; playsDigest: string }> => {
    const response = await fetch(`${base}/games/${id}/events`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${TOKEN}`,
        'content-type': 'application/json',
        [PROTOCOL_HEADER]: String(GAME_SOCKET_PROTOCOL)
      },
      body: JSON.stringify({
        mode: 'live',
        source: { system: 'teamstation' },
        scoringBase: (await read(id)).scoringMutation ?? null,
        plays
      })
    })
    const body = (await response.json()) as { playsDigest: string }
    return { status: response.status, playsDigest: body.playsDigest }
  }

  /**
   * A game whose plays an importer stored before import API v1, with no
   * records: read as the stored legacy games are.
   */
  const legacyGame = async (
    name: string,
    plays: unknown[]
  ): Promise<string> => {
    const id = await newGame(name)
    await storeLegacyGame(db, id, {
      mode: 'live',
      source: { system: 'external' },
      plays
    })
    return id
  }

  /** A write that left its plays with no tag identities, as an import may. */
  const stripTags = async (id: string): Promise<void> => {
    await sql`update events set gumbo = gumbo - 'tagTargets' where "gameId" = ${id}`.execute(
      db
    )
    expect(await eventTagsNeedRepair(db, id)).equals(true)
  }

  /** Runs `during` with a post open: game row held, announced, uncommitted. */
  const duringOpenPost = async <T>(
    id: string,
    plays: unknown[],
    during: () => Promise<T>
  ): Promise<T> =>
    await atomic(db, async trx => {
      await postGamePlays(trx, id, {
        mode: 'live',
        source: { system: 'teamstation' },
        plays
      } as unknown as Parameters<typeof postGamePlays>[2])
      await announceNoted(trx)
      return await during()
    })

  it('answers at once while a post holds the game, with what has committed', async function () {
    const id = await newGame('gam_read_open_post')
    expect((await post(id, [play(0)])).status).equals(200)
    const committed = await read(id)
    const reads = await duringOpenPost(id, [play(1)], async () => {
      // Readers do not wait for the post, nor for each other.
      return await atOnce(
        Promise.all(Array.from({ length: 8 }, async () => await read(id)))
      )
    })
    for (const each of reads) {
      expect(each.status).equals(200)
      expect(each.plays.length).equals(1)
      expect(each.playsDigest).equals(committed.playsDigest)
    }
    const after = await read(id)
    expect(after.plays.length).equals(2)
    expect(after.playsDigest).not.equals(committed.playsDigest)
  })

  it('posts to two games at once without either waiting on the other', async function () {
    const first = await newGame('gam_read_two_a')
    const second = await newGame('gam_read_two_b')
    const waiting = await duringOpenPost(first, [play(0)], async () => {
      // The other game's post commits while this one is open.
      const posted = await atOnce(post(second, [play(0)]))
      expect(posted.status).equals(200)
      const { rows } = await sql<{ waiting: number }>`
        select count(*)::integer as waiting from pg_locks
        where not granted and pid in (
          select pid from pg_stat_activity where datname = current_database()
        )`.execute(db)
      return rows[0].waiting
    })
    expect(waiting).equals(0)
    expect((await read(first)).plays.length).equals(1)
    expect((await read(second)).plays.length).equals(1)
  })

  it('reads its plays and its game row in one snapshot, when a write commits in the middle of the read', async function () {
    const id = await legacyGame('gam_read_midway', [play(0)])
    const before = await read(id)
    // The read has its snapshot by the time it reaches this table, and waits.
    const hold = await db.connection().execute(async connection => {
      await sql`begin`.execute(connection)
      await sql`lock table event_tags in access exclusive mode`.execute(
        connection
      )
      const reading = read(id)
      for (;;) {
        const { rows } = await sql<{ waiting: number }>`
          select count(*)::integer as waiting from pg_stat_activity
          where wait_event_type = 'Lock' and query like '%event_tags%'
            and datname = current_database()`.execute(db)
        if (rows[0].waiting > 0) break
        await new Promise(resolve => setTimeout(resolve, 10))
      }
      // The write takes the game row the read would have queued on.
      await atomic(db, async trx => {
        await trx
          .updateTable('games')
          .set({ play_generation: before.generation + 1 })
          .where('id', '=', id)
          .execute()
        noteScopeChange(trx, { gameId: id })
      })
      await sql`rollback`.execute(connection)
      return { reading }
    })
    const midway = await atOnce(hold.reading)
    // Its game row is of the moment its plays were read, before the write.
    expect(midway.generation).equals(before.generation)
    expect(midway.playsDigest).equals(before.playsDigest)
    const after = await read(id)
    expect(after.generation).equals(before.generation + 1)
  })

  it('answers only what one post or another left, under concurrent posts', async function () {
    const id = await newGame('gam_read_concurrent')
    const writing = { going: true }
    const seen: Read[] = []
    const empty = await read(id)
    const left = new Set([empty.playsDigest])
    const reader = async (): Promise<void> => {
      while (writing.going) seen.push(await read(id))
    }
    const readers = Array.from({ length: 4 }, reader)
    try {
      for (let index = 0; index < 15; index++) {
        const posted = await post(id, [play(index)])
        expect(posted.status).equals(200)
        left.add(posted.playsDigest)
        // Once a post has answered, every read holds it.
        const own = await read(id)
        expect(own.playsDigest).equals(posted.playsDigest)
        seen.push(own)
      }
    } finally {
      writing.going = false
    }
    await Promise.all(readers)
    // A digest is of the plays and the game row's at-bat together: a read
    // that mixed two moments would answer one no post left.
    for (const each of seen) {
      expect(each.status).equals(200)
      expect(left.has(each.playsDigest), each.playsDigest).equals(true)
    }
    expect(Math.max(...seen.map(each => each.plays.length))).equals(15)
  })

  it('finds nothing to repair after a post, the at-bat in progress included, and writes nothing when read', async function () {
    const id = await newGame('gam_read_fixed_point')
    expect((await post(id, [play(0), play(1)])).status).equals(200)
    expect(await eventTagsNeedRepair(db, id)).equals(false)
    // An at-bat of its own, and one at the index of a stored play.
    for (const atBatIndex of [2, 1]) {
      const current = play(atBatIndex)
      const response = await fetch(`${base}/games/${id}/events`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${TOKEN}`,
          'content-type': 'application/json',
          [PROTOCOL_HEADER]: String(GAME_SOCKET_PROTOCOL)
        },
        body: JSON.stringify({
          mode: 'live',
          source: { system: 'teamstation' },
          scoringBase: (await read(id)).scoringMutation ?? null,
          plays: [],
          currentPlay: {
            ...current,
            about: { ...(current.about as object), isComplete: false }
          }
        })
      })
      expect(response.status).equals(200)
      expect(await eventTagsNeedRepair(db, id)).equals(false)
    }
    const versions = async (): Promise<unknown> =>
      (
        await sql`select xmin::text as version from events where "gameId" = ${id}
          union all select xmin::text from games where id = ${id}
          order by 1`.execute(db)
      ).rows
    const before = await versions()
    await read(id)
    expect(await versions()).deep.equals(before)
  })

  /** Serves the event routes over a client that logs, for `during`. */
  const counting = async (
    during: (events: (id: string) => string, sent: string[]) => Promise<void>
  ): Promise<void> => {
    const statements: string[] = []
    const pool = new Pool({ connectionString: scratchUrl })
    const logged = new Kysely<Database>({
      dialect: new PostgresDialect({ pool }),
      log: event => {
        if (event.level === 'query') statements.push(event.query.sql)
      }
    })
    const app = express()
    app.use(jsonBody)
    app.use(withActor(logged))
    app.use('/api/v1', eventRoutes(logged))
    app.use(errorHandler)
    const counted = app.listen(0, '127.0.0.1')
    await new Promise<void>(resolve => counted.once('listening', resolve))
    try {
      const { port } = counted.address() as AddressInfo
      await during(
        id => `http://127.0.0.1:${port}/api/v1/games/${id}/events`,
        statements
      )
    } finally {
      counted.close()
      await logged.destroy()
    }
  }
  /** The statements that read play documents. */
  const playReads = (statements: string[]): string[] =>
    statements.filter(
      text => text.includes('from "events"') && text.includes('"gumbo"')
    )
  /** The statements that ask whether a record needs `kept-bases-v1`. */
  const probes = (statements: string[]): string[] =>
    statements.filter(text => text.includes("'{teamStation,requiredFeatures}'"))
  /** What a build from before `kept-bases-v1` names. */
  const EARLIER = 'deferred-lineups-v1,live-scoring-v1,runner-chain-v1'

  it('reads a game’s plays once, for the tag check and the answer both', async function () {
    const id = await legacyGame('gam_read_once', [play(0), play(1)])
    await counting(async (events, statements) => {
      const response = await fetch(events(id), {
        headers: {
          authorization: `Bearer ${TOKEN}`,
          [PROTOCOL_HEADER]: String(GAME_SOCKET_PROTOCOL)
        }
      })
      const body = (await response.json()) as Omit<Read, 'status'>
      expect(response.status).equals(200)
      expect(body.plays).length(2)
      expect(playReads(statements)).length(1)
      // The same answer as a read through the ordinary path.
      const ordinary = await read(id)
      expect(body.playsDigest).equals(ordinary.playsDigest)
      expect(body.plays).deep.equals(ordinary.plays)
    })
  })

  it('refuses an older app a game with an override that keeps the runners after one probe, reading no play', async function () {
    const context = await addScorableTeams(db, {
      away: 'Visitors',
      home: 'Hosts'
    })
    const id = await addGame(db, {
      awayTeamId: context.teams.away.id,
      homeTeamId: context.teams.home.id,
      startAt: new Date()
    })
    await scoreDirectly(db, id, context, [
      { type: 'pitch', call: 'B' },
      { type: 'gameFlow', kind: 'override', outs: 2, keepBases: true }
    ])
    const marked = async (): Promise<[number, boolean]> => {
      const { rows } = await sql<{ filed: number; current: boolean }>`
        select (select count(*)::integer from events
            where "gameId" = ${id} and gumbo::text like '%kept-bases-v1%') as filed,
          coalesce("currentPlay"::text like '%kept-bases-v1%', false) as current
        from games where id = ${id}`.execute(db)
      return [rows[0].filed, rows[0].current]
    }
    await counting(async (events, statements) => {
      const get = async (features: string): Promise<number> => {
        statements.length = 0
        const response = await fetch(events(id), {
          headers: {
            authorization: `Bearer ${TOKEN}`,
            [PROTOCOL_HEADER]: String(GAME_SOCKET_PROTOCOL),
            [SCORING_FEATURE_HEADER]: features
          }
        })
        await response.text()
        return response.status
      }
      for (const place of ['the at-bat in progress', 'a filed play']) {
        if (place === 'a filed play')
          await scoreDirectly(db, id, context, [
            { type: 'pitch', call: 'C' },
            { type: 'pitch', call: 'C' },
            { type: 'pitch', call: 'C' },
            { type: 'gameFlow', kind: 'closePlay' }
          ])
        expect(await marked(), place).deep.equals(
          place === 'a filed play' ? [1, false] : [0, true]
        )
        expect(await get(EARLIER), place).equals(409)
        expect(probes(statements), place).length(1)
        expect(playReads(statements), place).length(0)
        console.log(
          `$ older app reads a game marked in ${place}: 409, ` +
            `${probes(statements).length} probe, ${playReads(statements).length} reads of the plays`
        )
        expect(await get(SCORING_FEATURES), place).equals(200)
        expect(probes(statements), place).length(0)
        expect(playReads(statements), place).length(1)
      }
    })
  })

  it('reads the plays as often for an older app’s live post as for a current one’s', async function () {
    const counts: number[] = []
    for (const [name, features] of [
      ['gam_post_earlier', EARLIER],
      ['gam_post_current', SCORING_FEATURES]
    ]) {
      const id = await newGame(name)
      expect((await post(id, [play(0)])).status).equals(200)
      const scoringBase = (await read(id)).scoringMutation ?? null
      await counting(async (events, statements) => {
        const response = await fetch(events(id), {
          method: 'POST',
          headers: {
            authorization: `Bearer ${TOKEN}`,
            'content-type': 'application/json',
            [PROTOCOL_HEADER]: String(GAME_SOCKET_PROTOCOL),
            [SCORING_FEATURE_HEADER]: features
          },
          body: JSON.stringify({
            mode: 'live',
            source: { system: 'teamstation' },
            scoringBase,
            plays: [play(1)]
          })
        })
        await response.text()
        expect(response.status).equals(200)
        counts.push(
          statements.filter(text => text.includes('from "events"')).length
        )
      })
    }
    expect(counts[0]).greaterThan(0)
    expect(counts[0]).equals(counts[1])
    console.log(
      `$ a live post reads events ${counts[0]} times for an older app, ${counts[1]} for a current one`
    )
  })

  describe('asked for one play', function () {
    const batter = { id: admin.userId, fullName: 'Read Tester' }
    const atBat = (index: number): Record<string, unknown> => ({
      ...play(index),
      matchup: { batter },
      // As long as a scored play of a real game.
      playEvents: Array.from({ length: 6 }, (_, at) => ({
        index: at,
        isPitch: true,
        details: { description: 'x'.repeat(1500) }
      }))
    })
    /** A game with `finished` plays stored and the next at-bat under way. */
    const scored = async (id: string, finished: number): Promise<string> => {
      await newGame(id)
      const response = await fetch(`${base}/games/${id}/events`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${TOKEN}`,
          'content-type': 'application/json',
          [PROTOCOL_HEADER]: String(GAME_SOCKET_PROTOCOL)
        },
        body: JSON.stringify({
          mode: 'live',
          source: { system: 'teamstation' },
          scoringBase: null,
          scoringMutation: { at: 1, id, revision: 0, frontier: finished },
          plays: Array.from({ length: finished }, (_, at) => atBat(at)),
          currentPlay: {
            ...atBat(finished),
            about: {
              atBatIndex: finished,
              inning: 1,
              halfInning: 'top',
              isComplete: false
            }
          }
        })
      })
      expect(response.status, await response.text()).equals(200)
      return id
    }
    /** What a read answers, with the rows and characters it read for it. */
    const measured = async (
      path: string
    ): Promise<{
      status: number
      body: Record<string, any>
      rows: number
      chars: number
    }> => {
      const tally = { rows: 0, chars: 0 }
      const watched = db.withPlugin({
        transformQuery: ({ node }) => node,
        transformResult: async ({ result }) => {
          tally.rows += result.rows.length
          tally.chars += JSON.stringify(result.rows).length
          return result
        }
      })
      const app = express()
      app.use(withActor(watched))
      app.use('/api/v1', eventRoutes(watched))
      app.use(errorHandler)
      const listening = app.listen(0, '127.0.0.1')
      await new Promise<void>(resolve => listening.once('listening', resolve))
      try {
        const { port } = listening.address() as AddressInfo
        const response = await fetch(
          `http://127.0.0.1:${port}/api/v1/games/${path}`,
          {
            headers: {
              authorization: `Bearer ${TOKEN}`,
              [PROTOCOL_HEADER]: String(GAME_SOCKET_PROTOCOL)
            }
          }
        )
        const body = (await response.json()) as Record<string, any>
        return { status: response.status, body, ...tally }
      } finally {
        listening.close()
      }
    }

    it('answers what the next post follows on from, as the whole read does, and reads no more in a long game', async function () {
      const short = await scored('gam_read_play_short', 3)
      const long = await scored('gam_read_play_long', 60)
      const whole = await measured(`${long}/events`)
      expect(whole.status).equals(200)
      expect(whole.body.plays).length(60)
      const last = await measured(`${long}/events?play=last`)
      expect(last.status).equals(200)
      const {
        scoringMutation,
        generation,
        lineupsDigest,
        currentPlay,
        halves
      } = whole.body
      expect(scoringMutation.id).equals(long)
      expect(currentPlay.about.atBatIndex).equals(60)
      expect(last.body).deep.equals({
        scoringMutation,
        generation,
        lineupsDigest,
        currentPlay,
        halves,
        plays: [whole.body.plays[59]],
        ...(whole.body.readerNames == null
          ? {}
          : { readerNames: whole.body.readerNames })
      })

      const early = await measured(`${short}/events?play=last`)
      expect(last.rows).equals(early.rows)
      // An index or two more digits, and no play's worth.
      expect(Math.abs(last.chars - early.chars)).lessThan(200)
      expect(whole.chars).greaterThan(last.chars * 10)
    })

    it('answers the play at an index, or none, and refuses anything else', async function () {
      const id = await scored('gam_read_play_index', 3)
      const whole = await measured(`${id}/events`)
      const first = await measured(`${id}/events?play=0`)
      expect(first.body.plays).deep.equals([whole.body.plays[0]])
      expect(first.body.currentPlay).deep.equals(whole.body.currentPlay)
      const none = await measured(`${id}/events?play=40`)
      expect(none.status).equals(200)
      expect(none.body.plays).deep.equals([])
      expect(none.body.currentPlay).deep.equals(whole.body.currentPlay)
      for (const play of ['', 'first', '-1', '1.5', '1&play=2'])
        expect((await measured(`${id}/events?play=${play}`)).status).equals(400)
      expect((await measured('gam_none/events?play=last')).status).equals(404)
    })

    it('answers a game with no play as the whole read does, its pregame at-bat among it', async function () {
      const id = await newGame('gam_read_play_none')
      const pregame = {
        version: 1,
        actions: [],
        setup: { teams: {}, players: {} }
      }
      for (const kept of [null, pregame]) {
        await db
          .updateTable('games')
          .set({ pregame: kept == null ? null : JSON.stringify(kept) })
          .where('id', '=', id)
          .execute()
        const whole = await measured(`${id}/events`)
        const last = await measured(`${id}/events?play=last`)
        expect(last.status).equals(200)
        for (const key of ['currentPlay', 'plays', 'lineupsDigest'])
          expect(last.body[key], key).deep.equals(whole.body[key])
      }
    })
  })

  it('says a missing game is not found', async function () {
    let status: unknown
    await eventTagsNeedRepair(db, 'gam_read_missing').catch(
      (error: unknown) => {
        status = (error as { status?: unknown }).status
      }
    )
    expect(status).equals(404)
  })

  it('repairs a game left unreconciled once, under its lock, for readers at the same time', async function () {
    const id = await legacyGame('gam_read_repair', [play(0)])
    const first = await read(id)
    const target = tagTargets(first.plays[0].gumbo)[0].id
    await db
      .insertInto('event_tag_catalog')
      .values({ tag: 'kept' })
      .onConflict(oc => oc.column('tag').doNothing())
      .execute()
    await db
      .insertInto('event_tags')
      .values([
        // Where the target is not, and a target that is gone.
        {
          game_id: id,
          target_id: target,
          at_bat_index: 7,
          event_index: 7,
          tag: 'kept',
          assigned_by: userIdOfGumbo(admin.userId)
        },
        {
          game_id: id,
          target_id: 'tag_gone',
          at_bat_index: 0,
          event_index: 0,
          tag: 'kept',
          assigned_by: userIdOfGumbo(admin.userId)
        }
      ])
      .execute()
    expect(await eventTagsNeedRepair(db, id)).equals(true)
    const moved = await read(id)
    expect(moved.status).equals(200)
    expect(
      (
        await db
          .selectFrom('event_tags')
          .select(['target_id', 'at_bat_index'])
          .where('game_id', '=', id)
          .execute()
      ).map(row => row.target_id)
    ).deep.equals([target])
    expect(await eventTagsNeedRepair(db, id)).equals(false)

    await db.deleteFrom('event_tags').where('game_id', '=', id).execute()
    await stripTags(id)
    const reads = await Promise.all(
      Array.from({ length: 6 }, async () => await read(id))
    )
    // Every reader shows the one set of identities that was stored.
    const stored = await db
      .selectFrom('events')
      .select('gumbo')
      .where('gameId', '=', id)
      .executeTakeFirstOrThrow()
    const ids = tagTargets(stored.gumbo as TagDocument).map(each => each.id)
    expect(ids.length).greaterThan(0)
    for (const each of reads) {
      expect(each.status).equals(200)
      expect(tagTargets(each.plays[0].gumbo).map(one => one.id)).deep.equals(
        ids
      )
    }
    expect(await eventTagsNeedRepair(db, id)).equals(false)
  })

  it('waits for an open post before it repairs, and answers what the post left', async function () {
    const id = await legacyGame('gam_read_repair_waits', [play(0)])
    await stripTags(id)
    let reading: Promise<Read> | undefined
    await duringOpenPost(id, [play(1)], async () => {
      reading = read(id)
      const early = await Promise.race([
        reading.then(() => 'answered'),
        new Promise(resolve =>
          setTimeout(() => {
            resolve('waiting')
          }, 300)
        )
      ])
      expect(early).equals('waiting')
    })
    const answer = await atOnce(reading!)
    expect(answer.status).equals(200)
    expect(answer.plays.length).equals(2)
    expect(await eventTagsNeedRepair(db, id)).equals(false)
  })

  it('reads under the lock when a repair will not hold, and still answers', async function () {
    const id = await legacyGame('gam_read_no_hold', [play(0)])
    await sql`create function keep_stripped() returns trigger language plpgsql as $$
      begin new.gumbo := new.gumbo - 'tagTargets'; return new; end $$`.execute(
      db
    )
    await sql
      .raw(
        `create trigger keep_stripped before update on events
      for each row when (new."gameId" = '${id}') execute function keep_stripped()`
      )
      .execute(db)
    try {
      await stripTags(id)
      const answer = await atOnce(read(id))
      expect(answer.status).equals(200)
      expect(answer.plays.length).equals(1)
    } finally {
      await sql`drop trigger keep_stripped on events`.execute(db)
      await sql`drop function keep_stripped()`.execute(db)
    }
  })
})
