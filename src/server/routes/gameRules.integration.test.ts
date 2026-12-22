import { expect } from 'chai'
import { sql } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Client } from 'pg'

import { asGameRulesForGame } from '../../common/gameRules/forGame'
import { asPostEventsBody } from '../../common/gumboPlay'
import { makeId } from '../../common/ids'
import {
  asGameRulesAnswer,
  type GameRulesAnswer
} from '../../common/servedGameRules'
import { userIdOfGumbo } from '../../common/userId'
import { testDatabaseUrlOf } from '../../migrate/testDatabase'
import { type GroupFixture, groupFixture } from '../../test/groupFixtures'
import { postGamePlays } from '../events/postPlays'
import { resolvedRulesForGame } from '../gameRules/loadGameRules'
import { lockGameRules } from '../gameRules/lock'
import { gameRulesRoutes } from './gameRules'

/**
 * A game's rules routes on `groupFixture`: Babe Ruth (101) administers Demo
 * League A and its Demo Regular, which shares its season with Demo Minors;
 * Tim Raines (106) administers Demo Regular alone; Mike Trout (103) keeps
 * the Hawks' score; Ichiro (104) is a member of the Hawks and nothing more;
 * 102 sees none of it.
 */
/** The columns of a game the rules routes write. */
interface GameRow {
  game_rules: unknown
  locked_rules: unknown
  locked_at: Date | null
  home_division_id: string | null
  away_division_id: string | null
  home_division_class: string | null
  away_division_class: string | null
  updated_at: Date
}

