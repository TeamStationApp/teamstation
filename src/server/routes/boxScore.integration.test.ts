import { expect } from 'chai'
import express from 'express'
import { Kysely, PostgresDialect } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Client, Pool } from 'pg'

import { asBoxScore } from '../../common/api'
import { makeId } from '../../common/ids'
import { emptyStatExtras } from '../../common/statExtras'
import { BASEBALL_STAT_FLAGS, statFlagsOf } from '../../common/statFlags'
import { userIdOfGumbo } from '../../common/userId'
import { migrations } from '../../migrate/migrations'
import { migrateUp } from '../../migrate/runner'
import { testDatabaseUrl } from '../../migrate/testDatabase'
import { asUserId, mintUserId } from '../../test/historicalUserIds'
import { insertFixtureUsers } from '../../test/insertFixtureUsers'
import { softballGame } from '../../test/softballRules'
import type { Database } from '../db/database'
import { attachInt8Parser } from '../db/int8'
import type { MediaContext } from '../media/mediaContext'
import { errorHandler } from '../middleware/withErrors'
import { battingLines, pitchingLines } from '../stats'
import { boxScoreOrder, pitchingOrder } from '../stats/boxScoreOrder'
import { statRows } from '../stats/rows'
import { insertUser } from '../users/insertUser'
import { teamRoutes } from './teams'

const adminUrl = testDatabaseUrl
const scratchName = `teamstation_boxscore_${Date.now()}`
const scratchUrl = adminUrl.replace(/\/[^/]*$/, `/${scratchName}`)

const division = makeId('division')
const home = makeId('team')
const away = makeId('team')
const gameId = makeId('game')
const held = new Set<number>()
const legacies = new Map<number, string>()
function mint(): number {
  const made = mintUserId(id => held.has(id))
  held.add(made.userId)
  legacies.set(made.userId, made.legacyId)
  return made.userId
}
const batter = mint()
const pitcher = mint()
const reliever = mint()
const viewer = mint()

/** Every statement the route's pool runs, by its text. */
const statements: string[] = []
/** Run once, when the first read of the game's lines or of their state has answered. */
let betweenReads: (() => Promise<void>) | undefined
class CountingClient extends Client {
  override query(...args: any[]): any {
    const [text] = args
    if (typeof text === 'string') statements.push(text)
    const answer = (super.query as (...given: any[]) => any)(...args)
    const act = betweenReads
    if (
      act == null ||
      typeof text !== 'string' ||
      !/"(game_player_stats|game_stats_state)"/.test(text)
    )
      return answer
    betweenReads = undefined
    return answer.then(async (rows: unknown) => {
      await act()
      return rows
    })
  }
}
/** The ordered plays query: the game's plays, as the box score orders them. */
const playsReads = (): number =>
  statements.filter(text =>
    text.includes('from "events" where "gameId" = $1 order by "atBatIndex"')
  ).length

const media: MediaContext = {
  ffmpegPath: 'ffmpeg',
  mediaRoot: '/tmp',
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
}

