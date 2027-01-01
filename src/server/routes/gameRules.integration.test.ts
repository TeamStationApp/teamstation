import { expect } from 'chai'
import { sql } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Client } from 'pg'

import { asGameDetail, type GameDetail } from '../../common/api'
import { BASEBALL_GAME_RULES } from '../../common/gameRules/forGame'
import type { StoredGameRules } from '../../common/gameRules/stored'
import { rulesSummary } from '../../common/gameRules/summary'
import { asPostEventsBody } from '../../common/gumboPlay'
import { makeId } from '../../common/ids'
import {
  asGameRulesAnswer,
  type GameRulesAnswer
} from '../../common/servedGameRules'
import { userIdOfGumbo } from '../../common/userId'
import { testDatabaseUrlOf } from '../../migrate/testDatabase'
import {
  type GroupFixture,
  groupFixture,
  seasonOfLeagueA
} from '../../test/groupFixtures'
import { ipride, softballGame } from '../../test/softballRules'
import { postGamePlays } from '../events/postPlays'
import { lockGameRules } from '../gameRules/lock'
import { gameRulesRoutes } from './gameRules'

/**
 * A game's rules routes on `groupFixture`: Babe Ruth (101) administers Demo
 * League A and its divisions Demo Regular and Demo Minors;
 * Tim Raines (106) administers Demo Regular alone; Mike Trout (103) keeps
 * the Hawks' score; Ichiro (104) is a member of the Hawks and nothing more;
 * 102 sees none of it.
 */

/** The columns of a game the rules routes write. */
interface GameRow {
  home_run_rule: string | null
  locked_rules: unknown
  locked_at: Date | null
  home_division_id: string | null
  away_division_id: string | null
  updated_at: Date
}

