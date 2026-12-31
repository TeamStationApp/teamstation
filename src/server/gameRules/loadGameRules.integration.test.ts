import { expect } from 'chai'
import { Kysely, PostgresDialect } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import { HttpError } from '../../common/errors'
import {
  answeredRules,
  BASEBALL_GAME_RULES,
  type GameRulesForGame
} from '../../common/gameRules/forGame'
import { resolveGameRules } from '../../common/gameRules/resolve'
import type { GameRules } from '../../common/gameRules/types'
import { migrations } from '../../migrate/migrations'
import {
  createMigratedDatabase,
  dropScratchDatabase,
  testDatabaseUrl,
  testDatabaseUrlOf
} from '../../migrate/testDatabase'
import { gameOf, ipride, usaSoftball } from '../../test/softballRules'
import type { Database } from '../db/database'
import { lineupContext } from '../events/teamLineups'
import { groupLevels } from './chain'
import {
  gameRulesBothWays,
  gameRulesState,
  loadGameRules,
  type ResolvedGame,
  resolvedGame
} from './loadGameRules'
import { lockGameRules } from './lock'

describe('a game’s Game Rules, through each team’s division chain', function () {
  this.timeout(120000)
  const name = `teamstation_load_game_rules_${process.pid}_${Date.now()}`
  let admin: Pool | undefined
  let pool: Pool | undefined
  let db: Kysely<Database> | undefined

  const run = async (text: string, values: unknown[] = []): Promise<void> => {
    if (pool == null) throw new Error('no database')
    await pool.query(text, values)
  }
  const json = (value: unknown): string | null =>
    value == null ? null : JSON.stringify(value)
  const league = async (id: string, rules?: unknown): Promise<void> => {
    await run(
      'insert into leagues (id, name, game_rules) values ($1, $2, $3)',
      [id, `Demo ${id}`, json(rules)]
    )
  }
  /** A division, in one of its league's seasons where one is given. */
  const division = async (
    id: string,
    leagueId: string | null,
    rules?: unknown,
    seasonId: string | null = null,
    startsOn = '2027-03-01'
  ): Promise<void> => {
    await run(
      `insert into divisions (id, league_id, season_id, name, year, starts_on, ends_on, timezone, game_rules)
      values ($1, $2, $3, $4, 2027, $5, ($5::date + 60), 'UTC', $6)`,
      [id, leagueId, seasonId, `Demo ${id}`, startsOn, json(rules)]
    )
  }
  /** A league's season: a team of one of its divisions plays the others for its own. */
  const season = async (id: string, leagueId: string): Promise<void> => {
    await run(
      `insert into seasons (id, league_id, name, starts_on, ends_on, timezone)
      values ($1, $2, $3, '2027-03-01', '2027-04-30', 'UTC')`,
      [id, leagueId, `Demo ${id}`]
    )
  }
  const team = async (
    id: string,
    leagueId: string | null = null,
    rules?: unknown
  ): Promise<void> => {
    await run(
      'insert into teams (id, name, league_id, game_rules) values ($1, $2, $3, $4)',
      [id, `Demo ${id}`, leagueId, json(rules)]
    )
  }
  const join = async (
    divisionId: string,
    teamId: string,
    active = true
  ): Promise<void> => {
    await run(
      'insert into division_teams (division_id, team_id, active) values ($1, $2, $3)',
      [divisionId, teamId, active]
    )
  }
  const game = async (
    id: string,
    home: string,
    away: string,
    divisionId: string | null
  ): Promise<void> => {
    await run(
      `insert into games (id, home_team_id, away_team_id, division_id, start_at)
      values ($1, $2, $3, $4, '2027-04-01T18:00:00Z')`,
      [id, home, away, divisionId]
    )
  }
  const live = (): Kysely<Database> => {
    if (db == null) throw new Error('no database')
    return db
  }

  before(async function () {
    admin = new Pool({ connectionString: testDatabaseUrl })
    try {
      await admin.query('select 1')
    } catch {
      await admin.end()
      admin = undefined
      this.skip()
      return
    }
    await createMigratedDatabase(admin, name, migrations)
    pool = new Pool({ connectionString: testDatabaseUrlOf(name), max: 4 })
    db = new Kysely<Database>({ dialect: new PostgresDialect({ pool }) })

    // An iPride league with a limit of 1 and nine fielders, whose division A
    // sets a limit of 5 and ten fielders, and division B a limit of 3.
    await league('lea_one', { set: 'ipride', homeRunLimit: 1, fielders: 9 })
    await season('szn_one', 'lea_one')
    await division(
      'div_a',
      'lea_one',
      { homeRunLimit: 5, fielders: 10 },
      'szn_one'
    )
    await division('div_b', 'lea_one', { homeRunLimit: 3 }, 'szn_one')
    await team('tem_home', 'lea_one')
    await team('tem_away', 'lea_one')
    await join('div_a', 'tem_home')
    await join('div_b', 'tem_away')
    await game('gam_across', 'tem_home', 'tem_away', 'div_a')
  })
  after(async function () {
    await db?.destroy()
    if (admin != null) {
      await dropScratchDatabase(admin, name)
      await admin.end()
    }
  })

  const lockedRow = async (
    id: string
  ): Promise<{
    locked_rules: unknown
    home_division_id: string | null
    away_division_id: string | null
  }> =>
    await live()
      .selectFrom('games')
      .select(['locked_rules', 'home_division_id', 'away_division_id'])
      .where('id', '=', id)
      .executeTakeFirstOrThrow()
  const teamRules = async (id: string): Promise<GameRules> =>
    resolveGameRules(await groupLevels(live(), { kind: 'team', id })).rules

  /** As the game's page asks, with the row it read. */
  const bothWays = async (
    id: string,
    scores: boolean
  ): ReturnType<typeof gameRulesBothWays> =>
    await gameRulesBothWays(
      live(),
      await live()
        .selectFrom('games')
        .selectAll()
        .where('id', '=', id)
        .executeTakeFirstOrThrow(),
      scores
    )

  it('takes the home team’s rules, and each side’s limit through the division it plays in', async function () {
    const { rules, divisions } = await resolvedGame(live(), 'gam_across')
    expect(rules).deep.equals({
      rules: ipride({ homeRunLimit: 5 }),
      homeRunLimit: { home: 5, away: 3 },
      pending: [],
      answer: null
    })
    expect(divisions).deep.equals({ home: 'div_a', away: 'div_b' })
    // The other way round, the game is played by division B's rules.
    await game('gam_back', 'tem_away', 'tem_home', 'div_b')
    const back = await loadGameRules(live(), 'gam_back')
    expect(back.rules).deep.equals(ipride({ homeRunLimit: 3, fielders: 9 }))
    expect(back.homeRunLimit).deep.equals({ home: 3, away: 5 })
  })

  it('plays Baseball where nothing is set, and by a division in no league', async function () {
    await team('tem_alone')
    await team('tem_other')
    await game('gam_plain', 'tem_alone', 'tem_other', null)
    expect(await loadGameRules(live(), 'gam_plain')).deep.equals(
      BASEBALL_GAME_RULES
    )
    // The teams' league never reaches a division outside it.
    await league('lea_teams', { set: 'ipride' })
    await division('div_lone', null, { homeRunLimit: 2 })
    await team('tem_lone_home', 'lea_teams')
    await team('tem_lone_away', 'lea_teams')
    await join('div_lone', 'tem_lone_home')
    await join('div_lone', 'tem_lone_away')
    await game('gam_lone', 'tem_lone_home', 'tem_lone_away', 'div_lone')
    expect(await loadGameRules(live(), 'gam_lone')).deep.equals(
      BASEBALL_GAME_RULES
    )
  })

  it('plays a division in no league by the softball set it chose itself', async function () {
    await division('div_own', null, { set: 'usaSoftball', homeRunLimit: 2 })
    await team('tem_own_home')
    await team('tem_own_away')
    await join('div_own', 'tem_own_home')
    await join('div_own', 'tem_own_away')
    await game('gam_own', 'tem_own_home', 'tem_own_away', 'div_own')
    const rules = await loadGameRules(live(), 'gam_own')
    expect(rules.rules).deep.include({ set: 'usaSoftball', homeRunLimit: 2 })
    expect(rules).deep.include({
      homeRunLimit: { home: 2, away: 2 },
      pending: [],
      answer: null
    })
  })

  it('asks nothing between two softball divisions of a league that plays Baseball itself', async function () {
    await league('lea_ball', { set: 'baseball', betweenDivisions: 'choose' })
    await season('szn_ball', 'lea_ball')
    await division(
      'div_ball_a',
      'lea_ball',
      { set: 'ipride', homeRunLimit: 5 },
      'szn_ball'
    )
    await division(
      'div_ball_b',
      'lea_ball',
      { set: 'ipride', homeRunLimit: 1 },
      'szn_ball'
    )
    await team('tem_ball_home', 'lea_ball')
    await team('tem_ball_away', 'lea_ball')
    await join('div_ball_a', 'tem_ball_home')
    await join('div_ball_b', 'tem_ball_away')
    await game('gam_ball', 'tem_ball_home', 'tem_ball_away', 'div_ball_a')
    expect(await loadGameRules(live(), 'gam_ball')).deep.include({
      homeRunLimit: { home: 5, away: 1 },
      pending: [],
      answer: null
    })
  })

  it('gives a team its division’s rules, else its league’s, and its own only outside both', async function () {
    const own = { set: 'usaSoftball', homeRunLimit: 7 }
    await league('lea_two', { set: 'ipride' })
    await division('div_spring', 'lea_two', { homeRunLimit: 5 })
    await division(
      'div_fall',
      'lea_two',
      { homeRunLimit: 1 },
      null,
      '2027-09-01'
    )
    await team('tem_both', 'lea_two', own)
    await join('div_spring', 'tem_both')
    await join('div_fall', 'tem_both')
    // The division that starts latest.
    expect(await teamRules('tem_both')).deep.equals(ipride({ homeRunLimit: 1 }))
    const leave = async (divisionId: string): Promise<void> => {
      await run(
        "update division_teams set active = false where team_id = 'tem_both' and division_id = $1",
        [divisionId]
      )
    }
    await leave('div_fall')
    expect(await teamRules('tem_both')).deep.equals(ipride({ homeRunLimit: 5 }))
    await leave('div_spring')
    expect(await teamRules('tem_both')).deep.equals(ipride())
    // What it stored applies again once it leaves the league too.
    await run("update teams set league_id = null where id = 'tem_both'")
    expect(await teamRules('tem_both')).deep.equals(
      usaSoftball({ homeRunLimit: 7 })
    )
  })

  it('applies the league’s limit between two of its divisions, and asks until the game answers', async function () {
    const between = async (
      betweenDivisions: string,
      set = 'ipride'
    ): Promise<GameRulesForGame> => {
      await run("update leagues set game_rules = $1 where id = 'lea_pairs'", [
        JSON.stringify({ set, betweenDivisions })
      ])
      return await loadGameRules(live(), 'gam_pair')
    }
    await league('lea_pairs')
    await season('szn_pairs', 'lea_pairs')
    await division('div_p', 'lea_pairs', { homeRunLimit: 5 }, 'szn_pairs')
    await division('div_q', 'lea_pairs', { homeRunLimit: 1 }, 'szn_pairs')
    await team('tem_p', 'lea_pairs')
    await team('tem_q', 'lea_pairs')
    await team('tem_p2', 'lea_pairs')
    await join('div_p', 'tem_p')
    await join('div_p', 'tem_p2')
    await join('div_q', 'tem_q')
    await game('gam_pair', 'tem_p', 'tem_q', 'div_p')
    await game('gam_same', 'tem_p', 'tem_p2', 'div_p')

    for (const [setting, home, away] of [
      ['own', 5, 1],
      ['home', 5, 5],
      ['lower', 1, 1],
      ['higher', 5, 5]
    ] as const) {
      const rules = await between(setting)
      expect(rules.homeRunLimit, setting).deep.equals({ home, away })
      expect(rules.pending, setting).deep.equals([])
    }
    const asked = await between('choose')
    expect(asked.pending).deep.equals(['homeRuns'])
    expect(asked.homeRunLimit).deep.equals({ home: 5, away: 1 })
    // Two teams of one division are never asked about.
    expect((await loadGameRules(live(), 'gam_same')).pending).deep.equals([])

    await run("update games set home_run_rule = 'lower' where id = 'gam_pair'")
    const answered = await loadGameRules(live(), 'gam_pair')
    expect(answered).deep.include({ pending: [], answer: 'lower' })
    expect(answered.homeRunLimit).deep.equals({ home: 1, away: 1 })
    // An answer stays the game's, and counts only while the league asks.
    expect((await between('own')).homeRunLimit).deep.equals({
      home: 5,
      away: 1
    })
    expect(await between('choose', 'baseball')).deep.equals(BASEBALL_GAME_RULES)
  })

  it('gives a scorer the rules of a game swapped as well: as the server resolves them once it is', async function () {
    await league('lea_ways', { set: 'ipride', betweenDivisions: 'choose' })
    await season('szn_ways', 'lea_ways')
    await division(
      'div_ways_a',
      'lea_ways',
      { homeRunLimit: 5, fielders: 9, startCount: '0-0' },
      'szn_ways'
    )
    await division(
      'div_ways_b',
      'lea_ways',
      { set: 'usaSoftball', homeRunLimit: 1 },
      'szn_ways'
    )
    await division('div_ways_c', 'lea_ways', { set: 'baseball' }, 'szn_ways')
    for (const each of ['a', 'b', 'c']) {
      await team(`tem_ways_${each}`, 'lea_ways')
      await join(`div_ways_${each}`, `tem_ways_${each}`)
    }
    await team('tem_ways_a2', 'lea_ways')
    await join('div_ways_a', 'tem_ways_a2')
    // Across leagues each side keeps the division the game names for it.
    await league('lea_ways_far', { set: 'ipride', homeRunLimit: 2 })
    await division('div_ways_far', 'lea_ways_far')
    await team('tem_ways_far', 'lea_ways_far')
    await join('div_ways_far', 'tem_ways_far')

    let made = 0
    for (const [home, away, cross] of [
      ['a', 'b'],
      ['a', 'a2'],
      ['a', 'c'],
      ['c', 'a'],
      ['a', 'far', 'div_ways_far']
    ])
      for (const answer of [null, 'own', 'home', 'lower', 'higher']) {
        const id = `gam_ways_${made++}`
        await game(id, `tem_ways_${home}`, `tem_ways_${away}`, 'div_ways_a')
        await run(
          'update games set home_run_rule = $1, cross_division_id = $2 where id = $3',
          [answer, cross ?? null, id]
        )
        const both = await bothWays(id, true)
        expect(both.rules).deep.equals(await loadGameRules(live(), id))
        expect(await bothWays(id, false)).deep.equals({
          rules: both.rules
        })
        // As the swap writes the row.
        await run(
          `update games set home_team_id = away_team_id, away_team_id = home_team_id,
            division_id = coalesce(cross_division_id, division_id),
            cross_division_id = case when cross_division_id is null then null else division_id end
          where id = $1`,
          [id]
        )
        const after = await loadGameRules(live(), id)
        expect(both.swappedRules, `${home} ${away} ${answer}`).deep.equals(
          after
        )
      }
  })

  it('serves no other rules where neither order is softball, and for a locked game those it would take after a reset', async function () {
    await team('tem_ball_one')
    await team('tem_ball_two')
    await game('gam_ways_ball', 'tem_ball_one', 'tem_ball_two', null)
    expect(await bothWays('gam_ways_ball', true)).deep.equals({
      rules: BASEBALL_GAME_RULES
    })
    await lockGameRules(live(), 'gam_ways_ball', null)
    expect(await bothWays('gam_ways_ball', true)).deep.equals({
      rules: BASEBALL_GAME_RULES
    })

    await game('gam_ways_lock', 'tem_home', 'tem_away', 'div_a')
    const posted = gameOf(ipride({ homeRunLimit: 2 }))
    await lockGameRules(live(), 'gam_ways_lock', posted)
    const locked = await bothWays('gam_ways_lock', true)
    expect(locked.rules).deep.equals(posted)
    expect(locked.swappedRules?.homeRunLimit).deep.equals({ home: 3, away: 5 })
  })

  it('takes a lineup’s rules from the lock its row carries, reading none, and reads those of a game not locked', async function () {
    await game('gam_context', 'tem_home', 'tem_away', 'div_a')
    const row = {
      id: 'gam_context',
      home_team_id: 'tem_home',
      away_team_id: 'tem_away'
    }
    const own = await loadGameRules(live(), row.id)
    expect((await lineupContext(live(), row)).rules).deep.equals(own)
    // Not the game's: only the row handed over says so.
    const held = gameOf(ipride({ homeRunLimit: 7 }))
    expect(
      (
        await lineupContext(live(), {
          ...row,
          locked_rules: held,
          locked_at: new Date(0)
        })
      ).rules
    ).deep.equals(held)
  })

  it('takes the game’s division for a guest team', async function () {
    await team('tem_guest', null, { set: 'baseball' })
    await game('gam_guest', 'tem_home', 'tem_guest', 'div_a')
    const guest = await resolvedGame(live(), 'gam_guest')
    expect(guest.rules.homeRunLimit).deep.equals({ home: 5, away: 5 })
    expect(guest.divisions.away).equals('div_a')
    // With no division, each team has its own rules.
    await game('gam_open', 'tem_guest', 'tem_home', null)
    const open = await resolvedGame(live(), 'gam_open')
    expect(open.rules).deep.equals(BASEBALL_GAME_RULES)
    expect(open.divisions).deep.equals({ home: null, away: null })
  })

  it('takes a crossover’s visitor through its own division, wherever the game counts', async function () {
    // Another league's division, as the Auto-Scheduler pairs across leagues.
    await league('lea_far', { set: 'ipride', betweenDivisions: 'lower' })
    await division('div_far', 'lea_far', { homeRunLimit: 2 })
    await team('tem_far', 'lea_far')
    await join('div_far', 'tem_far')
    await game('gam_cross', 'tem_home', 'tem_far', 'div_a')
    const cross = async (
      crossDivisionId: string | null,
      countsInBoth: boolean
    ): Promise<ResolvedGame> => {
      await run(
        "update games set cross_division_id = $1, counts_in_both = $2 where id = 'gam_cross'",
        [crossDivisionId, countsInBoth]
      )
      return await resolvedGame(live(), 'gam_cross')
    }
    for (const countsInBoth of [true, false]) {
      const { rules, divisions } = await cross('div_far', countsInBoth)
      // Two leagues share no setting: each team has its own limit.
      expect(rules.homeRunLimit).deep.equals({ home: 5, away: 2 })
      expect(divisions).deep.equals({ home: 'div_a', away: 'div_far' })
    }
    // Its division deleted, the visitor falls back as a guest does.
    const fallen = await cross(null, false)
    expect(fallen.rules.homeRunLimit).deep.equals({ home: 5, away: 5 })
    expect(fallen.divisions.away).equals('div_a')
  })

  it('keeps a locked game’s rules after its league changes, and never resolves a lock that no longer checks', async function () {
    await league('lea_lock', { set: 'ipride', homeRunLimit: 1 })
    await team('tem_lock', 'lea_lock')
    await team('tem_lock2', 'lea_lock')
    await game('gam_locked', 'tem_lock', 'tem_lock2', null)
    const locked = await lockGameRules(live(), 'gam_locked', null)
    expect(locked).deep.equals(gameOf(ipride({ homeRunLimit: 1 })))
    await run("update leagues set game_rules = null where id = 'lea_lock'")
    expect(await gameRulesState(live(), 'gam_locked')).deep.equals({
      locked: true,
      rules: locked
    })
    expect((await resolvedGame(live(), 'gam_locked')).rules).deep.equals(
      BASEBALL_GAME_RULES
    )

    // A lock written before a setting was added keeps all it holds, and takes
    // its set's own value for that one; locking again writes nothing.
    const { fielders: _fielders, ...older } = ipride({ homeRunLimit: 1 })
    const olderLock = JSON.stringify({ ...locked, rules: older })
    await run("update games set locked_rules = $1 where id = 'gam_locked'", [
      olderLock
    ])
    expect(await loadGameRules(live(), 'gam_locked')).deep.equals(locked)
    expect(
      await lockGameRules(live(), 'gam_locked', BASEBALL_GAME_RULES)
    ).deep.equals(locked)
    expect((await lockedRow('gam_locked')).locked_rules).deep.equals(
      JSON.parse(olderLock)
    )

    // One that does not read at all is Baseball, and still locked.
    await run("update games set locked_rules = $1 where id = 'gam_locked'", [
      JSON.stringify('nonsense')
    ])
    expect(await gameRulesState(live(), 'gam_locked')).deep.equals({
      locked: true,
      rules: BASEBALL_GAME_RULES
    })
  })

  it('locks a game once, with the divisions it resolves to: a second lock answers the first', async function () {
    await game('gam_twice', 'tem_home', 'tem_away', 'div_a')
    expect((await gameRulesState(live(), 'gam_twice')).locked).equals(false)
    expect(
      await lockGameRules(live(), 'gam_twice', BASEBALL_GAME_RULES)
    ).deep.equals(BASEBALL_GAME_RULES)
    expect(await lockedRow('gam_twice')).deep.include({
      home_division_id: 'div_a',
      away_division_id: 'div_b'
    })
    // A caller that read the row before the first lock does not overwrite it.
    expect(
      await lockGameRules(live(), 'gam_twice', null, {
        locked_rules: null,
        locked_at: null
      })
    ).deep.equals(BASEBALL_GAME_RULES)
    expect(await loadGameRules(live(), 'gam_twice')).deep.equals(
      BASEBALL_GAME_RULES
    )
  })

  it('stores the answer a save brings, and refuses a save with another once one is stored', async function () {
    await league('lea_ask', { set: 'ipride', betweenDivisions: 'choose' })
    await season('szn_ask', 'lea_ask')
    await division('div_five', 'lea_ask', { homeRunLimit: 5 }, 'szn_ask')
    await division('div_one', 'lea_ask', { homeRunLimit: 1 }, 'szn_ask')
    await team('tem_five', 'lea_ask')
    await team('tem_one', 'lea_ask')
    await join('div_five', 'tem_five')
    await join('div_one', 'tem_one')
    const ruleOf = async (id: string): Promise<string | null> =>
      (
        await live()
          .selectFrom('games')
          .select('home_run_rule')
          .where('id', '=', id)
          .executeTakeFirstOrThrow()
      ).home_run_rule

    await game('gam_first', 'tem_five', 'tem_one', 'div_five')
    const asked = await loadGameRules(live(), 'gam_first')
    const lower = answeredRules(asked, 'lower')
    expect(await lockGameRules(live(), 'gam_first', lower)).deep.equals(lower)
    expect(await ruleOf('gam_first')).equals('lower')

    // Another scorer's answer came first.
    await game('gam_second', 'tem_five', 'tem_one', 'div_five')
    await run("update games set home_run_rule = 'home' where id = 'gam_second'")
    const refused = await lockGameRules(live(), 'gam_second', lower).then(
      () => null,
      (caught: unknown) => caught
    )
    expect(refused).instanceOf(HttpError)
    expect((refused as HttpError).status).equals(409)
    expect((refused as HttpError).details).deep.include({
      reason: 'rulesChanged',
      rules: answeredRules(asked, 'home')
    })
    expect((await lockedRow('gam_second')).locked_rules).equals(null)
    expect(await ruleOf('gam_second')).equals('home')
    // The higher limit is the home team's here: it folds the same, so the
    // save is taken, and the game's answer is still the first.
    const first = answeredRules(asked, 'home')
    expect(
      await lockGameRules(live(), 'gam_second', answeredRules(asked, 'higher'))
    ).deep.equals(first)
    expect((await lockedRow('gam_second')).locked_rules).deep.equals(first)
    expect(await ruleOf('gam_second')).equals('home')

    // A save with no answer, from a scorer never asked, is not refused for it.
    await game('gam_unasked', 'tem_five', 'tem_one', 'div_five')
    await run(
      "update games set home_run_rule = 'home' where id = 'gam_unasked'"
    )
    expect(
      await lockGameRules(live(), 'gam_unasked', BASEBALL_GAME_RULES)
    ).deep.equals(BASEBALL_GAME_RULES)
    expect(await ruleOf('gam_unasked')).equals('home')
  })

  it('answers not found for a game that does not exist', async function () {
    for (const read of [loadGameRules, resolvedGame, gameRulesState]) {
      const error = await read(live(), 'gam_missing').then(
        () => null,
        (caught: unknown) => caught
      )
      expect(error).instanceOf(HttpError)
      expect((error as HttpError).status).equals(404)
    }
  })
})