describe('GET /games/:gameId/box-score stats', function () {
  this.timeout(60000)

  let admin: Pool | undefined
  let pool: Pool | undefined
  let db: Kysely<Database> | undefined
  let base = ''
  let server: ReturnType<express.Express['listen']> | undefined

  const ask = async (): Promise<ReturnType<typeof asBoxScore>> => {
    const res = await fetch(`${base}/games/${gameId}/box-score`, {
      headers: { 'x-test-actor': String(viewer) }
    })
    expect(res.status).equals(200)
    return asBoxScore(await res.json())
  }

  before(async function () {
    attachInt8Parser()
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
    pool = new Pool({ connectionString: scratchUrl, Client: CountingClient })
    await migrateUp(pool, migrations)
    db = new Kysely<Database>({ dialect: new PostgresDialect({ pool }) })

    const now = new Date()
    await db
      .insertInto('divisions')
      .values({
        starts_on: `2026-03-01`,
        ends_on: `2026-05-31`,
        id: division,
        name: 'Fall',
        year: 2026,
        era_innings: 6
      })
      .execute()
    await db
      .insertInto('teams')
      .values([
        { id: home, name: 'Home' },
        { id: away, name: 'Away' }
      ])
      .execute()
    for (const [id, name] of [
      [batter, 'Batter Bat'],
      [pitcher, 'Pitcher Pit'],
      [reliever, 'Reliever Pen'],
      [viewer, 'Viewer View']
    ] as const) {
      await insertFixtureUsers(db, {
        id,
        legacyId: legacies.get(id)!,
        display_name: name,
        first_name: name.split(' ')[0],
        last_name: name.split(' ')[1],
        is_admin: id === viewer,
        created_at: now,
        updated_at: now
      })
    }
    await db
      .insertInto('games')
      .values({
        id: gameId,
        home_team_id: home,
        away_team_id: away,
        division_id: division,
        start_at: now,
        status: 'final'
      })
      .execute()
    await db
      .insertInto('game_player_stats')
      .values([
        {
          id: makeId('gamePlayerStats'),
          game_id: gameId,
          gumbo_id: batter,
          team_id: away,
          pa: 3,
          ab: 2,
          h: 1,
          singles: 1,
          r: 1,
          rbi: 1
        },
        {
          id: makeId('gamePlayerStats'),
          game_id: gameId,
          gumbo_id: pitcher,
          team_id: home,
          pitch_bf: 4,
          pitch_outs: 3,
          pitch_h: 1,
          pitch_k: 1
        },
        {
          id: makeId('gamePlayerStats'),
          game_id: gameId,
          gumbo_id: reliever,
          team_id: home,
          pitch_bf: 6,
          pitch_outs: 6,
          pitch_k: 2
        }
      ])
      .execute()
    // The starter pitches the first play; the reliever, who gets more outs,
    // comes in during the second.
    await db
      .insertInto('events')
      .values([
        {
          id: makeId('event'),
          gameId,
          startTime: now,
          battingTeamId: away,
          gumbo: JSON.stringify({
            about: { atBatIndex: 0, inning: 1, halfInning: 'top' },
            result: { eventType: 'single' },
            matchup: { batter: { id: batter }, pitcher: { id: pitcher } },
            playEvents: [{ index: 0, isPitch: true, player: { id: pitcher } }]
          })
        },
        {
          id: makeId('event'),
          gameId,
          startTime: now,
          battingTeamId: away,
          gumbo: JSON.stringify({
            about: { atBatIndex: 1, inning: 1, halfInning: 'top' },
            result: { eventType: 'strikeout' },
            matchup: { batter: { id: batter }, pitcher: { id: reliever } },
            playEvents: [
              {
                index: 0,
                details: { eventType: 'pitching_substitution' },
                player: { id: reliever },
                replacedPlayer: { id: pitcher }
              },
              { index: 1, isPitch: true, player: { id: reliever } }
            ]
          })
        }
      ])
      .execute()

    const app = express()
    app.use((req, _res, next) => {
      const id = req.header('x-test-actor')
      if (id != null) {
        req.actor = {
          userId: userIdOfGumbo(asUserId(id)),
          isAdmin: asUserId(id) === viewer,
          scopes: []
        }
      }
      next()
    })
    app.use('/api/v1', teamRoutes(db, media))
    app.use(errorHandler)
    server = app.listen(0)
    const address = server.address()
    base =
      typeof address === 'object' && address != null
        ? `http://127.0.0.1:${address.port}/api/v1`
        : ''
  })

  after(async function () {
    server?.close()
    if (db != null) await db.destroy()
    else if (pool != null) await pool.end()
    if (admin != null) {
      await admin.query(`drop database if exists ${scratchName}`)
      await admin.end()
    }
  })

  async function setState(
    status: 'pending' | 'built' | 'incomplete' | 'failed',
    detail: string | null = null,
    builtAt: Date | null = null
  ): Promise<void> {
    await db!
      .insertInto('game_stats_state')
      .values({
        game_id: gameId,
        requested_generation: 1,
        built_generation: status === 'pending' ? 0 : 1,
        status,
        detail,
        attempts: status === 'failed' ? 1 : 0,
        retry_at: null,
        requested_at: new Date(),
        built_at: builtAt
      })
      .onConflict(oc =>
        oc.column('game_id').doUpdateSet({
          status,
          detail,
          built_generation: status === 'pending' ? 0 : 1,
          attempts: status === 'failed' ? 1 : 0,
          built_at: builtAt
        })
      )
      .execute()
  }

  it('returns stats.status none when the game has no state row', async function () {
    await db!
      .deleteFrom('game_stats_state')
      .where('game_id', '=', gameId)
      .execute()
    const box = await ask()
    expect(box.stats).deep.equals({ status: 'none' })
  })

  it('returns pending, built, incomplete with detail, and failed', async function () {
    await setState('pending')
    expect((await ask()).stats?.status).equals('pending')

    const builtAt = new Date('2026-09-25T12:00:00.000Z')
    await setState('built', null, builtAt)
    const built = await ask()
    expect(built.stats).deep.equals({
      status: 'built',
      detail: null,
      builtAt: builtAt.toISOString()
    })

    await setState('incomplete', 'play 5: matchup.pitcher missing')
    expect((await ask()).stats).deep.equals({
      status: 'incomplete',
      detail: 'play 5: matchup.pitcher missing',
      builtAt: null
    })

    await setState('failed', 'constraint violation')
    expect((await ask()).stats).deep.equals({
      status: 'failed',
      detail: 'constraint violation',
      builtAt: null
    })
  })

  it('never marks as built the lines a build replaced while they were read', async function () {
    const hits = async (h: number): Promise<void> => {
      await db!
        .updateTable('game_player_stats')
        .set({ h })
        .where('game_id', '=', gameId)
        .where('gumbo_id', '=', batter)
        .execute()
    }
    const state = async (status: 'pending' | 'built'): Promise<void> => {
      await db!
        .updateTable('game_stats_state')
        .set({ status, detail: null })
        .where('game_id', '=', gameId)
        .execute()
    }
    const told = async (): Promise<unknown> => {
      const box = await ask()
      return [box.stats?.status, box.batting.map(({ h }) => h)]
    }
    await state('pending')
    try {
      betweenReads = async () => {
        await hits(2)
        await state('built')
      }
      // Whoever reads it asks again, and then has the build's lines as built.
      expect(await told()).deep.equals(['pending', [2]])
      expect(betweenReads, 'a build landed between the reads').equals(undefined)
      expect(await told()).deep.equals(['built', [2]])
    } finally {
      betweenReads = undefined
      await hits(1)
    }
  })

  it('batting and pitching lines match battingLines/pitchingLines of the rows', async function () {
    await setState('built', null, new Date())
    const box = await ask()
    const rows = await statRows(db!, { gameId })
    const batting = battingLines(rows)
    const pitching = pitchingLines(rows)
    expect(box.batting.map(line => line.userId)).deep.equals(
      batting.map(line => line.userId)
    )
    // The same pitchers, in the order they pitched rather than by outs.
    // A withdrawn line has no user id, so the ids sort as text.
    const byId = (a: string | null, b: string | null): number =>
      String(a).localeCompare(String(b))
    expect(box.pitching.map(line => line.userId).sort(byId)).deep.equals(
      pitching.map(line => line.userId).sort(byId)
    )
    expect(box.batting[0]).includes({
      userId: userIdOfGumbo(batter),
      h: 1,
      ab: 2,
      pa: 3
    })
    expect(box.pitching[0]).includes({
      userId: userIdOfGumbo(pitcher),
      outs: 3
    })
  })

  it('keeps numeric identity order across Base58 letter case when first appearances tie', async function () {
    const [row] = await statRows(db!, { gameId })
    const lines = battingLines(
      [33, 32, 10].map(id => ({
        ...row,
        userId: userIdOfGumbo(id),
        pa: 1,
        extra: null
      }))
    )
    expect(
      (await boxScoreOrder(db!, gameId, lines)).map(line => line.userId)
    ).deep.equals([10, 32, 33].map(userIdOfGumbo))
    const first = lines.map(line => ({
      ...line,
      firstPa: line.userId === userIdOfGumbo(33) ? 0 : 1
    }))
    expect(
      (await boxScoreOrder(db!, gameId, first)).map(line => line.userId)
    ).deep.equals([33, 10, 32].map(userIdOfGumbo))
  })

  it('lists pitchers in the order they pitched, not by outs', async function () {
    const box = await ask()
    expect(box.pitching.map(line => line.userId)).deep.equals([
      userIdOfGumbo(pitcher),
      userIdOfGumbo(reliever)
    ])
    expect(box.pitching[0]).includes({
      userId: userIdOfGumbo(pitcher),
      outs: 3
    })
    expect(box.pitching[1]).includes({
      userId: userIdOfGumbo(reliever),
      outs: 6
    })
  })

  it('has each pitcher’s LBFP, and none for one line made of two pitching rows', async function () {
    const setLbfp = async (id: number, lbfp: number): Promise<void> => {
      await db!
        .updateTable('game_player_stats')
        .set({
          extra: JSON.stringify({ ...emptyStatExtras(), pitches: 40, lbfp })
        })
        .where('game_id', '=', gameId)
        .where('gumbo_id', '=', id)
        .execute()
    }
    const pitchers = async (): Promise<unknown> =>
      (await ask()).pitching.map(line => [line.userId, line.pitches, line.lbfp])
    const merge = async (into: string | null): Promise<void> => {
      await db!
        .updateTable('users')
        .set({ merged_into: into })
        .where('id', '=', userIdOfGumbo(reliever))
        .execute()
    }
    const starter = userIdOfGumbo(pitcher)
    try {
      await setLbfp(pitcher, 38)
      expect(await pitchers()).deep.equals([
        [starter, 40, 38],
        [userIdOfGumbo(reliever), null, null]
      ])
      await setLbfp(reliever, 31)
      await merge(starter)
      expect(await pitchers()).deep.equals([[starter, 80, null]])
    } finally {
      await merge(null)
      await db!
        .updateTable('game_player_stats')
        .set({ extra: null })
        .where('game_id', '=', gameId)
        .execute()
    }
  })

  /** The order each function gives reading the plays for itself. */
  async function ownOrder(): Promise<{
    batting: string[]
    pitching: string[]
  }> {
    const rows = await statRows(db!, { gameId })
    return {
      batting: (await boxScoreOrder(db!, gameId, battingLines(rows))).map(
        line => line.userId
      ),
      pitching: (await pitchingOrder(db!, gameId, pitchingLines(rows))).map(
        line => line.userId
      )
    }
  }

  it('reads the plays once for a line without a first appearance, answering as before', async function () {
    await setState('built', null, new Date())
    const rows = await statRows(db!, { gameId })
    expect(battingLines(rows).some(line => line.firstPa == null)).equals(true)
    statements.length = 0
    const box = await ask()
    expect(statements.length).greaterThan(0)
    expect(playsReads()).equals(1)
    const own = await ownOrder()
    expect(box.batting.map(line => line.userId)).deep.equals(own.batting)
    expect(box.pitching.map(line => line.userId)).deep.equals(own.pitching)
  })

  it('reads the plays once for a built game whose lines all have first appearances', async function () {
    await db!
      .updateTable('game_player_stats')
      .set({ extra: JSON.stringify({ firstPa: 0 }) })
      .where('game_id', '=', gameId)
      .where('gumbo_id', '=', batter)
      .execute()
    try {
      const rows = await statRows(db!, { gameId })
      expect(battingLines(rows).every(line => line.firstPa != null)).equals(
        true
      )
      statements.length = 0
      const box = await ask()
      expect(playsReads()).equals(1)
      const own = await ownOrder()
      expect(box.batting.map(line => line.userId)).deep.equals(own.batting)
      expect(box.pitching.map(line => line.userId)).deep.equals(own.pitching)
      expect(box.batting[0]).includes({ userId: userIdOfGumbo(batter), pa: 3 })
    } finally {
      await db!
        .updateTable('game_player_stats')
        .set({ extra: null })
        .where('game_id', '=', gameId)
        .where('gumbo_id', '=', batter)
        .execute()
    }
  })

  it('keeps a withdrawn starter ahead of the reliever who followed', async function () {
    await db!
      .insertInto('group_requests')
      .values({
        id: 'grq_box_withdrawn',
        kind: 'playerAdd',
        sender_id: userIdOfGumbo(reliever),
        sender_scope_type: 'team',
        sender_scope_id: home,
        terms: '{}',
        status: 'declined',
        sent_at: new Date(0),
        expires_at: new Date(1)
      })
      .execute()
    await db!
      .insertInto('game_withdrawn_players')
      .values({
        game_id: gameId,
        user_id: userIdOfGumbo(pitcher),
        side: 'home',
        request_id: 'grq_box_withdrawn',
        label: 'HWKS A'
      })
      .execute()
    try {
      const box = await ask()
      expect(box.pitching.map(line => line.userId)).deep.equals([
        null,
        userIdOfGumbo(reliever)
      ])
    } finally {
      await db!
        .deleteFrom('group_requests')
        .where('id', '=', 'grq_box_withdrawn')
        .execute()
    }
  })

  it('keeps a line withdrawn under an account that has merged since', async function () {
    const closed = await insertUser(db!, {
      display_name: 'Closed Row',
      password_hash: null,
      login_enabled: false,
      is_admin: false
    })
    await db!
      .updateTable('users')
      .set({ merged_into: userIdOfGumbo(pitcher) })
      .where('id', '=', closed)
      .execute()
    await db!
      .insertInto('group_requests')
      .values({
        id: 'grq_box_merged',
        kind: 'playerAdd',
        sender_id: userIdOfGumbo(reliever),
        sender_scope_type: 'team',
        sender_scope_id: home,
        terms: '{}',
        status: 'declined',
        sent_at: new Date(0),
        expires_at: new Date(1)
      })
      .execute()
    await db!
      .insertInto('game_withdrawn_players')
      .values({
        game_id: gameId,
        user_id: closed,
        side: 'home',
        request_id: 'grq_box_merged',
        label: 'HWKS A'
      })
      .execute()
    try {
      const box = await ask()
      expect(box.pitching[0].userId).equals(null)
    } finally {
      await db!
        .deleteFrom('group_requests')
        .where('id', '=', 'grq_box_merged')
        .execute()
    }
  })

  describe('by the game’s rules', function () {
    const IPRIDE = softballGame({ homeRunLimit: 1 })
    const raw = async (): Promise<any> => {
      const res = await fetch(`${base}/games/${gameId}/box-score`, {
        headers: { 'x-test-actor': String(viewer) }
      })
      expect(res.status).equals(200)
      return await res.json()
    }

    after(async function () {
      await db
        ?.updateTable('game_player_stats')
        .set({ extra: null })
        .where('game_id', '=', gameId)
        .execute()
      await db
        ?.updateTable('games')
        .set({ locked_rules: null, locked_at: null })
        .where('id', '=', gameId)
        .execute()
      await db
        ?.deleteFrom('game_team_stats')
        .where('game_id', '=', gameId)
        .execute()
    })

    it('answers Baseball’s flags and no Team lines for a Baseball game, its lines without MBA’s counts', async function () {
      await setState('built', null, new Date())
      const body = await raw()
      expect(body.statFlags).deep.equals(BASEBALL_STAT_FLAGS)
      expect(body.teamLines).deep.equals([])
      for (const line of [...body.batting, ...body.pitching])
        for (const key of ['mbaAb', 'mbaH', 'mbaRoe'])
          expect(line).not.has.property(key)
      for (const line of body.batting) {
        expect(line).to.include({ hrx: 0 })
        expect(line.rates).not.has.property('mba')
      }
    })

    it('answers an iPride game’s flags, and its Team lines as stored', async function () {
      await db!
        .updateTable('games')
        .set({
          locked_rules: JSON.stringify(IPRIDE),
          locked_at: new Date()
        })
        .where('id', '=', gameId)
        .execute()
      await db!
        .insertInto('game_team_stats')
        .values({
          game_id: gameId,
          team_id: home,
          pitch_r: 2,
          pitch_er: 1,
          extra: JSON.stringify({ autoOuts: 0 }),
          computed_at: new Date()
        })
        .execute()
      // MBA counts the times a batter reached on an error, once each here.
      const extra = JSON.stringify({ ...emptyStatExtras(), roe: 1 })
      await db!
        .updateTable('game_player_stats')
        .set({ extra })
        .where('game_id', '=', gameId)
        .execute()
      const { batting } = await raw()
      const batters = batting.filter((line: { ab: number }) => line.ab > 0)
      expect(batters).not.deep.equals([])
      for (const line of batters)
        expect(line.rates.mba).closeTo((line.h + 1) / line.ab, 0.0006)
      const box = await ask()
      expect(box.statFlags).deep.equals(
        statFlagsOf(IPRIDE.rules, IPRIDE.homeRunLimit)
      )
      expect(box.statFlags?.illegalPitch).equals(true)
      expect(box.teamLines).deep.equals([
        { teamId: home, r: 2, er: 1, autoOuts: 0 }
      ])
    })
  })
})
