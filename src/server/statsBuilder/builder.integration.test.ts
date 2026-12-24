import { expect } from 'chai'
import {
  CompiledQuery,
  createQueryId,
  Kysely,
  PostgresDialect,
  type Selectable,
  sql
} from 'kysely'
import { after, before, beforeEach, describe, it } from 'mocha'
import { Pool } from 'pg'

import type { AdvancedBatting } from '../../common/advancedStats'
import {
  BASEBALL_GAME_RULES,
  rulesForGame
} from '../../common/gameRules/forGame'
import { PRESETS } from '../../common/gameRules/presets'
import type { GumboPlay } from '../../common/gumboPlay'
import { makeId } from '../../common/ids'
import type { PitchCall, ScoringAction } from '../../common/scoring/actions'
import { foldPlay } from '../../common/scoring/gumbo'
import { freshGame, newSetup } from '../../common/scoring/lineup'
import { nextDecision } from '../../common/scoring/rules'
import { type GameState, setupOf } from '../../common/scoring/state'
import { userIdOfGumbo } from '../../common/userId'
import { migrations } from '../../migrate/migrations'
import { migrateUp } from '../../migrate/runner'
import { testDatabaseUrl } from '../../migrate/testDatabase'
import { type GameNotices, listenToGames } from '../../test/gameNotices'
import { mintUserId } from '../../test/historicalUserIds'
import { insertFixtureUsers } from '../../test/insertFixtureUsers'
import { after as played, TEAMS } from '../../test/scoringGames'
import type { Database, GamePlayerStatsTable } from '../db/database'
import { attachInt8Parser } from '../db/int8'
import { replaceGameEvents } from '../events/eventWrite'
import { statRows } from '../stats/rows'
import {
  type AfterReadHook,
  BUILD_GAP_MS,
  buildNext,
  COUNTING,
  drain,
  earliestRetryAt,
  gameStatsLock,
  RECOUNT_BATCH,
  requestOutdated,
  requestRecounts
} from './builder'
import { requestGameStats } from './request'
import { gameStatsStatus } from './status'

const adminUrl = testDatabaseUrl
const scratchName = `teamstation_stats_bld_${Date.now()}`
const scratchUrl = adminUrl.replace(/\/[^/]*$/, `/${scratchName}`)

function paPlay(
  batter: number,
  pitcher: number,
  opts: {
    atBatIndex?: number
    eventType?: GumboPlay['result']['eventType']
    outs?: number
    awayScore?: number | null
    homeScore?: number | null
  } = {}
): GumboPlay {
  const eventType = opts.eventType ?? 'single'
  const end = ['field_out', 'sac_bunt'].includes(eventType) ? null : '1B'
  const isOut = end == null
  return {
    about: {
      atBatIndex: opts.atBatIndex ?? 0,
      inning: 1,
      halfInning: 'top'
    },
    result: {
      eventType,
      awayScore: opts.awayScore ?? 0,
      homeScore: opts.homeScore ?? 0
    },
    count: { outs: opts.outs ?? (isOut ? 1 : 0) },
    matchup: { batter: { id: batter }, pitcher: { id: pitcher } },
    runners: [
      {
        movement: { start: null, end, isOut },
        details: {
          eventType,
          runner: { id: batter }
        }
      }
    ]
  }
}

