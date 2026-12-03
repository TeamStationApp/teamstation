import { expect } from 'chai'
import { Kysely, PostgresDialect } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import { HttpError } from '../../common/errors'
import { BASEBALL_GAME_RULES } from '../../common/gameRules/forGame'
import { migrations } from '../../migrate/migrations'
import {
  createMigratedDatabase,
  dropScratchDatabase,
  testDatabaseUrl,
  testDatabaseUrlOf
} from '../../migrate/testDatabase'
import type { Database } from '../db/database'
import { groupGameRules } from './chain'
import {
  gameRulesState,
  loadGameRules,
  resolvedRulesForGame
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
  const season = async (
    id: string,
    leagueId: string,
    startsOn: string,
    rules?: unknown
  ): Promise<void> => {
    await run(
      `insert into seasons (id, league_id, name, starts_on, ends_on, timezone, game_rules)
      values ($1, $2, $3, $4, ($4::date + 60), 'UTC', $5)`,
      [id, leagueId, `Demo ${id}`, startsOn, json(rules)]
    )
  }
  const division = async (
    id: string,
    divisionName: string,
    place: { leagueId: string; seasonId: string } | null,
    rules?: unknown
  ): Promise<void> => {
    await run(
      `insert into divisions (id, league_id, season_id, name, year, starts_on, ends_on, timezone, game_rules)
      values ($1, $2, $3, $4, 2027, '2027-03-01', '2027-05-31', 'UTC', $5)`,
      [
        id,
        place?.leagueId ?? null,
        place?.seasonId ?? null,
        divisionName,
        json(rules)
      ]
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
    divisionId: string | null,
    rules?: unknown
  ): Promise<void> => {
    await run(
      `insert into games (id, home_team_id, away_team_id, division_id, start_at, game_rules)
      values ($1, $2, $3, $4, '2027-04-01T18:00:00Z', $5)`,
      [id, home, away, divisionId, json(rules)]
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

    // One season of an iPride C league, ten fielders, whose division A plays
    // iPride A and division B lifts its home-run limit to 3.
    await league('lea_one', { preset: 'ipride.C' })
    await season('szn_one', 'lea_one', '2027-03-01', {
      overrides: { fielders: 10 }
    })
    const one = { leagueId: 'lea_one', seasonId: 'szn_one' }
    await division('div_a', 'Demo A', one, { preset: 'ipride.A' })
    await division('div_b', 'Demo B', one, { overrides: { homeRunLimit: 3 } })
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

  it('resolves the away side through the division it plays in, not the one the game is filed in', async function () {
    const rules = await loadGameRules(live(), 'gam_across')
    // Home: league iPride C, season ten fielders, division A iPride A.
    expect(rules.presetId).equals('ipride.A')
    expect(rules.rules.fielders).equals(10)
    // Away: league iPride C, season ten fielders, division B's limit of 3.
    expect(rules.homeRunLimit).deep.equals({ home: 5, away: 3 })
    expect(rules.rules.homeRunLimit).equals(5)
    expect(rules).to.include({ runsPerHalfInning: null, exhibition: false })
    expect(rules.pending).deep.equals([])
    expect(rules.divisions).deep.equals({
      home: { id: 'div_a', class: 'A' },
      away: { id: 'div_b', class: 'C' }
    })
  })

  it('gives each snapshot division its preset’s class, or its own name under a preset with none', async function () {
    await division('div_lone', 'Demo Lone', null, {
      overrides: { homeRunLimit: 2 }
    })
    // The teams’ league plays iPride, which a league-less division never reads.
    await league('lea_teams', { preset: 'ipride.A' })
    await team('tem_lone_home', 'lea_teams')
    await team('tem_lone_away', 'lea_teams')
    await join('div_lone', 'tem_lone_home')
    await join('div_lone', 'tem_lone_away')
    await game('gam_lone', 'tem_lone_home', 'tem_lone_away', 'div_lone')
    const rules = await loadGameRules(live(), 'gam_lone')
    expect(rules.presetId).equals('baseball')
    expect(rules.homeRunLimit).deep.equals({ home: 2, away: 2 })
    expect(rules.rules.fielders).equals(9)
    expect(rules.divisions).deep.equals({
      home: { id: 'div_lone', class: 'Demo Lone' },
      away: { id: 'div_lone', class: 'Demo Lone' }
    })
    const across = await loadGameRules(live(), 'gam_across')
    expect(across.divisions.home?.class).equals('A')
    expect(across.divisions.away?.class).equals('C')
  })

  it('resolves a team’s own rules through the division that starts latest', async function () {
    await league('lea_two', null)
    await season('szn_spring', 'lea_two', '2027-03-01')
    await season('szn_fall', 'lea_two', '2027-09-01')
    await division(
      'div_spring',
      'Demo Spring',
      { leagueId: 'lea_two', seasonId: 'szn_spring' },
      { preset: 'ipride.A' }
    )
    await division(
      'div_fall',
      'Demo Fall',
      { leagueId: 'lea_two', seasonId: 'szn_fall' },
      { preset: 'ipride.C' }
    )
    await team('tem_both', 'lea_two', { overrides: { stealing: true } })
    await join('div_spring', 'tem_both')
    await join('div_fall', 'tem_both')
    const rules = await groupGameRules(live(), { kind: 'team', id: 'tem_both' })
    expect(rules.presetId).equals('ipride.C')
    expect(rules.source.homeRunLimit).deep.equals({
      level: 'division',
      kind: 'preset'
    })
    expect(rules.rules.stealing).equals(true)
    expect(rules.source.stealing).deep.equals({
      level: 'team',
      kind: 'override'
    })
    // Once it leaves the fall division, the spring one is its own.
    await run(
      "update division_teams set active = false where team_id = 'tem_both' and division_id = 'div_fall'"
    )
    expect(
      (await groupGameRules(live(), { kind: 'team', id: 'tem_both' })).presetId
    ).equals('ipride.A')
  })

  it('resolves a team in no division through its league', async function () {
    await league('lea_three', { preset: 'ipride.A' })
    await team('tem_loose', 'lea_three', { overrides: { stealing: true } })
    const rules = await groupGameRules(live(), {
      kind: 'team',
      id: 'tem_loose'
    })
    expect(rules.presetId).equals('ipride.A')
    expect(rules.rules.homeRunLimit).equals(5)
    expect(rules.source.homeRunLimit).deep.equals({
      level: 'league',
      kind: 'preset'
    })
    expect(rules.source.stealing).deep.equals({
      level: 'team',
      kind: 'override'
    })
    await team('tem_alone')
    expect(
      (await groupGameRules(live(), { kind: 'team', id: 'tem_alone' })).presetId
    ).equals('baseball')
  })

  it('applies the season’s pair, and leaves a choice pending until the game answers it', async function () {
    await league('lea_pairs', null)
    await season('szn_pairs', 'lea_pairs', '2027-03-01')
    const pairs = { leagueId: 'lea_pairs', seasonId: 'szn_pairs' }
    await division('div_p', 'Demo P', pairs, { preset: 'ipride.A' })
    await division('div_q', 'Demo Q', pairs, { preset: 'ipride.C' })
    await team('tem_p', 'lea_pairs')
    await team('tem_q', 'lea_pairs')
    await join('div_p', 'tem_p')
    await join('div_q', 'tem_q')
    await game('gam_pair', 'tem_p', 'tem_q', 'div_p')
    const setPairs = async (value: unknown): Promise<void> => {
      await run(
        "update seasons set division_pairs = $1 where id = 'szn_pairs'",
        [JSON.stringify(value)]
      )
    }

    expect((await loadGameRules(live(), 'gam_pair')).homeRunLimit).deep.equals({
      home: 5,
      away: 1
    })
    await setPairs([
      {
        a: 'div_q',
        b: 'div_p',
        homeRuns: 'lower',
        runLimit: { runs: 5 },
        exhibition: true
      }
    ])
    const lower = await loadGameRules(live(), 'gam_pair')
    expect(lower.homeRunLimit).deep.equals({ home: 1, away: 1 })
    expect(lower.rules.homeRunLimit).equals(1)
    expect(lower.runsPerHalfInning).deep.equals({
      runs: 5,
      innings: 'all',
      exemptLastAndExtra: false
    })
    expect(lower.exhibition).equals(true)

    await setPairs([
      { a: 'div_p', b: 'div_q', homeRuns: 'choose', runLimit: 'off' }
    ])
    const pending = await loadGameRules(live(), 'gam_pair')
    expect(pending.pending).deep.equals(['homeRuns'])
    expect(pending.homeRunLimit).deep.equals({ home: 5, away: 1 })
    expect(pending.exhibition).equals(false)

    await run("update games set game_rules = $1 where id = 'gam_pair'", [
      JSON.stringify({ choices: { homeRuns: 'higher' } })
    ])
    const answered = await loadGameRules(live(), 'gam_pair')
    expect(answered.pending).deep.equals([])
    expect(answered.choices).deep.equals({ homeRuns: 'higher' })
    expect(answered.homeRunLimit).deep.equals({ home: 5, away: 5 })
  })

  it('falls back to the game’s division for a guest team, and to each team’s own rules for a game with no division', async function () {
    await team('tem_guest', null, { overrides: { stealing: true } })
    await game('gam_guest', 'tem_home', 'tem_guest', 'div_a')
    const guest = await loadGameRules(live(), 'gam_guest')
    expect(guest.homeRunLimit).deep.equals({ home: 5, away: 5 })
    expect(guest.divisions.away).deep.equals({ id: 'div_a', class: 'A' })
    expect(guest.rules.fielders).equals(10)

    await game('gam_open', 'tem_loose', 'tem_alone', null)
    const open = await loadGameRules(live(), 'gam_open')
    expect(open.presetId).equals('ipride.A')
    expect(open.homeRunLimit).deep.equals({ home: 5, away: null })
    expect(open.divisions).deep.equals({ home: null, away: null })
    expect(open.exhibition).equals(false)
  })

  it('resolves a crossover’s visitor through its own division, wherever the game counts', async function () {
    // Another league's division, as the Auto-Scheduler pairs across leagues.
    await league('lea_far', { preset: 'ipride.C' })
    await season('szn_far', 'lea_far', '2027-03-01')
    const far = { leagueId: 'lea_far', seasonId: 'szn_far' }
    await division('div_far', 'Demo Far', far, {
      overrides: { homeRunLimit: 2 }
    })
    await team('tem_far', 'lea_far')
    await join('div_far', 'tem_far')
    await game('gam_cross', 'tem_home', 'tem_far', 'div_a')
    const cross = async (
      crossDivisionId: string | null,
      countsInBoth: boolean
    ): Promise<void> => {
      await run(
        "update games set cross_division_id = $1, counts_in_both = $2 where id = 'gam_cross'",
        [crossDivisionId, countsInBoth]
      )
    }

    for (const countsInBoth of [true, false]) {
      await cross('div_far', countsInBoth)
      const rules = await loadGameRules(live(), 'gam_cross')
      expect(rules.homeRunLimit).deep.equals({ home: 5, away: 2 })
      expect(rules.divisions).deep.equals({
        home: { id: 'div_a', class: 'A' },
        away: { id: 'div_far', class: 'C' }
      })
    }

    // Its division deleted, the visitor falls back as a guest does.
    await cross(null, false)
    const fallen = await loadGameRules(live(), 'gam_cross')
    expect(fallen.homeRunLimit).deep.equals({ home: 5, away: 5 })
    expect(fallen.divisions.away).deep.equals({ id: 'div_a', class: 'A' })
  })

  it('applies a game’s own override to both sides', async function () {
    await game('gam_override', 'tem_home', 'tem_away', 'div_a', {
      overrides: { homeRunLimit: 7, stealing: false }
    })
    const rules = await loadGameRules(live(), 'gam_override')
    expect(rules.homeRunLimit).deep.equals({ home: 7, away: 7 })
    expect(rules.rules.stealing).equals(false)
    expect(rules.presetId).equals('ipride.A')
  })

  it('keeps a locked game’s rules after its league changes, and never resolves a lock that no longer checks', async function () {
    await game('gam_locked', 'tem_home', 'tem_away', 'div_a')
    const locked = await lockGameRules(live(), 'gam_locked', null)
    expect(locked.homeRunLimit).deep.equals({ home: 5, away: 3 })
    expect(locked.rules.fielders).equals(10)
    await run("update leagues set game_rules = $1 where id = 'lea_one'", [
      JSON.stringify({ preset: 'baseball' })
    ])
    await run("update divisions set game_rules = null where id = 'div_a'")
    expect(await loadGameRules(live(), 'gam_locked')).deep.equals(locked)
    expect(await gameRulesState(live(), 'gam_locked')).deep.equals({
      locked: true,
      rules: locked
    })
    const resolved = await resolvedRulesForGame(live(), 'gam_locked')
    expect(resolved.presetId).equals('baseball')
    expect(resolved.homeRunLimit).deep.equals({ home: null, away: 3 })

    // A lock written before a switch was added keeps all it holds, and
    // takes Baseball's for that switch; locking again writes nothing.
    const { fielders: _fielders, ...older } = locked.rules
    const olderLock = JSON.stringify({ ...locked, rules: older })
    await run("update games set locked_rules = $1 where id = 'gam_locked'", [
      olderLock
    ])
    const kept = {
      ...locked,
      rules: { ...locked.rules, fielders: BASEBALL_GAME_RULES.rules.fielders }
    }
    expect(await loadGameRules(live(), 'gam_locked')).deep.equals(kept)
    expect(
      await lockGameRules(live(), 'gam_locked', BASEBALL_GAME_RULES)
    ).deep.equals(kept)
    const stored = await live()
      .selectFrom('games')
      .select('locked_rules')
      .where('id', '=', 'gam_locked')
      .executeTakeFirstOrThrow()
    expect(stored.locked_rules).deep.equals(JSON.parse(olderLock))

    // One that does not read at all is Baseball, and still locked.
    await run("update games set locked_rules = $1 where id = 'gam_locked'", [
      JSON.stringify('nonsense')
    ])
    expect(await gameRulesState(live(), 'gam_locked')).deep.equals({
      locked: true,
      rules: BASEBALL_GAME_RULES
    })
  })

  it('locks a game once: a second lock answers the first', async function () {
    await game('gam_twice', 'tem_home', 'tem_away', 'div_a')
    expect((await gameRulesState(live(), 'gam_twice')).locked).equals(false)
    // The posted rules lock, with the divisions the game resolves to.
    const posted = {
      ...BASEBALL_GAME_RULES,
      divisions: (await resolvedRulesForGame(live(), 'gam_twice')).divisions
    }
    const first = await lockGameRules(live(), 'gam_twice', BASEBALL_GAME_RULES)
    expect(first).deep.equals(posted)
    // A caller that read the row before the first lock does not overwrite it.
    expect(
      await lockGameRules(live(), 'gam_twice', null, {
        locked_rules: null,
        locked_at: null
      })
    ).deep.equals(posted)
    expect(await loadGameRules(live(), 'gam_twice')).deep.equals(posted)
  })

  it('answers not found for a game that does not exist', async function () {
    for (const read of [loadGameRules, resolvedRulesForGame, gameRulesState]) {
      const error = await read(live(), 'gam_missing').then(
        () => null,
        (caught: unknown) => caught
      )
      expect(error).instanceOf(HttpError)
      expect((error as HttpError).status).equals(404)
    }
  })
})