describe('a game’s rules routes', function () {
  this.timeout(120000)
  let f: GroupFixture
  let databaseUrl = ''
  let minors = ''
  let regularTeam = ''
  let minorsTeam = ''

  const call = async (
    method: string,
    path: string,
    body?: unknown,
    user = 101
  ): Promise<Response> => await f.h.request(method, path, body, user)
  const answerOf = async (response: Response): Promise<GameRulesAnswer> => {
    expect(response.status).equals(200)
    return asGameRulesAnswer(await response.json())
  }
  const rulesOf = async (
    gameId: string,
    user = 101
  ): Promise<GameRulesAnswer> =>
    await answerOf(await call('GET', `/games/${gameId}/rules`, undefined, user))
  const row = async (gameId: string): Promise<GameRow> =>
    await f.h.db
      .selectFrom('games')
      .select([
        'home_run_rule',
        'locked_rules',
        'locked_at',
        'home_division_id',
        'away_division_id',
        'updated_at'
      ])
      .where('id', '=', gameId)
      .executeTakeFirstOrThrow()
  const setLeague = async (rules: StoredGameRules | null): Promise<void> => {
    await f.h.db
      .updateTable('leagues')
      .set({ game_rules: rules == null ? null : JSON.stringify(rules) })
      .where('id', '=', f.leagueA)
      .execute()
  }
  const answer = async (
    gameId: string,
    body: unknown,
    user = 101
  ): Promise<Response> =>
    await call('PUT', `/games/${gameId}/rules/choices`, body, user)
  /** An unscored game in Demo Regular, the Hawks at home. */
  const makeGame = async (away = regularTeam): Promise<string> => {
    const id = makeId('game')
    await f.h.db
      .insertInto('games')
      .values({
        id,
        home_team_id: f.teamA,
        away_team_id: away,
        division_id: f.divisionA,
        start_at: new Date('2027-04-01T18:00:00Z'),
        updated_at: new Date('2027-01-01T00:00:00Z')
      })
      .execute()
    return id
  }
  const grant = async (
    user: number,
    scopeType: 'division' | 'team',
    scopeId: string,
    role: 'admin' | 'scorekeeper'
  ): Promise<void> => {
    await f.h.db
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: userIdOfGumbo(user),
        scope_type: scopeType,
        scope_id: scopeId,
        role,
        granted_by: userIdOfGumbo(101),
        granted_at: new Date()
      })
      .execute()
  }
  /** A team active in a division, which plays its games for it. */
  const teamIn = async (divisionId: string, name: string): Promise<string> => {
    const id = makeId('team')
    await f.h.db.insertInto('teams').values({ id, name }).execute()
    await f.h.db
      .insertInto('division_teams')
      .values({ division_id: divisionId, team_id: id, active: true })
      .execute()
    return id
  }
  /**
   * Another connection's transaction that has locked the game's row and run
   * `write` on it; `commit` ends it.
   */
  const holdRow = async (
    gameId: string,
    write: string
  ): Promise<{ commit: () => Promise<void> }> => {
    const client = new Client({ connectionString: databaseUrl })
    await client.connect()
    await client.query('begin')
    await client.query('select id from games where id = $1 for update', [
      gameId
    ])
    await client.query(write, [gameId])
    return {
      commit: async () => {
        try {
          await client.query('commit')
        } finally {
          await client.end()
        }
      }
    }
  }
  /** Resolves once some session waits for a row lock. */
  const somebodyWaits = async (): Promise<void> => {
    for (let tries = 0; tries < 500; tries++) {
      const { rows } = await sql<{ waiting: number }>`
        select count(*)::int as waiting from pg_locks where not granted`.execute(
        f.h.db
      )
      if (rows[0].waiting > 0) return
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    throw new Error('Nothing waited for the game row')
  }

  before(async function () {
    f = await groupFixture(undefined, undefined, (app, { db }) => {
      app.use('/api/v1', gameRulesRoutes(db))
    })
    const { rows } = await sql<{
      name: string
    }>`select current_database() as name`.execute(f.h.db)
    databaseUrl = testDatabaseUrlOf(rows[0].name)
    // Two divisions of one season: each team plays the other for its own.
    const season = await seasonOfLeagueA(f)
    minors = makeId('division')
    await f.h.db
      .insertInto('divisions')
      .values({
        id: minors,
        league_id: f.leagueA,
        season_id: season,
        name: 'Demo Minors',
        year: 2027,
        starts_on: '2027-03-01',
        ends_on: '2027-05-31',
        game_rules: JSON.stringify({ homeRunLimit: 3 })
      })
      .execute()
    // The Hawks play for Demo Regular already, which manages them.
    regularTeam = await teamIn(f.divisionA, 'Demo Robins')
    minorsTeam = await teamIn(minors, 'Demo Wrens')
    await grant(106, 'division', f.divisionA, 'admin')
    await grant(103, 'team', f.teamA, 'scorekeeper')
    for (const user of [103, 104])
      await f.h.db
        .insertInto('memberships')
        .values({
          id: makeId('membership'),
          user_id: userIdOfGumbo(user),
          team_id: f.teamA,
          role: 'member',
          joined_at: new Date()
        })
        .execute()
  })
  after(async function () {
    await f.h.close()
  })

  /** An iPride league that asks whose limit applies: 5 at home, 3 away. */
  const ASKING: StoredGameRules = {
    set: 'ipride',
    homeRunLimit: 5,
    betweenDivisions: 'choose'
  }

  it('answers an unlocked game’s resolved rules and a locked game’s locked ones', async function () {
    await setLeague({ set: 'ipride', homeRunLimit: 1 })
    const game = await makeGame()
    const open = await rulesOf(game, 104)
    expect(open).deep.equals({
      locked: false,
      rules: softballGame({ homeRunLimit: 1 }),
      summary: rulesSummary(ipride({ homeRunLimit: 1 }))
    })

    await lockGameRules(f.h.db, game, null)
    await setLeague(null)
    expect(await rulesOf(game, 104)).deep.equals({ ...open, locked: true })
    expect(await rulesOf(await makeGame())).deep.equals({
      locked: false,
      rules: BASEBALL_GAME_RULES,
      summary: 'Baseball rules'
    })

    expect(
      (await call('GET', `/games/${game}/rules`, undefined, 102)).status
    ).equals(404)
    expect((await call('GET', `/games/${makeId('game')}/rules`)).status).equals(
      404
    )
  })

  it('serves the other order’s rules on the game to who may score it, and to nobody else', async function () {
    await setLeague(ASKING)
    const game = await makeGame(minorsTeam)
    const detail = async (user: number): Promise<GameDetail> =>
      asGameDetail(
        await (await call('GET', `/games/${game}`, undefined, user)).json()
      )
    const scorer = await detail(103)
    expect(scorer.canScore).equals(true)
    expect(scorer.rules?.homeRunLimit).deep.equals({ home: 5, away: 3 })
    expect(scorer.swappedRules?.homeRunLimit).deep.equals({ home: 3, away: 5 })
    expect(scorer.swappedRules?.pending).deep.equals(['homeRuns'])
    const member = await detail(104)
    expect(member.canScore).equals(false)
    expect(member.rules).deep.equals(scorer.rules)
    expect(member).not.to.have.property('swappedRules')
    await setLeague(null)
    await f.h.db
      .updateTable('divisions')
      .set({ game_rules: null })
      .where('id', '=', minors)
      .execute()
    expect(await detail(103)).not.to.have.property('swappedRules')
    await f.h.db
      .updateTable('divisions')
      .set({ game_rules: JSON.stringify({ homeRunLimit: 3 }) })
      .where('id', '=', minors)
      .execute()
  })

  it('takes the answer before the first pitch from a scorer or a schedule admin, and keeps the first', async function () {
    await setLeague(ASKING)
    const game = await makeGame(minorsTeam)
    const asked = await rulesOf(game)
    expect(asked.rules.pending).deep.equals(['homeRuns'])
    expect(asked.summary).contains('HR limit 5 home, 3 away')

    // An answer that does not clean exactly is refused, and stores nothing.
    for (const body of [
      {},
      { homeRuns: 'Lower' },
      { homeRuns: 'choose' },
      { homeRuns: 'lower', innings: 3 }
    ]) {
      expect(
        (await answer(game, body, 103)).status,
        JSON.stringify(body)
      ).equals(400)
      expect((await row(game)).home_run_rule).equals(null)
    }
    // A member who neither scores nor schedules may not, and 102 sees no game.
    const before = await row(game)
    expect((await answer(game, { homeRuns: 'own' }, 104)).status).equals(403)
    expect((await answer(game, { homeRuns: 'own' }, 102)).status).equals(404)
    expect(await row(game)).deep.equals(before)

    const byScorer = await answerOf(
      await answer(game, { homeRuns: 'lower' }, 103)
    )
    expect(byScorer).deep.include({ locked: false })
    expect(byScorer.rules).deep.include({
      homeRunLimit: { home: 3, away: 3 },
      pending: [],
      answer: 'lower'
    })
    const stored = await row(game)
    expect(stored.home_run_rule).equals('lower')
    expect(stored.updated_at).not.deep.equals(before.updated_at)

    // The first answer stands: a later one is told what the game plays by.
    expect(
      await answerOf(await answer(game, { homeRuns: 'home' }))
    ).deep.equals(byScorer)
    expect(await row(game)).deep.equals(stored)

    const byAdmin = await makeGame(minorsTeam)
    expect(
      (await answerOf(await answer(byAdmin, { homeRuns: 'home' }))).rules
        .homeRunLimit
    ).deep.equals({ home: 5, away: 5 })
  })

  it('leaves a locked game, and one nothing asks about, as they are', async function () {
    await setLeague(ASKING)
    const locked = await makeGame(minorsTeam)
    await lockGameRules(f.h.db, locked, null)
    const same = await makeGame()
    for (const game of [locked, same]) {
      const before = await row(game)
      const rules = await rulesOf(game)
      expect(
        await answerOf(await answer(game, { homeRuns: 'lower' }))
      ).deep.equals(rules)
      expect(await row(game)).deep.equals(before)
    }
  })

  it('keeps a lock that no longer checks locked: answered as read, and never overwritten', async function () {
    await setLeague({ set: 'ipride', homeRunLimit: 1 })
    const game = await makeGame()
    const locked = await lockGameRules(f.h.db, game, null)
    // As a lock written before a setting was added reads after it.
    const { fielders: _fielders, ...older } = ipride({ homeRunLimit: 1 })
    await f.h.db
      .updateTable('games')
      .set({ locked_rules: JSON.stringify({ ...locked, rules: older }) })
      .where('id', '=', game)
      .execute()
    await setLeague(null)
    const stored = await row(game)
    expect(await rulesOf(game, 104)).deep.include({
      locked: true,
      rules: locked
    })
    expect(await lockGameRules(f.h.db, game, null)).deep.equals(locked)
    expect(await row(game)).deep.equals(stored)
  })

  it('reads whether the game still asks under its row’s lock', async function () {
    await setLeague(ASKING)
    // A first pitch commits while an answer waits for the row.
    const game = await makeGame(minorsTeam)
    const pitch = await holdRow(
      game,
      `update games set locked_rules = '${JSON.stringify(BASEBALL_GAME_RULES)}'::jsonb, locked_at = now() where id = $1`
    )
    const waiting = answer(game, { homeRuns: 'lower' })
    await somebodyWaits()
    await pitch.commit()
    expect(await answerOf(await waiting)).deep.include({
      locked: true,
      rules: BASEBALL_GAME_RULES
    })
    expect((await row(game)).home_run_rule).equals(null)
  })

  it('locks the rules a first save was scored under, with the divisions the game resolves to', async function () {
    await setLeague({ set: 'ipride', homeRunLimit: 1 })
    const game = await makeGame(minorsTeam)
    const opened = (await rulesOf(game)).rules
    const body = asPostEventsBody({
      source: { system: 'manual' },
      plays: [
        {
          about: { atBatIndex: 0, inning: 1, halfInning: 'top' },
          result: { eventType: 'stolen_base', awayScore: null, homeScore: null }
        }
      ],
      rules: opened
    })
    // The league moves on after the scorer opened the game.
    await setLeague(null)
    await postGamePlays(f.h.db, game, body)
    const stored = await row(game)
    expect(stored.locked_rules).deep.equals(opened)
    expect(stored).deep.include({
      home_division_id: f.divisionA,
      away_division_id: minors
    })
  })

  it('GET /teams/:teamId/rules: 200 rules to a member and to a schedule admin of its division, 404 to a signed-in non-member and for an unknown team, 401 signed out', async function () {
    await setLeague({ set: 'ipride', homeRunLimit: 1 })
    const path = `/teams/${f.teamA}/rules`
    // Ichiro (104) is a member of the Hawks; Tim Raines (106) administers
    // their division and is no member.
    for (const user of [104, 106]) {
      const answer = await f.h.request('GET', path, undefined, user)
      expect(answer.status, String(user)).equals(200)
      const body = (await answer.json()) as Record<string, unknown>
      expect(body).deep.equals({ rules: ipride({ homeRunLimit: 1 }) })
    }
    expect((await f.h.request('GET', path, undefined, 102)).status).equals(404)
    expect(
      (
        await f.h.request(
          'GET',
          `/teams/${makeId('team')}/rules`,
          undefined,
          101
        )
      ).status
    ).equals(404)
    expect((await f.h.request('GET', path, undefined, null)).status).equals(401)
  })
})