describe('statsBuilder drain', function () {
  this.timeout(60000)

  let admin: Pool
  let pool: Pool
  let db: Kysely<Database>
  const home = makeId('team')
  const away = makeId('team')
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
  const otherBatter = mint()
  let clockNow = new Date('2026-09-25T12:00:00.000Z')
  const clock = (): Date => new Date(clockNow)
  /** Past a live game's gap after its last build, so it builds again. */
  const pastGap = (): void => {
    clockNow = new Date(clockNow.getTime() + BUILD_GAP_MS)
  }

  before(async function () {
    attachInt8Parser()
    admin = new Pool({ connectionString: adminUrl })
    await admin.query('select 1')
    await admin.query(`create database ${scratchName}`)
    pool = new Pool({ connectionString: scratchUrl })
    await migrateUp(pool, migrations)
    db = new Kysely<Database>({ dialect: new PostgresDialect({ pool }) })
    const now = new Date()
    await db
      .insertInto('teams')
      .values([
        { id: home, name: 'Home', kind: 'full' },
        { id: away, name: 'Away', kind: 'full' }
      ])
      .execute()
    for (const [id, name] of [
      [batter, 'Batter'],
      [pitcher, 'Pitcher'],
      [otherBatter, 'Other']
    ] as const) {
      await insertFixtureUsers(db, {
        id,
        legacyId: legacies.get(id)!,
        display_name: name,
        created_at: now,
        updated_at: now
      })
    }
  })

  beforeEach(function () {
    clockNow = new Date('2026-09-25T12:00:00.000Z')
  })

  after(async function () {
    await db.destroy()
    await admin.query(`drop database if exists ${scratchName}`)
    await admin.end()
  })

  async function seedGame(
    plays: GumboPlay[],
    gameId = makeId('game')
  ): Promise<string> {
    await db
      .insertInto('games')
      .values({
        id: gameId,
        home_team_id: home,
        away_team_id: away,
        start_at: new Date()
      })
      .execute()
    await replaceGameEvents(db, {
      gameId,
      homeTeamId: home,
      awayTeamId: away,
      plays: plays.map(gumbo => ({ gumbo, source: 'manual' as const }))
    })
    return gameId
  }

  it('builds an owed game with lines at the injected clock', async function () {
    const gameId = await seedGame([paPlay(batter, pitcher)])
    await drain(db, clock)
    const state = await db
      .selectFrom('game_stats_state')
      .selectAll()
      .where('game_id', '=', gameId)
      .executeTakeFirstOrThrow()
    expect(state.status).equals('built')
    expect(Number(state.built_generation)).equals(
      Number(state.requested_generation)
    )
    expect(new Date(state.built_at!).toISOString()).equals(
      clockNow.toISOString()
    )
    const rows = await db
      .selectFrom('game_player_stats')
      .selectAll()
      .where('game_id', '=', gameId)
      .execute()
    expect(rows.length).equals(2)
    const bat = rows.find(row => Number(row.gumbo_id) === batter)!
    expect(bat.pa).equals(1)
    expect(bat.singles).equals(1)
    expect(bat.team_id).equals(away)
    expect(new Date(bat.computed_at).toISOString()).equals(
      clockNow.toISOString()
    )
    const pit = rows.find(row => Number(row.gumbo_id) === pitcher)!
    expect(pit.pitch_bf).equals(1)
    expect(pit.team_id).equals(home)
    // And its plate appearance, with the state it began in.
    const appearances = await db
      .selectFrom('plate_appearances')
      .selectAll()
      .where('game_id', '=', gameId)
      .execute()
    expect(appearances).to.have.length(1)
    expect(appearances[0]).deep.include({
      batting_team_id: away,
      pitching_team_id: home,
      outs_before: 0,
      on_first: false,
      singles: 1
    })
    expect(Number(appearances[0].batter_gumbo_id)).equals(batter)
    expect(Number(appearances[0].pitcher_gumbo_id)).equals(pitcher)
    // A game rebuilt with no plays keeps none.
    await db.deleteFrom('events').where('gameId', '=', gameId).execute()
    await db
      .updateTable('game_stats_state')
      .set(eb => ({ requested_generation: eb('requested_generation', '+', 1) }))
      .where('game_id', '=', gameId)
      .execute()
    pastGap()
    await drain(db, clock)
    expect(
      await db
        .selectFrom('plate_appearances')
        .select('id')
        .where('game_id', '=', gameId)
        .execute()
    ).deep.equals([])
  })

  it('persists expanded details and replaces them after an edit', async function () {
    const play = {
      ...paPlay(batter, pitcher, { eventType: 'field_error' }),
      playEvents: [{ index: 0, isPitch: true, details: { code: 'D' } }]
    }
    const gameId = await seedGame([play])
    await drain(db, clock)
    let rows = await statRows(db, { gameId })
    expect(
      rows.find(row => row.userId === userIdOfGumbo(batter))!.extra?.roe
    ).equals(1)
    expect(
      rows.find(row => row.userId === userIdOfGumbo(pitcher))!.extra?.pitches
    ).equals(1)
    await replaceGameEvents(db, {
      gameId,
      homeTeamId: home,
      awayTeamId: away,
      plays: [{ gumbo: paPlay(batter, pitcher), source: 'manual' }]
    })
    pastGap()
    await drain(db, clock)
    rows = await statRows(db, { gameId })
    expect(
      rows.find(row => row.userId === userIdOfGumbo(batter))!.extra?.roe
    ).equals(0)
    expect(
      rows.find(row => row.userId === userIdOfGumbo(pitcher))!.extra?.pitches
    ).equals(null)
    await requestGameStats(db, gameId)
    pastGap()
    await drain(db, clock)
    expect(await statRows(db, { gameId })).deep.equals(rows)
  })

  it('stores a sacrifice bunt as sh, read back through statRows', async function () {
    const gameId = await seedGame([
      paPlay(batter, pitcher, { eventType: 'sac_bunt' })
    ])
    await drain(db, clock)
    const rows = await statRows(db, { gameId })
    const bat = rows.find(row => row.userId === userIdOfGumbo(batter))!
    expect([bat.pa, bat.ab, bat.sf, bat.sh]).deep.equals([1, 0, 0, 1])
    expect(rows.find(row => row.userId === userIdOfGumbo(pitcher))!.sh).equals(
      0
    )
  })

  it('rebuilds after a second post and drops vanished players', async function () {
    const gameId = await seedGame([
      paPlay(batter, pitcher),
      paPlay(otherBatter, pitcher, { atBatIndex: 1 })
    ])
    await drain(db, clock)
    expect(
      (
        await db
          .selectFrom('game_player_stats')
          .select('gumbo_id')
          .where('game_id', '=', gameId)
          .execute()
      )
        .map(row => Number(row.gumbo_id))
        .sort((a, b) => a - b)
    ).deep.equals([batter, otherBatter, pitcher].sort((a, b) => a - b))

    await replaceGameEvents(db, {
      gameId,
      homeTeamId: home,
      awayTeamId: away,
      plays: [{ gumbo: paPlay(batter, pitcher), source: 'manual' }]
    })
    pastGap()
    await drain(db, clock)
    const ids = (
      await db
        .selectFrom('game_player_stats')
        .select('gumbo_id')
        .where('game_id', '=', gameId)
        .execute()
    ).map(row => Number(row.gumbo_id))
    expect(ids.includes(otherBatter)).equals(false)
    expect(ids.includes(batter)).equals(true)
  })

  it('keeps earlier rows when incomplete', async function () {
    const gameId = await seedGame([paPlay(batter, pitcher)])
    await drain(db, clock)
    const before = await db
      .selectFrom('game_player_stats')
      .selectAll()
      .where('game_id', '=', gameId)
      .execute()

    const bad = paPlay(batter, pitcher)
    delete (bad as { matchup?: unknown }).matchup
    await replaceGameEvents(db, {
      gameId,
      homeTeamId: home,
      awayTeamId: away,
      plays: [{ gumbo: bad, source: 'manual' }]
    })
    pastGap()
    await drain(db, clock)
    const state = await db
      .selectFrom('game_stats_state')
      .selectAll()
      .where('game_id', '=', gameId)
      .executeTakeFirstOrThrow()
    expect(state.status).equals('incomplete')
    expect(state.detail).equals('play 0: matchup.pitcher missing')
    const after = await db
      .selectFrom('game_player_stats')
      .selectAll()
      .where('game_id', '=', gameId)
      .execute()
    expect(after.map(row => row.id).sort()).deep.equals(
      before.map(row => row.id).sort()
    )
  })

  it('clears rows and builds a game with no plays', async function () {
    const gameId = await seedGame([paPlay(batter, pitcher)])
    await drain(db, clock)
    await replaceGameEvents(db, {
      gameId,
      homeTeamId: home,
      awayTeamId: away,
      plays: []
    })
    pastGap()
    await drain(db, clock)
    const state = await gameStatsStatus(db, gameId)
    expect(state.status).equals('built')
    const rows = await db
      .selectFrom('game_player_stats')
      .select('id')
      .where('game_id', '=', gameId)
      .execute()
    expect(rows).deep.equals([])
  })

  it('stays owed when a post lands during the build', async function () {
    const gameId = await seedGame([paPlay(batter, pitcher)])
    const midPost: AfterReadHook = async ({ db: trx }) => {
      await replaceGameEvents(trx, {
        gameId,
        homeTeamId: home,
        awayTeamId: away,
        plays: [{ gumbo: paPlay(otherBatter, pitcher), source: 'manual' }]
      })
    }
    await buildNext(db, clock, new Set(), midPost)
    let state = await db
      .selectFrom('game_stats_state')
      .selectAll()
      .where('game_id', '=', gameId)
      .executeTakeFirstOrThrow()
    expect(Number(state.requested_generation)).greaterThan(
      Number(state.built_generation)
    )
    // Must not advertise built over the stale play snapshot we just wrote.
    expect(state.status).equals('pending')

    pastGap()
    await drain(db, clock)
    state = await db
      .selectFrom('game_stats_state')
      .selectAll()
      .where('game_id', '=', gameId)
      .executeTakeFirstOrThrow()
    expect(state.status).equals('built')
    expect(Number(state.built_generation)).equals(
      Number(state.requested_generation)
    )
    const ids = (
      await db
        .selectFrom('game_player_stats')
        .select('gumbo_id')
        .where('game_id', '=', gameId)
        .execute()
    ).map(row => Number(row.gumbo_id))
    expect(ids.includes(otherBatter)).equals(true)
    expect(ids.includes(batter)).equals(false)
  })

  it('marks incomplete for an unknown responsiblePitcher id', async function () {
    const missing = 999_999_001
    const gameId = await seedGame([])
    await replaceGameEvents(db, {
      gameId,
      homeTeamId: home,
      awayTeamId: away,
      plays: [
        {
          gumbo: {
            about: { atBatIndex: 0, inning: 1, halfInning: 'top' },
            result: { eventType: 'single', awayScore: 1, homeScore: 0 },
            count: { outs: 0 },
            matchup: { batter: { id: batter }, pitcher: { id: pitcher } },
            runners: [
              {
                movement: { start: null, end: 'score', isOut: false },
                details: {
                  eventType: 'single',
                  runner: { id: batter },
                  responsiblePitcher: { id: missing },
                  earned: true,
                  rbi: true
                }
              }
            ]
          },
          source: 'manual'
        }
      ]
    })
    await drain(db, clock)
    const state = await db
      .selectFrom('game_stats_state')
      .selectAll()
      .where('game_id', '=', gameId)
      .executeTakeFirstOrThrow()
    expect(state.status).equals('incomplete')
    expect(state.detail).includes('is not a user')
  })

  it('knows every man a play charges, though a batter pinch-hit for at two strikes appears nowhere else (E8)', async function () {
    // Twelve visitors, three of them on the bench, and ten home players,
    // every one a user. Session ids: visitors 1-12, home 13-22.
    const visitors = Array.from({ length: 12 }, () => mint())
    const hosts = Array.from({ length: 10 }, () => mint())
    const now = new Date()
    for (const id of [...visitors, ...hosts])
      await insertFixtureUsers(db, {
        id,
        legacyId: legacies.get(id)!,
        display_name: String(id),
        created_at: now,
        updated_at: now
      })
    const guest = mint()
    await insertFixtureUsers(db, {
      id: userIdOfGumbo(guest),
      legacyId: legacies.get(guest)!,
      display_name: 'Guest'
    })
    const [v01, v02, v03, , , , , , , v10, v11, v12] = visitors
    const [starter] = hosts
    const relief = hosts[9]
    const setup = newSetup(TEAMS, {
      away: visitors.map(userId => ({
        userId: userIdOfGumbo(userId),
        gumboId: userId,
        shortName: String(userId)
      })),
      home: hosts.map(userId => ({
        userId: userIdOfGumbo(userId),
        gumboId: userId,
        shortName: String(userId)
      }))
    })
    for (const side of ['away', 'home'] as const)
      setup.sides[side].battingOrder = setup.sides[side].battingOrder.slice(
        0,
        9
      )
    const fielder = (state: GameState, position: 'SS' | 'CF' | 'P'): number =>
      setupOf(state).sides.home.defense[position]!
    const pitches = (calls: PitchCall[]): ScoringAction[] =>
      calls.map((call): ScoringAction => ({ type: 'pitch', call }))
    const sub = (player: number, replaces: number): ScoringAction => ({
      type: 'lineup',
      kind: 'substitute',
      side: hosts.includes(player) ? 'home' : 'away',
      player,
      replaces
    })
    type Step = (state: GameState) => ScoringAction[]
    const settle: Step = state =>
      nextDecision(state) === 'close'
        ? [{ type: 'gameFlow', kind: 'closePlay' }]
        : []
    const steps = (sheetPinchHitter: boolean): Step[] =>
      sheetPinchHitter
        ? [
            // Visitor 1 goes to 0-2; a persisted guest strikes out for him.
            () => [
              ...pitches(['C', 'C']),
              {
                type: 'lineup',
                kind: 'addPlayer',
                side: 'away',
                name: 'PH',
                player: guest
              }
            ],
            state => [
              sub(state.liveData.boxscore.teams.away.players.at(-1)!, v01),
              ...pitches(['C'])
            ],
            settle
          ]
        : [
            // Visitor 1 reaches on an error off the starter; relief; Visitor
            // 2 goes to 0-2 and Visitor 10 strikes out for him; Visitor 11
            // runs for Visitor 1, steals and scores on Visitor 3's single;
            // Visitor 12 walks for Visitor 4 at 1-2.
            state => [
              ...pitches(['F']),
              {
                type: 'ballInPlay',
                contact: 'swing',
                fielder: fielder(state, 'SS'),
                trajectory: 'ground_ball'
              },
              { type: 'result', eventType: 'field_error' },
              {
                type: 'fieldingPlay',
                fielders: [fielder(state, 'SS')],
                error: fielder(state, 'SS')
              }
            ],
            settle,
            state => [
              sub(relief, fielder(state, 'P')),
              ...pitches(['C', 'C']),
              sub(v10, v02)
            ],
            () => pitches(['C']),
            settle,
            () => [
              {
                type: 'lineup',
                kind: 'pinchRunner',
                side: 'away',
                base: '1B',
                player: v11
              },
              { type: 'baseRunning', kind: 'steal', runner: v11, to: '2B' }
            ],
            state => [
              ...pitches(['F']),
              {
                type: 'ballInPlay',
                contact: 'swing',
                fielder: fielder(state, 'CF'),
                trajectory: 'line_drive'
              },
              { type: 'result', eventType: 'single' },
              { type: 'runnerMovement', runner: v11, to: 'home' }
            ],
            settle,
            () => [
              ...pitches(['B', 'C', 'C']),
              sub(v12, visitors[3]),
              ...pitches(['B', 'B', 'B'])
            ],
            settle
          ]
    const build = async (
      sheetPinchHitter: boolean
    ): Promise<Map<number, Selectable<GamePlayerStatsTable>>> => {
      let state = freshGame('g1', TEAMS, setup, undefined, BASEBALL_GAME_RULES)
      const actions: ScoringAction[] = []
      for (const step of steps(sheetPinchHitter))
        for (const action of step(state)) {
          actions.push(action)
          state = played(state, action)
        }
      const stamp = { setupBefore: setupOf(state), actions }
      const gameId = await seedGame(
        state.liveData.plays.allPlays.map(play => foldPlay(state, play, stamp))
      )
      await drain(db, clock)
      const built = await db
        .selectFrom('game_stats_state')
        .selectAll()
        .where('game_id', '=', gameId)
        .executeTakeFirstOrThrow()
      expect([built.status, built.detail]).deep.equals(['built', null])
      const rows = await db
        .selectFrom('game_player_stats')
        .selectAll()
        .where('game_id', '=', gameId)
        .execute()
      return new Map(rows.map(row => [Number(row.gumbo_id), row]))
    }

    const e8 = await build(false)
    expect(e8.get(v02)).includes({ pa: 1, ab: 1, k: 1 })
    expect(e8.has(v10)).equals(false)
    expect(e8.get(v01)).includes({ pa: 1, ab: 1, r: 0, sb: 0 })
    expect(e8.get(v11)).includes({ pa: 0, r: 1, sb: 1 })
    expect(e8.get(v03)).includes({ pa: 1, h: 1, rbi: 1 })
    expect(e8.get(v12)).includes({ pa: 1, ab: 0, bb: 1 })
    expect(e8.get(starter)).includes({ pitch_bf: 1, pitch_r: 1, pitch_er: 0 })
    expect(e8.get(relief)).includes({ pitch_bf: 3, pitch_k: 1, pitch_r: 0 })

    const sheet = await build(true)
    expect(sheet.get(v01)).includes({ pa: 1, ab: 1, k: 1 })
    expect(sheet.get(starter)).includes({ pitch_bf: 1, pitch_k: 1 })
    expect(new Set(sheet.keys())).deep.equals(new Set([v01, starter]))
  })

  it('marks failed with retry_at, skips until the clock passes', async function () {
    const doomed = mint()
    await insertFixtureUsers(db, {
      id: userIdOfGumbo(doomed),
      legacyId: legacies.get(doomed)!,
      display_name: 'Doomed',
      created_at: new Date(),
      updated_at: new Date()
    })
    const gameId = await seedGame([paPlay(doomed, pitcher)])
    const other = await seedGame([paPlay(batter, pitcher)])

    const deleteDoomed: AfterReadHook = async ({
      db: trx,
      gameId: current
    }) => {
      if (current !== gameId) return
      // Delete inside the build transaction so the insert fails the FK; the
      // rollback restores the user, which is what a mid-build race looks like
      // after the failed attempt is recorded.
      await trx
        .deleteFrom('users')
        .where('id', '=', userIdOfGumbo(doomed))
        .execute()
    }
    await drain(db, clock, deleteDoomed)

    const failed = await db
      .selectFrom('game_stats_state')
      .selectAll()
      .where('game_id', '=', gameId)
      .executeTakeFirstOrThrow()
    expect(failed.status).equals('failed')
    expect(failed.attempts).equals(1)
    expect(new Date(failed.retry_at!).toISOString()).equals(
      new Date(clockNow.getTime() + 60_000).toISOString()
    )
    expect(
      (
        await db
          .selectFrom('game_stats_state')
          .select('status')
          .where('game_id', '=', other)
          .executeTakeFirstOrThrow()
      ).status
    ).equals('built')

    // Attempt 2: delay doubles to 2 minutes.
    clockNow = new Date(failed.retry_at!)
    await drain(db, clock, deleteDoomed)
    const failed2 = await db
      .selectFrom('game_stats_state')
      .selectAll()
      .where('game_id', '=', gameId)
      .executeTakeFirstOrThrow()
    expect(failed2.status).equals('failed')
    expect(failed2.attempts).equals(2)
    expect(new Date(failed2.retry_at!).toISOString()).equals(
      new Date(clockNow.getTime() + 2 * 60_000).toISOString()
    )

    // Cap: pretends we already failed six times so the next delay is 60 min.
    await sql`
      update game_stats_state
      set requested_generation = built_generation + 1,
          status = 'failed',
          attempts = 6,
          retry_at = ${clockNow}
      where game_id = ${gameId}
    `.execute(db)
    await drain(db, clock, deleteDoomed)
    const capped = await db
      .selectFrom('game_stats_state')
      .selectAll()
      .where('game_id', '=', gameId)
      .executeTakeFirstOrThrow()
    expect(capped.attempts).equals(7)
    expect(new Date(capped.retry_at!).toISOString()).equals(
      new Date(clockNow.getTime() + 60 * 60_000).toISOString()
    )

    await sql`
      update game_stats_state
      set requested_generation = built_generation + 1,
          status = 'failed',
          attempts = 1,
          retry_at = ${new Date(clockNow.getTime() + 60_000)}
      where game_id = ${gameId}
    `.execute(db)
    await drain(db, clock)
    expect(
      (
        await db
          .selectFrom('game_stats_state')
          .select('status')
          .where('game_id', '=', gameId)
          .executeTakeFirstOrThrow()
      ).status
    ).equals('failed')

    clockNow = new Date(clockNow.getTime() + 61_000)
    await drain(db, clock)
    expect(
      (
        await db
          .selectFrom('game_stats_state')
          .select('status')
          .where('game_id', '=', gameId)
          .executeTakeFirstOrThrow()
      ).status
    ).equals('built')
  })

  it('leaves a game owed, with no attempt counted, when a build loses its connection', async function () {
    const gameId = await seedGame([paPlay(batter, pitcher)])
    const failures = [
      new Error('timeout exceeded when trying to connect'),
      new Error('Connection terminated unexpectedly'),
      Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })
    ]
    for (const failure of failures) {
      const losing: AfterReadHook = async () => {
        throw failure
      }
      let thrown: unknown
      try {
        await drain(db, clock, losing)
      } catch (error) {
        thrown = error
      }
      expect(thrown).equals(failure)
      const owed = await db
        .selectFrom('game_stats_state')
        .selectAll()
        .where('game_id', '=', gameId)
        .executeTakeFirstOrThrow()
      expect(owed.status).not.equals('failed')
      expect(owed.detail).equals(null)
      expect(owed.attempts).equals(0)
      expect(owed.retry_at).equals(null)
    }
    await drain(db, clock)
    const built = await db
      .selectFrom('game_stats_state')
      .selectAll()
      .where('game_id', '=', gameId)
      .executeTakeFirstOrThrow()
    expect(built.status).equals('built')
  })

  it('does not let markFailed clobber a concurrent poke', async function () {
    const doomed = mint()
    await insertFixtureUsers(db, {
      id: userIdOfGumbo(doomed),
      legacyId: legacies.get(doomed)!,
      display_name: 'Doomed',
      created_at: new Date(),
      updated_at: new Date()
    })
    const gameId = await seedGame([paPlay(doomed, pitcher)])
    const before = await db
      .selectFrom('game_stats_state')
      .select('requested_generation')
      .where('game_id', '=', gameId)
      .executeTakeFirstOrThrow()
    const genAtStart = Number(before.requested_generation)

    // Commit a poke on a separate connection while the build txn is open, then
    // fail the build. markFailed must not overwrite the poke's pending row.
    const pokeAndFail: AfterReadHook = async () => {
      await requestGameStats(db, gameId)
      await db
        .deleteFrom('users')
        .where('id', '=', userIdOfGumbo(doomed))
        .execute()
    }
    await buildNext(db, clock, new Set(), pokeAndFail)

    const state = await db
      .selectFrom('game_stats_state')
      .selectAll()
      .where('game_id', '=', gameId)
      .executeTakeFirstOrThrow()
    expect(Number(state.requested_generation)).greaterThan(genAtStart)
    expect(state.status).equals('pending')
    expect(state.attempts).equals(0)
    expect(state.retry_at).equals(null)

    // Restore the user so a later drain can succeed.
    await insertFixtureUsers(db, {
      id: userIdOfGumbo(doomed),
      legacyId: legacies.get(doomed)!,
      display_name: 'Doomed',
      created_at: new Date(),
      updated_at: new Date()
    })
    await drain(db, clock)
    expect(
      (
        await db
          .selectFrom('game_stats_state')
          .select('status')
          .where('game_id', '=', gameId)
          .executeTakeFirstOrThrow()
      ).status
    ).equals('built')
  })

  it('stops between games when shutdown is requested', async function () {
    const first = await seedGame([paPlay(batter, pitcher)])
    await seedGame([paPlay(otherBatter, pitcher)])
    let built = 0
    await drain(
      db,
      clock,
      async () => {
        built++
      },
      () => built >= 1
    )
    expect(
      (
        await db
          .selectFrom('game_stats_state')
          .select('status')
          .where('game_id', '=', first)
          .executeTakeFirstOrThrow()
      ).status
    ).equals('built')
    expect(
      (
        await db
          .selectFrom('game_stats_state')
          .select('status')
          .where('status', '=', 'pending')
          .execute()
      ).length
    ).greaterThan(0)
  })

  it('skips a game held by another advisory lock and builds others', async function () {
    const locked = await seedGame([paPlay(batter, pitcher)])
    const free = await seedGame([paPlay(otherBatter, pitcher)])

    const holder = await pool.connect()
    try {
      await holder.query('begin')
      await holder.query(`select pg_advisory_xact_lock(hashtext($1))`, [
        `game_stats:${locked}`
      ])
      await drain(db, clock)
      expect(
        (
          await db
            .selectFrom('game_stats_state')
            .select('status')
            .where('game_id', '=', locked)
            .executeTakeFirstOrThrow()
        ).status
      ).equals('pending')
      expect(
        (
          await db
            .selectFrom('game_stats_state')
            .select('status')
            .where('game_id', '=', free)
            .executeTakeFirstOrThrow()
        ).status
      ).equals('built')
    } finally {
      await holder.query('rollback')
      holder.release()
    }

    await drain(db, clock)
    expect(
      (
        await db
          .selectFrom('game_stats_state')
          .select('status')
          .where('game_id', '=', locked)
          .executeTakeFirstOrThrow()
      ).status
    ).equals('built')
  })

  /** A game in progress, built once at the clock, and the gens built since. */
  async function builtLiveGame(plays: GumboPlay[]): Promise<{
    gameId: string
    builds: number[]
    count: AfterReadHook
  }> {
    const gameId = await seedGame(plays)
    await db
      .updateTable('games')
      .set({ status: 'inProgress' })
      .where('id', '=', gameId)
      .execute()
    const builds: number[] = []
    const count: AfterReadHook = async ({ gameId: current, gen }) => {
      if (current === gameId) builds.push(gen)
    }
    await drain(db, clock, count)
    expect(builds).deep.equals([1])
    return { gameId, builds, count }
  }

  async function stateOf(
    gameId: string
  ): Promise<Selectable<Database['game_stats_state']>> {
    return await db
      .selectFrom('game_stats_state')
      .selectAll()
      .where('game_id', '=', gameId)
      .executeTakeFirstOrThrow()
  }

  it("builds a live game once for five requests within 3 s of a build that has just begun, at the gap's end, at the last generation", async function () {
    const began = clockNow.getTime()
    const plays = [paPlay(batter, pitcher)]
    const { gameId, builds, count } = await builtLiveGame(plays)

    // Five posts, each a new plate appearance, while that build's gap runs.
    for (let post = 1; post <= 5; post++) {
      clockNow = new Date(began + post * 500)
      plays.push(
        paPlay(post % 2 === 0 ? batter : otherBatter, pitcher, {
          atBatIndex: post
        })
      )
      await replaceGameEvents(db, {
        gameId,
        homeTeamId: home,
        awayTeamId: away,
        plays: plays.map(gumbo => ({ gumbo, source: 'manual' as const }))
      })
      await drain(db, clock, count)
    }
    expect(builds).deep.equals([1])
    let state = await stateOf(gameId)
    expect(Number(state.requested_generation)).equals(6)
    expect(Number(state.built_generation)).equals(1)
    expect(state.status).equals('pending')
    expect(await earliestRetryAt(db, clock)).deep.equals(
      new Date(began + BUILD_GAP_MS)
    )

    clockNow = new Date(began + BUILD_GAP_MS - 1)
    await drain(db, clock, count)
    expect(builds).deep.equals([1])

    clockNow = new Date(began + BUILD_GAP_MS)
    await drain(db, clock, count)
    expect(builds).deep.equals([1, 6])
    state = await stateOf(gameId)
    expect(Number(state.built_generation)).equals(6)
    expect(state.status).equals('built')
    expect(new Date(state.built_at!).toISOString()).equals(
      clockNow.toISOString()
    )
    const rows = await db
      .selectFrom('game_player_stats')
      .select(['gumbo_id', 'pa', 'pitch_bf'])
      .where('game_id', '=', gameId)
      .execute()
    const lines = new Map(rows.map(row => [Number(row.gumbo_id), row]))
    expect(lines.get(batter)?.pa).equals(3)
    expect(lines.get(otherBatter)?.pa).equals(3)
    expect(lines.get(pitcher)?.pitch_bf).equals(6)
    expect(await earliestRetryAt(db, clock)).equals(null)
  })

  it('builds a live game at once on a request after a 3 s quiet period', async function () {
    const began = clockNow.getTime()
    const { gameId, builds, count } = await builtLiveGame([
      paPlay(batter, pitcher)
    ])
    clockNow = new Date(began + BUILD_GAP_MS + 2000)
    await requestGameStats(db, gameId)
    expect(await earliestRetryAt(db, clock)).equals(null)
    await drain(db, clock, count)
    expect(builds).deep.equals([1, 2])
    const state = await stateOf(gameId)
    expect(state.status).equals('built')
    expect(new Date(state.built_at!).toISOString()).equals(
      clockNow.toISOString()
    )
  })

  it('builds a final game at once, whatever the gap', async function () {
    const began = clockNow.getTime()
    const { gameId, builds, count } = await builtLiveGame([
      paPlay(batter, pitcher)
    ])
    clockNow = new Date(began + 500)
    await db
      .updateTable('games')
      .set({ status: 'final' })
      .where('id', '=', gameId)
      .execute()
    await requestGameStats(db, gameId)
    expect(await earliestRetryAt(db, clock)).equals(null)
    await drain(db, clock, count)
    expect(builds).deep.equals([1, 2])
    expect((await stateOf(gameId)).status).equals('built')
  })

  describe('tells the game’s viewers to read its box score', function () {
    const built = (gameId: string): unknown => ({
      game: gameId,
      kind: 'boxScore'
    })
    let notices: GameNotices
    /** The rows another connection reads as each build is announced. */
    let rowsWhenHeard: Array<Promise<number>> = []

    before(async function () {
      notices = await listenToGames(scratchUrl, notice => {
        if (notice.kind !== 'boxScore') return
        rowsWhenHeard.push(
          db
            .selectFrom('game_player_stats')
            .select('id')
            .where('game_id', '=', notice.game)
            .execute()
            .then(rows => rows.length)
        )
      })
    })

    after(async function () {
      await notices.close()
    })

    beforeEach(async function () {
      // What other tests left owed is built before anything is counted.
      await drain(db, clock)
      await notices.take('')
      rowsWhenHeard = []
    })

    const post = async (
      gameId: string,
      plays: GumboPlay[],
      source = db
    ): Promise<void> => {
      await replaceGameEvents(source, {
        gameId,
        homeTeamId: home,
        awayTeamId: away,
        plays: plays.map(gumbo => ({ gumbo, source: 'manual' as const }))
      })
    }
    /** The box score notices of a game since they were last taken. */
    const announced = async (gameId: string): Promise<unknown[]> =>
      (await notices.take(gameId)).filter(({ kind }) => kind === 'boxScore')

    it('once a build, whose rows can then be read: built, incomplete, and built with no plays', async function () {
      const gameId = await seedGame([paPlay(batter, pitcher)])
      expect(await announced(gameId)).deep.equals([])
      await drain(db, clock)
      expect(await announced(gameId)).deep.equals([built(gameId)])
      expect(await Promise.all(rowsWhenHeard)).deep.equals([2])

      const unknown = paPlay(batter, pitcher)
      unknown.runners = [
        {
          movement: { start: null, end: 'score', isOut: false },
          details: {
            eventType: 'single',
            runner: { id: batter },
            responsiblePitcher: { id: 999_999_001 },
            earned: true,
            rbi: true
          }
        }
      ]
      await post(gameId, [unknown])
      pastGap()
      await drain(db, clock)
      expect((await stateOf(gameId)).status).equals('incomplete')
      expect(await announced(gameId)).deep.equals([built(gameId)])

      await post(gameId, [])
      pastGap()
      await drain(db, clock)
      expect((await stateOf(gameId)).status).equals('built')
      expect(await announced(gameId)).deep.equals([built(gameId)])
      expect(await Promise.all(rowsWhenHeard)).deep.equals([2, 2, 0])

      // Nothing owed: nothing said.
      pastGap()
      await drain(db, clock)
      expect(await announced(gameId)).deep.equals([])
    })

    it('once at the first build and once at the gap’s end, for five posts in one gap', async function () {
      const began = clockNow.getTime()
      const plays = [paPlay(batter, pitcher)]
      const { gameId } = await builtLiveGame(plays)
      expect(await announced(gameId)).deep.equals([built(gameId)])
      for (let play = 1; play <= 5; play++) {
        clockNow = new Date(began + play * 500)
        plays.push(paPlay(otherBatter, pitcher, { atBatIndex: play }))
        await post(gameId, plays)
        await drain(db, clock)
      }
      expect(await announced(gameId)).deep.equals([])
      clockNow = new Date(began + BUILD_GAP_MS)
      await drain(db, clock)
      expect(await announced(gameId)).deep.equals([built(gameId)])
    })

    it('for a build a post landed during, and again for that post’s', async function () {
      const gameId = await seedGame([paPlay(batter, pitcher)])
      const landing: AfterReadHook = async ({ db: trx }) => {
        await post(gameId, [paPlay(otherBatter, pitcher)], trx)
      }
      await buildNext(db, clock, new Set(), landing)
      expect((await stateOf(gameId)).status).equals('pending')
      expect(await announced(gameId)).deep.equals([built(gameId)])
      pastGap()
      await drain(db, clock)
      expect((await stateOf(gameId)).status).equals('built')
      expect(await announced(gameId)).deep.equals([built(gameId)])
    })

    it('not for a build that throws, loses its connection or is skipped', async function () {
      const gameId = await seedGame([paPlay(batter, pitcher)])
      const lost = new Error('Connection terminated unexpectedly')
      let thrown: unknown
      try {
        await drain(db, clock, async () => {
          throw lost
        })
      } catch (error) {
        thrown = error
      }
      expect(thrown).equals(lost)
      expect(await announced(gameId)).deep.equals([])

      const holder = await pool.connect()
      try {
        await holder.query('begin')
        await holder.query('select pg_advisory_xact_lock(hashtext($1))', [
          gameStatsLock(gameId)
        ])
        expect(await buildNext(db, clock)).deep.equals({
          kind: 'skipped',
          gameId
        })
      } finally {
        await holder.query('rollback')
        holder.release()
      }
      expect(await announced(gameId)).deep.equals([])

      await drain(db, clock, async () => {
        throw new Error('always')
      })
      expect((await stateOf(gameId)).status).equals('failed')
      expect(await announced(gameId)).deep.equals([])

      // The retry that builds it says so.
      clockNow = new Date(clockNow.getTime() + 60_000)
      await drain(db, clock)
      expect((await stateOf(gameId)).status).equals('built')
      expect(await announced(gameId)).deep.equals([built(gameId)])
    })

    it('once for each stored game counted again', async function () {
      const ids: string[] = []
      for (let i = 0; i < 3; i++)
        ids.push(await seedGame([paPlay(batter, pitcher)]))
      await drain(db, clock)
      for (const id of ids) expect(await announced(id)).deep.equals([built(id)])
      await db
        .updateTable('game_stats_state')
        .set({ counting: 0 })
        .where('game_id', 'in', ids)
        .execute()
      pastGap()
      await drain(db, clock)
      for (const id of ids) expect(await announced(id)).deep.equals([built(id)])
    })
  })

  it('leaves the generation owed when a build after the gap fails', async function () {
    const doomed = mint()
    await insertFixtureUsers(db, {
      id: userIdOfGumbo(doomed),
      legacyId: legacies.get(doomed)!,
      display_name: 'Doomed',
      created_at: new Date(),
      updated_at: new Date()
    })
    const began = clockNow.getTime()
    const { gameId, builds, count } = await builtLiveGame([
      paPlay(batter, pitcher)
    ])
    const deleteDoomed: AfterReadHook = async args => {
      await count(args)
      if (args.gameId !== gameId) return
      await args.db
        .deleteFrom('users')
        .where('id', '=', userIdOfGumbo(doomed))
        .execute()
    }
    clockNow = new Date(began + 1000)
    await replaceGameEvents(db, {
      gameId,
      homeTeamId: home,
      awayTeamId: away,
      plays: [
        paPlay(batter, pitcher),
        paPlay(doomed, pitcher, { atBatIndex: 1 })
      ].map(gumbo => ({ gumbo, source: 'manual' as const }))
    })
    await drain(db, clock, deleteDoomed)
    expect(builds).deep.equals([1])

    clockNow = new Date(began + BUILD_GAP_MS)
    await drain(db, clock, deleteDoomed)
    expect(builds).deep.equals([1, 2])
    const failed = await stateOf(gameId)
    expect(failed.status).equals('failed')
    expect(Number(failed.requested_generation)).equals(2)
    expect(Number(failed.built_generation)).equals(1)
    expect(new Date(failed.built_at!).getTime()).equals(began)
    const retryAt = new Date(clockNow.getTime() + 60_000)
    expect(new Date(failed.retry_at!).toISOString()).equals(
      retryAt.toISOString()
    )
    expect(await earliestRetryAt(db, clock)).deep.equals(retryAt)

    clockNow = retryAt
    await drain(db, clock, count)
    expect(builds).deep.equals([1, 2, 2])
    const built = await stateOf(gameId)
    expect(built.status).equals('built')
    expect(Number(built.built_generation)).equals(2)
  })

  it('gameStatsStatus returns each status and none', async function () {
    expect(await gameStatsStatus(db, makeId('game'))).deep.equals({
      status: 'none'
    })
    const gameId = await seedGame([paPlay(batter, pitcher)])
    expect((await gameStatsStatus(db, gameId)).status).equals('pending')
    await drain(db, clock)
    const built = await gameStatsStatus(db, gameId)
    expect(built.status).equals('built')
    if (built.status === 'none') throw new Error('unreachable')
    expect(built.builtAt != null).equals(true)

    await db
      .updateTable('game_stats_state')
      .set({ status: 'incomplete', detail: 'play 1: missing' })
      .where('game_id', '=', gameId)
      .execute()
    expect(await gameStatsStatus(db, gameId)).deep.equals({
      status: 'incomplete',
      detail: 'play 1: missing',
      builtAt: built.builtAt
    })

    await db
      .updateTable('game_stats_state')
      .set({ status: 'failed', detail: 'boom' })
      .where('game_id', '=', gameId)
      .execute()
    const failed = await gameStatsStatus(db, gameId)
    expect(failed.status).equals('failed')
    if (failed.status === 'none') throw new Error('unreachable')
    expect(failed.detail).equals('boom')
  })

  describe('stored games counted another way', function () {
    /** A post's request is dated by the database, so these builds are too. */
    const wall = (): Date => new Date()

    beforeEach(async function () {
      // Every game before these is another test's.
      await db.deleteFrom('game_stats_state').execute()
    })

    /** Final games, so that none waits out the gap after its last build. */
    async function finals(
      count: number,
      plays = [paPlay(batter, pitcher)]
    ): Promise<string[]> {
      const ids: string[] = []
      for (let i = 0; i < count; i++) ids.push(await seedGame(plays))
      await db
        .updateTable('games')
        .set({ status: 'final' })
        .where('id', 'in', ids)
        .execute()
      return ids
    }
    /** Games as an older builder left them: built once, by no counting. */
    async function olderGames(count: number): Promise<string[]> {
      const ids = await finals(count)
      await db
        .updateTable('game_stats_state')
        .set({
          status: 'built',
          built_generation: 1,
          built_at: new Date(Date.now() - 3600000)
        })
        .where('game_id', 'in', ids)
        .execute()
      return ids
    }
    /** What a drain built, in order, and what its hook does at each build. */
    function watched(
      each: (built: number, gameId: string) => Promise<void> = async () =>
        undefined
    ): { built: string[]; hook: AfterReadHook } {
      const built: string[] = []
      return {
        built,
        hook: async ({ gameId }) => {
          built.push(gameId)
          await each(built.length, gameId)
        }
      }
    }
    const owed = async (): Promise<string[]> =>
      (
        await db
          .selectFrom('game_stats_state')
          .select('game_id')
          .whereRef('requested_generation', '>', 'built_generation')
          .execute()
      ).map(row => row.game_id)
    const current = async (ids: string[]): Promise<number> =>
      (
        await db
          .selectFrom('game_stats_state')
          .select('game_id')
          .where('game_id', 'in', ids)
          .where('status', '=', 'built')
          .where('counting', '=', COUNTING)
          .whereRef('counted_generation', '=', 'built_generation')
          .execute()
      ).length
    /** Another builder's hold on a game, until it is let go. */
    async function hold(gameId: string): Promise<() => Promise<void>> {
      const holder = await pool.connect()
      await holder.query('begin')
      await holder.query('select pg_advisory_xact_lock(hashtext($1))', [
        gameStatsLock(gameId)
      ])
      return async () => {
        await holder.query('rollback')
        holder.release()
      }
    }

    it('stores the counts and LBFP, and what they were counted by', async function () {
      const [gameId] = await finals(1, [
        {
          ...paPlay(batter, pitcher),
          playEvents: [
            { index: 0, isPitch: true, details: { code: 'B' } },
            {
              index: 1,
              isPitch: true,
              details: { code: 'D' },
              hitData: { trajectory: 'line_drive', location: '8' }
            }
          ]
        }
      ])
      await drain(db, wall)
      const rows = await statRows(db, { gameId, advanced: 'both' })
      const of = (id: number): (typeof rows)[number] =>
        rows.find(row => row.gumboId === id)!
      expect(of(batter).advancedBatting).deep.include({
        ps: 2,
        qab: 1,
        ld: 1,
        hhb: 1
      })
      expect(of(pitcher).advancedPitching).deep.include({
        ipPitches: 2,
        pitchedBf: 1
      })
      expect(of(pitcher).extra?.lbfp).equals(1)
      const state = await stateOf(gameId)
      expect(state.counting).equals(COUNTING)
      expect(Number(state.counted_generation)).equals(1)
      // No ball had a reading, so no speed decided anything.
      expect(state.hard_hit_mph).equals(null)
    })

    it('counts them all in one drain, a batch at a time', async function () {
      const ids = await olderGames(60)
      let most = 0
      const { built, hook } = watched(async () => {
        most = Math.max(most, (await owed()).length)
      })
      await drain(db, wall, hook)
      expect(most).equals(RECOUNT_BATCH)
      expect([...built].sort()).deep.equals([...ids].sort())
      expect(await current(ids)).equals(60)
      // Each keeps its lines, and is asked for once.
      expect(await statRows(db, { gameId: ids[0] })).to.have.length(2)
      await drain(db, wall, hook)
      expect(built).to.have.length(60)
    })

    it('builds an owed game before any, and one posted during a batch when it ends', async function () {
      const ids = await olderGames(30)
      const [owedFirst] = await finals(1)
      let posted = ''
      const { built, hook } = watched(async count => {
        if (count === 3) posted = (await finals(1))[0]
      })
      await drain(db, wall, hook)
      expect(built[0]).equals(owedFirst)
      expect(built.indexOf(posted)).equals(1 + RECOUNT_BATCH)
      expect(built).to.have.length(32)
      expect(await current([...ids, owedFirst, posted])).equals(32)
    })

    it('counts the rest past one that throws, a live one in its gap and one held elsewhere', async function () {
      const ids = await olderGames(30)
      const [throws, live, held] = await finals(3)
      await db
        .updateTable('games')
        .set({ status: 'inProgress' })
        .where('id', '=', live)
        .execute()
      await db
        .updateTable('game_stats_state')
        .set({ built_at: new Date(Date.now() + 60000) })
        .where('game_id', '=', live)
        .execute()
      const release = await hold(held)
      const { built, hook } = watched(async (_, gameId) => {
        if (gameId === throws) throw new Error('always')
      })
      try {
        await drain(db, wall, hook)
        expect(await current(ids)).equals(30)
        // Tried once: its own retry comes later.
        expect(built.filter(id => id === throws)).to.have.length(1)
        expect((await stateOf(throws)).status).equals('failed')
        expect((await owed()).sort()).deep.equals([throws, live, held].sort())
      } finally {
        await release()
      }
    })

    it('builds a game let go during the second batch before the last of them', async function () {
      const ids = await olderGames(60)
      const [held] = await finals(1)
      const release = await hold(held)
      const { built, hook } = watched(async count => {
        if (count !== 30) return
        await release()
        await requestGameStats(db, held)
      })
      await drain(db, wall, hook)
      const at = built.indexOf(held)
      expect(at).greaterThan(29)
      expect(at - 30).at.most(RECOUNT_BATCH)
      expect(at).lessThan(60)
      expect(built).to.have.length(61)
      expect(await current([...ids, held])).equals(61)
    })

    it('counts again a game an older builder built after it', async function () {
      const [gameId] = await finals(1)
      await drain(db, wall)
      expect(await current([gameId])).equals(1)
      // The older builder writes the generation and none of the new columns.
      await db
        .updateTable('game_stats_state')
        .set({ requested_generation: 2, built_generation: 2 })
        .where('game_id', '=', gameId)
        .execute()
      const { built, hook } = watched()
      await drain(db, wall, hook)
      expect(built).deep.equals([gameId])
      expect(Number((await stateOf(gameId)).counted_generation)).equals(3)
    })

    it('leaves a game another process is writing for the next time', async function () {
      const [busy, free] = await olderGames(2)
      const holder = await pool.connect()
      try {
        await holder.query('begin')
        await holder.query(
          'select 1 from game_stats_state where game_id = $1 for update',
          [busy]
        )
        expect(await requestOutdated(db, wall, true)).equals(1)
        expect(await owed()).deep.equals([free])
      } finally {
        await holder.query('rollback')
        holder.release()
      }
      expect(await requestOutdated(db, wall, true)).equals(1)
      expect(await requestOutdated(db, wall, true)).equals(0)
    })

    /** A division of its own, at the default hard-hit speed. */
    async function makeDivision(): Promise<string> {
      const id = makeId('division')
      await db
        .insertInto('divisions')
        .values({
          id,
          name: 'Demo Division',
          year: 2026,
          starts_on: '2026-03-01',
          ends_on: '2026-05-31'
        })
        .execute()
      return id
    }
    const moveTo = async (divisionId: string, ids: string[]): Promise<void> => {
      await db
        .updateTable('games')
        .set({ division_id: divisionId })
        .where('id', 'in', ids)
        .execute()
    }
    /** A drain told that a division's speed may have changed. */
    const drainSpeeds = async (hook?: AfterReadHook): Promise<void> => {
      await drain(db, wall, hook, undefined, true)
    }
    const speedOf = async (
      divisionId: string,
      mph: number | null
    ): Promise<void> => {
      await db
        .updateTable('divisions')
        .set({ hard_hit_mph: mph })
        .where('id', '=', divisionId)
        .execute()
    }
    /** A ground ball to short that a radar read at 55 mph: hard by speed alone. */
    const readGrounder = (): GumboPlay => ({
      ...paPlay(batter, pitcher, { eventType: 'field_out' }),
      playEvents: [
        {
          index: 0,
          isPitch: true,
          details: { code: 'X' },
          hitData: {
            trajectory: 'ground_ball',
            location: '6',
            launchSpeed: 55
          }
        }
      ]
    })

    it('counts a radar-read game again when its division’s speed changes, whatever state it is in', async function () {
      const divisionId = await makeDivision()
      const grounder = readGrounder()
      const [read, unread] = [
        ...(await finals(1, [grounder])),
        ...(await finals(1))
      ]
      await moveTo(divisionId, [read, unread])
      const setSpeed = async (mph: number | null): Promise<string[]> => {
        await speedOf(divisionId, mph)
        const { built, hook } = watched()
        // Every radar-read game is looked at, so only a drain told to does.
        await drain(db, wall, hook)
        expect(built).deep.equals([])
        await drainSpeeds(hook)
        // Asked for once, however often the builder looks.
        await drainSpeeds(hook)
        return built
      }
      const post = async (plays: GumboPlay[]): Promise<void> => {
        await replaceGameEvents(db, {
          gameId: read,
          homeTeamId: home,
          awayTeamId: away,
          plays: plays.map(gumbo => ({ gumbo, source: 'manual' as const }))
        })
        await drain(db, wall)
      }
      const hhb = async (): Promise<number | undefined> =>
        (
          (await statRows(db, { gameId: read, advanced: 'batting' })).find(
            row => row.gumboId === batter
          )?.advancedBatting as AdvancedBatting | undefined
        )?.hhb
      await drain(db, wall)
      expect((await stateOf(read)).hard_hit_mph).equals(50)
      expect(await hhb()).equals(1)
      // Only the game with a reading; and nothing for the speed it has.
      expect(await setSpeed(60)).deep.equals([read])
      expect(await hhb()).equals(0)
      expect((await stateOf(read)).hard_hit_mph).equals(60)
      expect(await setSpeed(60)).deep.equals([])
      expect(await setSpeed(null)).deep.equals([read])
      expect(await hhb()).equals(1)

      // One that no longer adds up is asked for once too, and says so.
      const broken: GumboPlay = { ...grounder, matchup: undefined }
      await post([broken])
      expect((await stateOf(read)).status).equals('incomplete')
      expect(await setSpeed(60)).deep.equals([read])
      expect(await stateOf(read)).deep.include({
        status: 'incomplete',
        hard_hit_mph: 60,
        counting: COUNTING
      })

      // With no plays there is no reading left to judge.
      await post([])
      expect(await stateOf(read)).deep.include({
        status: 'built',
        hard_hit_mph: null,
        counting: COUNTING
      })
      expect(await setSpeed(75)).deep.equals([])
    })

    it('counts by the speed a game’s division has now: one changed during a build, or another division’s', async function () {
      const [first, second] = [await makeDivision(), await makeDivision()]
      const [moving, other] = await finals(2, [readGrounder()])
      await moveTo(first, [moving])
      await moveTo(second, [other])
      const advancedOf = async (
        gameId: string,
        id: number
      ): Promise<{ batting: unknown; pitching: unknown }> => {
        const row = (await statRows(db, { gameId, advanced: 'both' })).find(
          row => row.gumboId === id
        )
        return {
          batting: row?.advancedBatting,
          pitching: row?.advancedPitching
        }
      }
      // Changed once the first build has read its plays and its speed.
      const during = watched(async (_, gameId) => {
        if (gameId === moving) await speedOf(first, 60)
      })
      await drainSpeeds(during.hook)
      expect(during.built.filter(id => id === moving)).length(2)
      expect(during.built.filter(id => id === other)).length(1)
      expect((await stateOf(moving)).hard_hit_mph).equals(60)
      // The ball is hard by no speed of 60, so what follows it goes too.
      expect(await advancedOf(moving, batter)).nested.include({
        'batting.hhb': 0,
        'batting.qab': 0
      })
      expect(await advancedOf(moving, pitcher)).nested.include({
        'pitching.hhb': 0,
        'pitching.hardKnown': 1
      })
      expect(await advancedOf(other, batter)).nested.include({
        'batting.hhb': 1,
        'batting.qab': 1
      })

      await moveTo(second, [moving])
      const { built, hook } = watched()
      await drainSpeeds(hook)
      expect(built).deep.equals([moving])
      expect(await advancedOf(moving, batter)).nested.include({
        'batting.hhb': 1,
        'batting.qab': 1
      })
      expect(await advancedOf(moving, pitcher)).nested.include({
        'pitching.hhb': 1,
        'pitching.hardKnown': 1
      })
    })

    it('finds what to count again by its two indexes, over 5,000 counted games', async function () {
      const [model] = await finals(1)
      await drain(db, wall)
      const texts: Array<{ sql: string; parameters: readonly unknown[] }> = []
      const undone = new Error('undone')
      const run = db.transaction().execute(async trx => {
        await sql`
          insert into games
          select copy.* from games, generate_series(1, 5000) n,
            jsonb_populate_record(
              games, jsonb_build_object('id', 'gam_recount' || n)
            ) copy
          where games.id = ${model}
        `.execute(trx)
        await sql`
          insert into game_stats_state
          select copy.* from game_stats_state state, generate_series(1, 5000) n,
            jsonb_populate_record(
              state,
              jsonb_build_object(
                'game_id', 'gam_recount' || n,
                'hard_hit_mph', case when n <= 100 then 50 end
              )
            ) copy
          where state.game_id = ${model}
        `.execute(trx)
        await sql`analyze games, game_stats_state, divisions`.execute(trx)
        const spied = trx.withPlugin({
          transformQuery: ({ node }) => {
            const { sql, parameters } = trx
              .getExecutor()
              .compileQuery(node, createQueryId())
            texts.push({ sql, parameters })
            return node
          },
          transformResult: async ({ result }) => result
        })
        // Without `speeds`, the games a radar read are not looked at.
        expect(await requestOutdated(spied, wall, false)).equals(0)
        expect(texts).length(1)
        texts.length = 0
        expect(await requestOutdated(spied, wall, true)).equals(0)
        const plans: string[] = []
        for (const { sql, parameters } of texts) {
          const { rows } = await trx.executeQuery<Record<string, string>>(
            CompiledQuery.raw(`explain ${sql}`, [...parameters])
          )
          plans.push(rows.map(row => row['QUERY PLAN']).join('\n'))
        }
        expect(plans).length(2)
        expect(plans[0]).includes('game_stats_state_counting')
        expect(plans[1]).includes('game_stats_state_hard_hit')
        throw undone
      })
      const outcome: unknown = await run.catch((error: unknown) => error)
      if (outcome !== undone) throw outcome
    })
  })

  describe('by the game’s locked rules', function () {
    const IPRIDE = rulesForGame({
      homeRules: { presetId: 'ipride.C', rules: PRESETS['ipride.C'].rules },
      awayRules: { presetId: 'ipride.C', rules: PRESETS['ipride.C'].rules }
    })
    /** A two-strike foul that struck the batter out, as the engine stores it. */
    const foulOut = (atBatIndex = 0): GumboPlay =>
      ({
        about: { atBatIndex, inning: 1, halfInning: 'top' },
        result: { eventType: 'strikeout', awayScore: 0, homeScore: 0 },
        count: { outs: atBatIndex + 1 },
        matchup: { batter: { id: batter }, pitcher: { id: pitcher } },
        runners: [
          {
            movement: { start: null, end: null, isOut: true },
            details: { eventType: 'strikeout', runner: { id: batter } }
          }
        ],
        teamStation: { detail: { foulOut: true } }
      }) as unknown as GumboPlay
    /** A home run over the limit with none out: the batter's out, and two the limit added. */
    const overLimit = (): GumboPlay =>
      ({
        about: { atBatIndex: 0, inning: 1, halfInning: 'top' },
        result: { eventType: 'ts_hr_over_limit', awayScore: 0, homeScore: 0 },
        count: { outs: 3 },
        matchup: { batter: { id: otherBatter }, pitcher: { id: pitcher } },
        runners: [
          {
            movement: { start: null, end: null, isOut: true },
            details: {
              eventType: 'ts_hr_over_limit',
              runner: { id: otherBatter }
            }
          }
        ],
        teamStation: {
          detail: { halfEndedBy: 'homeRunLimit', outsAdded: 2 }
        }
      }) as unknown as GumboPlay
    /** The batter singles and a runner scores from third, charged to the team. */
    const teamRun = (): GumboPlay =>
      ({
        about: { atBatIndex: 0, inning: 1, halfInning: 'top' },
        result: { eventType: 'single', awayScore: 1, homeScore: 0 },
        count: { outs: 0 },
        matchup: { batter: { id: otherBatter }, pitcher: { id: pitcher } },
        runners: [
          {
            movement: { start: '3B', end: 'score', isOut: false },
            details: {
              eventType: 'single',
              runner: { id: batter },
              earned: true,
              rbi: true,
              responsiblePitcher: null,
              chargedToTeam: true
            }
          },
          {
            movement: { start: null, end: '1B', isOut: false },
            details: { eventType: 'single', runner: { id: otherBatter } }
          }
        ]
      }) as unknown as GumboPlay

    async function lock(gameId: string, rules: unknown): Promise<void> {
      await db
        .updateTable('games')
        .set({ locked_rules: JSON.stringify(rules), locked_at: new Date() })
        .where('id', '=', gameId)
        .execute()
    }
    async function row(
      gameId: string,
      gumboId: number
    ): Promise<Selectable<GamePlayerStatsTable>> {
      return await db
        .selectFrom('game_player_stats')
        .selectAll()
        .where('game_id', '=', gameId)
        .where('gumbo_id', '=', gumboId)
        .executeTakeFirstOrThrow()
    }
    async function generations(
      gameId: string
    ): Promise<{ requested: number; built: number; status: string }> {
      const state = await db
        .selectFrom('game_stats_state')
        .selectAll()
        .where('game_id', '=', gameId)
        .executeTakeFirstOrThrow()
      return {
        requested: Number(state.requested_generation),
        built: Number(state.built_generation),
        status: state.status
      }
    }
    async function listed(gameId: string): Promise<boolean> {
      return (
        (await db
          .selectFrom('game_stats_recount')
          .select('game_id')
          .where('game_id', '=', gameId)
          .executeTakeFirst()) != null
      )
    }
    async function list(gameId: string): Promise<void> {
      await db
        .insertInto('game_stats_recount')
        .values({ game_id: gameId })
        .execute()
    }

    it('counts a foul-out as a strikeout and an over-limit play’s added outs as nobody’s, under iPride', async function () {
      const struck = await seedGame([foulOut()])
      const over = await seedGame([overLimit()])
      await lock(struck, IPRIDE)
      await lock(over, IPRIDE)
      await drain(db, clock)
      expect(await row(struck, batter)).deep.include({ pa: 1, ab: 1, k: 1 })
      expect(await row(struck, pitcher)).deep.include({
        pitch_k: 1,
        pitch_outs: 1
      })
      expect(await row(over, otherBatter)).deep.include({ ab: 1, hr: 0 })
      expect((await row(over, otherBatter)).extra).deep.include({ hrx: 1 })
      expect(await row(over, pitcher)).deep.include({ pitch_outs: 1 })
    })

    it('counts the same foul-out as Baseball does in a Baseball game, locked or not', async function () {
      const locked = await seedGame([foulOut()])
      await lock(locked, BASEBALL_GAME_RULES)
      const unlocked = await seedGame([foulOut()])
      await drain(db, clock)
      for (const gameId of [locked, unlocked]) {
        expect(await row(gameId, batter), gameId).deep.include({ k: 0 })
        expect(await row(gameId, pitcher), gameId).deep.include({
          pitch_k: 0,
          pitch_outs: 1
        })
      }
    })

    it('reads a lock written before a later switch existed by the switches it has', async function () {
      // A lock from before `mba` existed: `readLock` keeps every switch it
      // holds and takes Baseball's only for the one it lacks, so its foul-out
      // K and its over-limit outs are still iPride's.
      const without = (): Record<string, unknown> => {
        const rules: Record<string, unknown> = { ...IPRIDE.rules }
        delete rules.mba
        return { ...IPRIDE, rules }
      }
      const struck = await seedGame([foulOut()])
      const over = await seedGame([overLimit()])
      await lock(struck, without())
      await lock(over, without())
      await drain(db, clock)
      expect(await row(struck, batter)).deep.include({ k: 1 })
      expect(await row(struck, pitcher)).deep.include({ pitch_k: 1 })
      expect(await row(over, pitcher)).deep.include({ pitch_outs: 1 })
    })

    it('writes a Team line for a run charged to the team, and deletes it on a rebuild without one', async function () {
      const gameId = await seedGame([teamRun()])
      await lock(gameId, IPRIDE)
      await drain(db, clock)
      const team = await db
        .selectFrom('game_team_stats')
        .selectAll()
        .where('game_id', '=', gameId)
        .execute()
      expect(
        team.map(line => [line.team_id, line.pitch_r, line.pitch_er])
      ).deep.equals([[home, 1, 1]])
      await replaceGameEvents(db, {
        gameId,
        homeTeamId: home,
        awayTeamId: away,
        plays: [{ gumbo: foulOut(), source: 'manual' as const }]
      })
      pastGap()
      await drain(db, clock)
      expect(
        await db
          .selectFrom('game_team_stats')
          .select('team_id')
          .where('game_id', '=', gameId)
          .execute()
      ).deep.equals([])
      const empty = await seedGame([])
      await drain(db, clock)
      expect(
        await db
          .selectFrom('game_team_stats')
          .select('team_id')
          .where('game_id', '=', empty)
          .execute()
      ).deep.equals([])
    })

    it('builds a listed game again by its rules, once, and leaves owed and deleted ones be', async function () {
      // Built by the older counting: the game was Baseball to it.
      const gameId = await seedGame([foulOut()])
      await drain(db, clock)
      expect(await generations(gameId)).deep.include({
        requested: 1,
        built: 1
      })
      expect(await row(gameId, batter)).deep.include({ k: 0 })
      await lock(gameId, IPRIDE)
      await list(gameId)
      pastGap()
      await drain(db, clock)
      expect(await generations(gameId)).deep.equals({
        requested: 2,
        built: 2,
        status: 'built'
      })
      expect(await row(gameId, batter)).deep.include({ k: 1 })
      expect(await listed(gameId)).equals(false)
      pastGap()
      await drain(db, clock)
      expect(await generations(gameId)).deep.include({ requested: 2 })

      // Already owed: not raised again.
      await db
        .updateTable('game_stats_state')
        .set({ requested_generation: 3 })
        .where('game_id', '=', gameId)
        .execute()
      await list(gameId)
      await requestRecounts(db, clock)
      expect(await generations(gameId)).deep.include({
        requested: 3,
        built: 2
      })
      await db
        .deleteFrom('game_stats_recount')
        .where('game_id', '=', gameId)
        .execute()

      // A listed game since deleted leaves the list.
      await list('gam_recount_gone')
      await requestRecounts(db, clock)
      expect(await listed('gam_recount_gone')).equals(false)
    })

    it('takes an incomplete listed game off the list, and builds it no more', async function () {
      // A run charged to a gumbo id with no `gumbo_ids` row: the plays
      // store (no `event_players` row is written for a responsible pitcher),
      // and the build cannot resolve it.
      const stranger = 999_999_002
      const gameId = await seedGame([
        {
          about: { atBatIndex: 0, inning: 1, halfInning: 'top' },
          result: { eventType: 'single', awayScore: 1, homeScore: 0 },
          count: { outs: 0 },
          matchup: { batter: { id: batter }, pitcher: { id: pitcher } },
          runners: [
            {
              movement: { start: null, end: 'score', isOut: false },
              details: {
                eventType: 'single',
                runner: { id: batter },
                responsiblePitcher: { id: stranger },
                earned: true,
                rbi: true
              }
            }
          ]
        } as unknown as GumboPlay
      ])
      await drain(db, clock)
      await lock(gameId, IPRIDE)
      await list(gameId)
      pastGap()
      await drain(db, clock)
      const first = await generations(gameId)
      expect(first.status).equals('incomplete')
      expect(await listed(gameId)).equals(false)
      const builtAt = (
        await db
          .selectFrom('game_stats_state')
          .select('built_at')
          .where('game_id', '=', gameId)
          .executeTakeFirstOrThrow()
      ).built_at
      pastGap()
      await drain(db, clock)
      expect(await generations(gameId)).deep.equals(first)
      expect(
        (
          await db
            .selectFrom('game_stats_state')
            .select('built_at')
            .where('game_id', '=', gameId)
            .executeTakeFirstOrThrow()
        ).built_at
      ).deep.equals(builtAt)
    })

    it('keeps a failed listed game on the list, and does not raise it again', async function () {
      const gameId = await seedGame([foulOut()])
      await drain(db, clock)
      await lock(gameId, IPRIDE)
      await list(gameId)
      pastGap()
      const throws: AfterReadHook = async ({ gameId: current }) => {
        if (current === gameId) throw new Error('a build that fails')
      }
      await drain(db, clock, throws)
      const failed = await generations(gameId)
      expect(failed.status).equals('failed')
      expect(await listed(gameId)).equals(true)
      await drain(db, clock, throws)
      expect((await generations(gameId)).requested).equals(failed.requested)
      await db
        .deleteFrom('game_stats_recount')
        .where('game_id', '=', gameId)
        .execute()
    })
  })
})