describe('a game’s rules routes', function () {
  this.timeout(120000)
  let f: GroupFixture
  let databaseUrl = ''
  let season = ''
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
        'game_rules',
        'locked_rules',
        'locked_at',
        'home_division_id',
        'away_division_id',
        'home_division_class',
        'away_division_class',
        'updated_at'
      ])
      .where('id', '=', gameId)
      .executeTakeFirstOrThrow()
  const setLeague = async (preset: string | null): Promise<void> => {
    await f.h.db
      .updateTable('leagues')
      .set({
        game_rules: preset == null ? null : JSON.stringify({ preset })
      })
      .where('id', '=', f.leagueA)
      .execute()
  }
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
    // A league division is in no season until an admin adds it to one: Demo
    // Regular is put in one of its own, on its own dates.
    const regular = await f.h.db
      .selectFrom('divisions')
      .select(['name', 'starts_on', 'ends_on', 'timezone'])
      .where('id', '=', f.divisionA)
      .executeTakeFirstOrThrow()
    season = makeId('season')
    await f.h.db
      .insertInto('seasons')
      .values({
        id: season,
        league_id: f.leagueA,
        name: `${regular.name} season`,
        starts_on: regular.starts_on,
        ends_on: regular.ends_on,
        timezone: regular.timezone
      })
      .execute()
    await f.h.db
      .updateTable('divisions')
      .set({ season_id: season })
      .where('id', '=', f.divisionA)
      .execute()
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
        ends_on: '2027-05-31'
      })
      .execute()
    await f.h.db
      .insertInto('division_teams')
      .values({ division_id: f.divisionA, team_id: f.teamA, active: true })
      .execute()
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

  it('answers an unlocked game’s resolved rules and a locked game’s locked ones', async function () {
    await setLeague('ipride.C')
    const game = await makeGame()
    const open = await rulesOf(game, 104)
    expect(open.locked).equals(false)
    expect(open.rules.presetId).equals('ipride.C')
    expect(open.rules.homeRunLimit).deep.equals({ home: 1, away: 1 })
    expect(open.summary).contains('HR limit 1')
    expect(open.divisions).deep.equals({
      home: { id: f.divisionA, class: 'C' },
      away: { id: f.divisionA, class: 'C' }
    })

    await lockGameRules(f.h.db, game, null)
    await setLeague('ipride.A')
    const locked = await rulesOf(game, 104)
    expect(locked.locked).equals(true)
    expect(locked.rules.presetId).equals('ipride.C')
    // Under Baseball a division's class is its name.
    await setLeague(null)
    expect((await rulesOf(await makeGame())).divisions.home).deep.equals({
      id: f.divisionA,
      class: 'Demo Regular'
    })

    expect(
      (await call('GET', `/games/${game}/rules`, undefined, 102)).status
    ).equals(404)
    expect((await call('GET', `/games/${makeId('game')}/rules`)).status).equals(
      404
    )
  })

  it('takes the pair’s choices before the first pitch from a scorer or a schedule admin', async function () {
    await setLeague(null)
    await f.h.db
      .updateTable('seasons')
      .set({
        division_pairs: JSON.stringify([
          {
            a: f.divisionA,
            b: minors,
            homeRuns: 'choose',
            runLimit: 'off',
            exhibition: false
          }
        ])
      })
      .where('id', '=', season)
      .execute()
    try {
      const game = await makeGame(minorsTeam)
      await f.h.db
        .updateTable('games')
        .set({ game_rules: JSON.stringify({ preset: 'ipride.A' }) })
        .where('id', '=', game)
        .execute()
      expect((await rulesOf(game)).rules.pending).deep.equals(['homeRuns'])

      // An answer that does not clean exactly is refused, and stores nothing.
      for (const body of [
        { homeRuns: 'Lower' },
        { homeRuns: 'lower', runLimit: 'maybe' },
        { homeRuns: 'lower', innings: 3 }
      ]) {
        const refused = await call(
          'PUT',
          `/games/${game}/rules/choices`,
          body,
          103
        )
        expect(refused.status, JSON.stringify(body)).equals(400)
        expect((await row(game)).game_rules).deep.equals({
          preset: 'ipride.A'
        })
      }
      const byScorer = await answerOf(
        await call(
          'PUT',
          `/games/${game}/rules/choices`,
          { homeRuns: 'lower' },
          103
        )
      )
      expect(byScorer.locked).equals(false)
      expect(byScorer.rules.pending).deep.equals([])
      expect(byScorer.rules.choices).deep.equals({ homeRuns: 'lower' })
      // The game's own preset stays beside its choices.
      expect((await row(game)).game_rules).deep.equals({
        preset: 'ipride.A',
        choices: { homeRuns: 'lower' }
      })

      const byAdmin = await answerOf(
        await call('PUT', `/games/${game}/rules/choices`, { homeRuns: 'home' })
      )
      expect(byAdmin.rules.choices).deep.equals({ homeRuns: 'home' })

      // A member who neither scores nor schedules may not.
      const before = await row(game)
      expect(
        (
          await call(
            'PUT',
            `/games/${game}/rules/choices`,
            { homeRuns: 'own' },
            104
          )
        ).status
      ).equals(403)
      expect(await row(game)).deep.equals(before)

      // Once the first pitch locks the rules, the choices are fixed.
      await lockGameRules(f.h.db, game, null)
      const locked = await row(game)
      expect(
        (
          await call(
            'PUT',
            `/games/${game}/rules/choices`,
            { homeRuns: 'own' },
            103
          )
        ).status
      ).equals(409)
      expect(await row(game)).deep.equals(locked)
      // An empty answer clears the choices.
      const other = await makeGame(minorsTeam)
      await call('PUT', `/games/${other}/rules/choices`, { homeRuns: 'lower' })
      await call('PUT', `/games/${other}/rules/choices`, {})
      expect((await row(other)).game_rules).equals(null)
    } finally {
      await f.h.db
        .updateTable('seasons')
        .set({ division_pairs: null })
        .where('id', '=', season)
        .execute()
    }
  })

  it('sets a game’s own rules for both sides, by a schedule admin, before the first pitch', async function () {
    await setLeague(null)
    const game = await makeGame()
    await f.h.db
      .updateTable('games')
      .set({ game_rules: JSON.stringify({ choices: { runLimit: true } }) })
      .where('id', '=', game)
      .execute()
    // Rules that do not clean exactly are refused, and store nothing.
    for (const gameRules of [
      { preset: 'ipride.c' },
      { preset: 'ipride.C', overrides: { fielders: 11, bunting: 'no' } },
      { overrides: { innings: 7 } },
      { preset: 'ipride.C', choices: { runLimit: false } },
      'ipride.C'
    ]) {
      const refused = await call('PUT', `/games/${game}/rules`, { gameRules })
      expect(refused.status, JSON.stringify(gameRules)).equals(400)
      expect((await row(game)).game_rules).deep.equals({
        choices: { runLimit: true }
      })
    }
    const set = await answerOf(
      await call('PUT', `/games/${game}/rules`, {
        gameRules: { preset: 'ipride.C', overrides: { fielders: 11 } }
      })
    )
    expect(set.rules.presetId).equals('ipride.C')
    expect(set.rules.homeRunLimit).deep.equals({ home: 1, away: 1 })
    expect(set.rules.rules.fielders).equals(11)
    // Its choices stay.
    expect((await row(game)).game_rules).deep.equals({
      preset: 'ipride.C',
      overrides: { fielders: 11 },
      choices: { runLimit: true }
    })
    expect(
      (
        await call(
          'PUT',
          `/games/${game}/rules`,
          { gameRules: { preset: 'ipride.A' } },
          103
        )
      ).status
    ).equals(403)
    expect(
      (await call('PUT', `/games/${game}/rules`, { preset: 'ipride.A' })).status
    ).equals(400)
    expect(
      (await call('PUT', `/games/${game}/rules`, { gameRules: null })).status
    ).equals(200)
    expect((await row(game)).game_rules).deep.equals({
      choices: { runLimit: true }
    })

    await lockGameRules(f.h.db, game, null)
    expect(
      (
        await call('PUT', `/games/${game}/rules`, {
          gameRules: { preset: 'ipride.A' }
        })
      ).status
    ).equals(409)
    expect((await row(game)).game_rules).deep.equals({
      choices: { runLimit: true }
    })
  })

  it('re-applies a locked game’s rules for an administrator of its division, and asks for its stats', async function () {
    await setLeague('ipride.C')
    const game = await makeGame()
    expect(
      (await call('POST', `/games/${game}/rules/reapply`, undefined, 106))
        .status
    ).equals(409)
    await lockGameRules(f.h.db, game, null)
    await setLeague('ipride.A')
    await f.h.db
      .deleteFrom('game_stats_state')
      .where('game_id', '=', game)
      .execute()
    expect(
      (await call('POST', `/games/${game}/rules/reapply`, undefined, 103))
        .status
    ).equals(403)
    expect(asGameRulesForGame((await row(game)).locked_rules)?.presetId).equals(
      'ipride.C'
    )

    const reapplied = await answerOf(
      await call('POST', `/games/${game}/rules/reapply`, undefined, 106)
    )
    expect(reapplied.locked).equals(true)
    expect(reapplied.rules.presetId).equals('ipride.A')
    const stored = await row(game)
    expect(asGameRulesForGame(stored.locked_rules)?.presetId).equals('ipride.A')
    expect(stored).deep.include({
      home_division_id: f.divisionA,
      away_division_id: f.divisionA,
      home_division_class: 'A',
      away_division_class: 'A'
    })
    const stats = await f.h.db
      .selectFrom('game_stats_state')
      .select('status')
      .where('game_id', '=', game)
      .executeTakeFirst()
    expect(stats?.status).equals('pending')
  })

  it('re-applies a game with no division for an admin of a side’s own division or league', async function () {
    const reapply = async (gameId: string, user: number): Promise<number> =>
      (await call('POST', `/games/${gameId}/rules/reapply`, undefined, user))
        .status
    /** An unscored game filed in no division, locked under the league's ipride.C. */
    const lockedUndivided = async (
      home: string,
      away: string
    ): Promise<string> => {
      const id = makeId('game')
      await f.h.db
        .insertInto('games')
        .values({
          id,
          home_team_id: home,
          away_team_id: away,
          division_id: null,
          start_at: new Date('2027-04-01T18:00:00Z'),
          updated_at: new Date('2027-01-01T00:00:00Z')
        })
        .execute()
      await setLeague('ipride.C')
      await lockGameRules(f.h.db, id, null)
      await setLeague('ipride.A')
      return id
    }
    // The Hawks and the Robins, both of Demo Regular, in a game filed in no
    // division: each side resolves its team's own rules and locks no snapshot.
    const game = await lockedUndivided(f.teamA, regularTeam)
    expect(await row(game)).deep.include({
      home_division_id: null,
      away_division_id: null
    })
    expect(asGameRulesForGame((await row(game)).locked_rules)?.presetId).equals(
      'ipride.C'
    )
    expect(await reapply(game, 103)).equals(403)
    const reapplied = await answerOf(
      await call('POST', `/games/${game}/rules/reapply`, undefined, 106)
    )
    expect(reapplied.rules.presetId).equals('ipride.A')
    expect(asGameRulesForGame((await row(game)).locked_rules)?.presetId).equals(
      'ipride.A'
    )

    // Two teams in no division, of Demo League A: its admin may re-apply,
    // Demo Regular's may not.
    const leagueTeam = async (name: string): Promise<string> => {
      const id = makeId('team')
      await f.h.db
        .insertInto('teams')
        .values({ id, name, league_id: f.leagueA })
        .execute()
      return id
    }
    const larks = await leagueTeam('Demo Larks')
    const finches = await leagueTeam('Demo Finches')
    await f.h.db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: userIdOfGumbo(106),
        team_id: larks,
        role: 'member',
        joined_at: new Date()
      })
      .execute()
    const undivided = await lockedUndivided(larks, finches)
    expect(await reapply(undivided, 106)).equals(403)
    expect(
      asGameRulesForGame((await row(undivided)).locked_rules)?.presetId
    ).equals('ipride.C')
    expect(await reapply(undivided, 101)).equals(200)
    expect(
      asGameRulesForGame((await row(undivided)).locked_rules)?.presetId
    ).equals('ipride.A')
  })

  it('moves the game’s updated_at with each write, and leaves it on a refusal', async function () {
    await setLeague(null)
    const game = await makeGame()
    const moved = async (
      write: () => Promise<Response>,
      status: number
    ): Promise<boolean> => {
      const before = (await row(game)).updated_at
      expect((await write()).status).equals(status)
      return (await row(game)).updated_at.getTime() !== before.getTime()
    }
    expect(
      await moved(
        async () =>
          await call('PUT', `/games/${game}/rules/choices`, {
            homeRuns: 'own'
          }),
        200
      )
    ).equals(true)
    expect(
      await moved(
        async () =>
          await call(
            'PUT',
            `/games/${game}/rules`,
            { gameRules: { preset: 'ipride.B' } },
            103
          ),
        403
      )
    ).equals(false)
    expect(
      await moved(
        async () =>
          await call('PUT', `/games/${game}/rules`, {
            gameRules: { preset: 'ipride.B' }
          }),
        200
      )
    ).equals(true)
    await lockGameRules(f.h.db, game, null)
    expect(
      await moved(
        async () =>
          await call('PUT', `/games/${game}/rules/choices`, {
            homeRuns: 'own'
          }),
        409
      )
    ).equals(false)
    expect(
      await moved(
        async () => await call('POST', `/games/${game}/rules/reapply`),
        200
      )
    ).equals(true)
  })

  it('keeps a lock that no longer checks locked: answered as read, never resolved again or overwritten', async function () {
    await setLeague('ipride.C')
    const game = await makeGame()
    const locked = await lockGameRules(f.h.db, game, null)
    // As a lock written before a switch was added reads after it.
    const { fielders: _fielders, ...older } = locked.rules
    await f.h.db
      .updateTable('games')
      .set({ locked_rules: JSON.stringify({ ...locked, rules: older }) })
      .where('id', '=', game)
      .execute()
    await setLeague('ipride.A')
    const answer = await rulesOf(game, 104)
    expect(answer.locked).equals(true)
    expect(answer.rules.presetId).equals('ipride.C')
    expect(answer.rules.homeRunLimit).deep.equals({ home: 1, away: 1 })
    expect(answer.rules.rules.fielders).equals(9)
    const stored = await row(game)
    expect(
      (
        await call('PUT', `/games/${game}/rules/choices`, {
          homeRuns: 'lower'
        })
      ).status
    ).equals(409)
    expect(
      (
        await call('PUT', `/games/${game}/rules`, {
          gameRules: { preset: 'ipride.A' }
        })
      ).status
    ).equals(409)
    // Locking again keeps it.
    expect((await lockGameRules(f.h.db, game, null)).presetId).equals(
      'ipride.C'
    )
    expect(await row(game)).deep.equals(stored)
    // An administrator may still re-apply what it resolves to now.
    const reapplied = await answerOf(
      await call('POST', `/games/${game}/rules/reapply`, undefined, 106)
    )
    expect(reapplied.rules.presetId).equals('ipride.A')
    expect(asGameRulesForGame((await row(game)).locked_rules)?.presetId).equals(
      'ipride.A'
    )
  })

  it('reads its guard under the game row’s lock', async function () {
    await setLeague(null)
    // A first pitch commits while a choice waits for the row: the choice is refused.
    const pitched = await makeGame()
    const pitch = await holdRow(
      pitched,
      `update games set locked_rules = '{"presetId":"baseball"}'::jsonb, locked_at = now() where id = $1`
    )
    const choice = call('PUT', `/games/${pitched}/rules/choices`, {
      homeRuns: 'lower'
    })
    await somebodyWaits()
    await pitch.commit()
    expect((await choice).status).equals(409)
    expect((await row(pitched)).game_rules).equals(null)

    // A reset commits while a re-apply waits: the game is no longer locked.
    const reset = await makeGame()
    await lockGameRules(f.h.db, reset, null)
    const clearing = await holdRow(
      reset,
      'update games set locked_rules = null, locked_at = null, home_division_id = null, away_division_id = null, home_division_class = null, away_division_class = null where id = $1'
    )
    const reapply = call('POST', `/games/${reset}/rules/reapply`)
    await somebodyWaits()
    await clearing.commit()
    expect((await reapply).status).equals(409)
    expect((await row(reset)).locked_rules).equals(null)
  })

  it('locks the divisions the game resolves to at a first pitch, never the post’s, so a foreign division’s admin may not re-apply', async function () {
    // Ichiro, a member of the Hawks, administers Demo Tournament, a division
    // of another league that has no part in the game.
    await grant(104, 'division', f.divisionB, 'admin')
    await setLeague('ipride.C')
    const game = await makeGame()
    const opened = await resolvedRulesForGame(f.h.db, game)
    const foreign = { id: f.divisionB, class: 'C' }
    const body = asPostEventsBody({
      source: { system: 'manual' },
      plays: [
        {
          about: { atBatIndex: 0, inning: 1, halfInning: 'top' },
          result: { eventType: 'stolen_base', awayScore: null, homeScore: null }
        }
      ],
      rules: { ...opened, divisions: { home: foreign, away: foreign } }
    })
    expect(body.rules?.divisions).deep.equals({ home: foreign, away: foreign })
    // The league moves on after the scorer opened the game.
    await setLeague('ipride.A')
    await postGamePlays(f.h.db, game, body)

    // What folds is the scorer's; the divisions are what the game resolves
    // to as it locks.
    const stored = await row(game)
    const locked = asGameRulesForGame(stored.locked_rules)
    expect(locked?.presetId).equals('ipride.C')
    expect(locked?.homeRunLimit).deep.equals(opened.homeRunLimit)
    const own = { id: f.divisionA, class: 'A' }
    expect(locked?.divisions).deep.equals({ home: own, away: own })
    expect(stored).deep.include({
      home_division_id: f.divisionA,
      away_division_id: f.divisionA,
      home_division_class: 'A',
      away_division_class: 'A'
    })
    expect(
      (await call('POST', `/games/${game}/rules/reapply`, undefined, 104))
        .status
    ).equals(403)
    expect(await row(game)).deep.equals(stored)
  })

  it('GET /teams/:teamId/rules: 200 { presetId, rules } to a member and to a schedule admin of its division, 404 to a signed-in non-member and for an unknown team, 401 signed out', async function () {
    await setLeague('ipride.C')
    const path = `/teams/${f.teamA}/rules`
    // Ichiro (104) is a member of the Hawks; Tim Raines (106) administers
    // their division and is no member.
    for (const user of [104, 106]) {
      const answer = await f.h.request('GET', path, undefined, user)
      expect(answer.status, String(user)).equals(200)
      const body = (await answer.json()) as Record<string, unknown>
      expect(Object.keys(body).sort()).deep.equals(['presetId', 'rules'])
      expect(body.presetId).equals('ipride.C')
      expect((body.rules as { fielders: number }).fielders).equals(10)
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

  it('every rules answer (GET, both PUTs, reapply) carries the caller’s own mayEdit — true for a schedule admin, false for a scorekeeper — and own as stored', async function () {
    await setLeague('ipride.C')
    const game = await makeGame()
    const fresh = await rulesOf(game, 101)
    expect(fresh).deep.include({ mayEdit: true, own: null })
    // Mike Trout (103) keeps the Hawks' score: he answers choices, never edits.
    expect(await rulesOf(game, 103)).deep.include({ mayEdit: false, own: null })
    const chosen = await answerOf(
      await call('PUT', `/games/${game}/rules/choices`, { runLimit: true }, 103)
    )
    expect(chosen.mayEdit).equals(false)
    expect(chosen.own).deep.equals({ choices: { runLimit: true } })
    const set = await answerOf(
      await call('PUT', `/games/${game}/rules`, {
        gameRules: { preset: 'ipride.A', overrides: { ballsForWalk: 3 } }
      })
    )
    expect(set.mayEdit).equals(true)
    expect(set.own).deep.equals({
      preset: 'ipride.A',
      overrides: { ballsForWalk: 3 },
      choices: { runLimit: true }
    })
    expect((await rulesOf(game, 106)).mayEdit).equals(true)
    await lockGameRules(f.h.db, game, null)
    const reapplied = await answerOf(
      await call('POST', `/games/${game}/rules/reapply`, undefined, 101)
    )
    expect(reapplied.mayEdit).equals(true)
    expect(reapplied.own).deep.equals(set.own)
  })

  it('a PUT /games/:gameId/rules with the kept overrides leaves them stored and changes only the preset', async function () {
    await setLeague(null)
    const game = await makeGame()
    await answerOf(
      await call('PUT', `/games/${game}/rules`, {
        gameRules: { preset: 'ipride.C', overrides: { ballsForWalk: 3 } }
      })
    )
    const first = await rulesOf(game)
    const changed = await answerOf(
      await call('PUT', `/games/${game}/rules`, {
        gameRules: { preset: 'ipride.A', overrides: first.own?.overrides }
      })
    )
    expect(changed.own).deep.equals({
      preset: 'ipride.A',
      overrides: { ballsForWalk: 3 }
    })
    expect((await row(game)).game_rules).deep.equals({
      preset: 'ipride.A',
      overrides: { ballsForWalk: 3 }
    })
    expect(changed.rules.rules.ballsForWalk).equals(3)
  })
})
