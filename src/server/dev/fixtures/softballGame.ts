import { sql, type Transaction } from 'kysely'

import type { DivisionPair } from '../../../common/gameRules/pairs'
import type { StoredGameRules } from '../../../common/gameRules/stored'
import { makeId } from '../../../common/ids'
import type { StoredDefaultLineup } from '../../../common/scoring/lineupHistory'
import { ALL_POSITIONS } from '../../../common/scoring/state'
import type { Database } from '../../db/database'
import { ensureGumboId, insertUser } from '../../users/insertUser'
import { joinTeam } from '../lineupFixture'
import {
  createAccount,
  type FixtureAccount,
  type FixtureManifest,
  type WorldContext
} from './accounts'

const WORLD = 'softball-game'

/** The world's four people, by role, with major leaguers' names. */
const PEOPLE = {
  scorekeeper: { first: 'Alex', last: 'Cora' },
  coach: { first: 'Aaron', last: 'Boone' },
  reader: { first: 'Derek', last: 'Jeter' },
  leagueAdmin: { first: 'Brian', last: 'Cashman' }
}

/** A ten-fielder lineup: the nine, then the short fielder. */
export const TEN_FIELDERS = ALL_POSITIONS.filter(position => position !== 'EF')

/** The world's divisions: each one's manifest key, name and stored rules. */
const DIVISIONS = {
  divisionC: { name: 'Division C', rules: null },
  divisionA: { name: 'Division A', rules: { preset: 'ipride.A' } },
  divisionB: { name: 'Division B', rules: { preset: 'ipride.B' } }
} as const satisfies Record<
  string,
  { name: string; rules: StoredGameRules | null }
>

type DivisionKey = keyof typeof DIVISIONS

/** The world's teams: each one's manifest key, name, division and players. */
const TEAMS = {
  hostsC: {
    name: 'Hosts C',
    division: 'divisionC',
    players: [
      'Ohtani',
      'Lindor',
      'Alonso',
      'Nimmo',
      'Marte',
      'McNeil',
      'Escobar',
      'Canha',
      'Senga',
      'Soto'
    ]
  },
  visitorsC: {
    name: 'Visitors C',
    division: 'divisionC',
    players: [
      'Judge',
      'Altuve',
      'Bregman',
      'Alvarez',
      'Tucker',
      'Pena',
      'Diaz',
      'Maldonado',
      'Valdez',
      'Springer'
    ]
  },
  visitorsA: {
    name: 'Visitors A',
    division: 'divisionA',
    players: [
      'Betts',
      'Freeman',
      'Muncy',
      'Smith',
      'Hernandez',
      'Taylor',
      'Rojas',
      'Outman',
      'Kershaw',
      'Lux'
    ]
  },
  bees: {
    name: 'Bees',
    division: 'divisionB',
    players: [
      'Acuna',
      'Albies',
      'Riley',
      'Olson',
      'Ozuna',
      'Harris',
      'Murphy',
      'Arcia',
      'Fried',
      'Rosario'
    ]
  }
} as const satisfies Record<
  string,
  { name: string; division: DivisionKey; players: readonly string[] }
>

type TeamKey = keyof typeof TEAMS

/**
 * The world's games, away at home, each filed in the home team's division:
 * `ownRules` stores rules of its own for the Game rules sheet.
 */
const GAMES = {
  cVsC: { away: 'visitorsC', home: 'hostsC', rules: null },
  cVsA: { away: 'visitorsA', home: 'hostsC', rules: null },
  aVsB: { away: 'bees', home: 'visitorsA', rules: null },
  ownRules: {
    away: 'visitorsC',
    home: 'hostsC',
    rules: { preset: 'ipride.C', overrides: { ballsForWalk: 3 } }
  }
} as const satisfies Record<
  string,
  { away: TeamKey; home: TeamKey; rules: StoredGameRules | null }
>

/** The rules between two of the league's divisions, by their keys. */
const PAIRS: Array<
  Omit<DivisionPair, 'a' | 'b'> & { a: DivisionKey; b: DivisionKey }
> = [
  {
    a: 'divisionC',
    b: 'divisionA',
    homeRuns: 'home',
    runLimit: { runs: 5 },
    exhibition: true
  },
  {
    a: 'divisionA',
    b: 'divisionB',
    homeRuns: 'choose',
    runLimit: 'off',
    exhibition: false
  }
]

const STARTS_ON = '2026-03-01'
const ENDS_ON = '2026-05-31'

/**
 * A league's three divisions under one term (the row that joins them and
 * holds their pairs), each with its stored rules: the ids by key.
 */
async function addDivisions(
  trx: Transaction<Database>,
  leagueId: string,
  nonce: string
): Promise<Record<DivisionKey, string>> {
  const ids = Object.fromEntries(
    Object.keys(DIVISIONS).map(key => [key, makeId('division')])
  ) as Record<DivisionKey, string>
  const termId = makeId('season')
  await trx
    .insertInto('seasons')
    .values({
      id: termId,
      league_id: leagueId,
      name: `Softball ${nonce}`,
      starts_on: STARTS_ON,
      ends_on: ENDS_ON,
      timezone: 'America/Los_Angeles',
      division_pairs: JSON.stringify(
        PAIRS.map(pair => ({ ...pair, a: ids[pair.a], b: ids[pair.b] }))
      )
    })
    .execute()
  for (const [key, division] of Object.entries(DIVISIONS)) {
    await trx
      .insertInto('divisions')
      .values({
        id: ids[key as DivisionKey],
        league_id: leagueId,
        season_id: termId,
        name: division.name,
        year: 2026,
        starts_on: STARTS_ON,
        ends_on: ENDS_ON,
        game_rules:
          division.rules == null ? null : JSON.stringify(division.rules)
      })
      .execute()
  }
  return ids
}

/** A team's ten players, in batting order: user and gumbo ids. */
interface Players {
  userIds: string[]
  gumboIds: number[]
}

/**
 * Ten players on the team, each with a gumbo id, wearing 1 to 10 and
 * batting right (so a spec's hit starts where it expects): the first nine
 * prefer P to RF and the tenth SF. The team's default lineup bats them
 * one to ten and fields them at P to RF and SF, so a game opens with ten
 * batters and a pitcher.
 */
async function addPlayers(
  trx: Transaction<Database>,
  teamId: string,
  names: readonly string[]
): Promise<Players> {
  const players: Players = { userIds: [], gumboIds: [] }
  for (const [i, last] of names.entries()) {
    const userId = await insertUser(trx, {
      display_name: last,
      last_name: last,
      bats: 'right',
      throws: 'right'
    })
    await trx
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: userId,
        team_id: teamId,
        role: 'member',
        is_player: true,
        jersey: String(i + 1),
        positions: [TEN_FIELDERS[i]]
      })
      .execute()
    players.userIds.push(userId)
    players.gumboIds.push(await ensureGumboId(trx, userId))
  }
  const people = players.gumboIds.map((gumboId, i) => ({
    gumboId,
    jersey: String(i + 1)
  }))
  const lineup: StoredDefaultLineup = {
    lineup: {
      batters: people,
      defense: Object.fromEntries(
        TEN_FIELDERS.map((position, i) => [position, people[i]])
      )
    },
    fromGameId: null,
    setAt: new Date().toISOString()
  }
  await trx
    .updateTable('teams')
    .set({ default_lineup: JSON.stringify(lineup) })
    .where('id', '=', teamId)
    .execute()
  return players
}

/**
 * What the softball rules' scoring specs score, and the stats specs read:
 * an iPride league (`{ preset: 'ipride.C' }`) whose one term holds three
 * divisions, C (the league's preset, class C), A (`ipride.A`) and B
 * (`ipride.B`), and the pairs C–A (the home team's home-run limit, a run
 * limit of 5, an exhibition) and A–B (the home-run limit chosen at game
 * start, no run limit). Hosts C and Visitors C play in C, Visitors A in A
 * and Bees in B, ten players each (`addPlayers`). Four unscored games:
 * `cVsC` (Visitors C at Hosts C), `cVsA` (Visitors A at Hosts C, filed in
 * C), `aVsB` (Bees at Visitors A) and `ownRules` (Visitors C at Hosts C,
 * storing `{ preset: 'ipride.C', overrides: { ballsForWalk: 3 } }`).
 *
 * People: `scorekeeper` keeps score for every team; `coach` coaches Hosts
 * C; `reader` is a member of Hosts C and of the league; `leagueAdmin`
 * administers the league, so may schedule every game in it and set a
 * game's rules, and keeps score for Hosts C. Neither the scorekeeper's nor
 * the coach's flag is the right to schedule.
 *
 * Ids: the games, divisions and teams by their keys, `league`,
 * `hostsLeadoff` (the user id of Hosts C's first batter) and, for each team,
 * `<team>Gumbos`, its players' gumbo ids in batting order. Coach Game asks
 * for scheduling, which waits for the organization cutover a deployed node
 * has made and a fresh stack has not: the world makes it, as `coach-game`
 * does.
 */
export async function runSoftballGame(
  context: WorldContext
): Promise<FixtureManifest> {
  const accounts: Record<string, FixtureAccount> = {}
  for (const [role, person] of Object.entries(PEOPLE))
    accounts[role] = await createAccount(context, WORLD, role, person)
  const ids = await context.db.transaction().execute(async trx => {
    await sql`
      INSERT INTO system_settings (key, value)
      VALUES ('creation.hierarchyReady', 'true')
      ON CONFLICT (key) DO UPDATE SET value = 'true'`.execute(trx)
    const leagueId = makeId('league')
    await trx
      .insertInto('leagues')
      .values({
        id: leagueId,
        name: `Softball League ${context.nonce}`,
        short_name: 'SBL',
        game_rules: JSON.stringify({ preset: 'ipride.C' })
      })
      .execute()
    const divisions = await addDivisions(trx, leagueId, context.nonce)

    const teams = new Map<TeamKey, string>()
    const players = new Map<TeamKey, Players>()
    for (const [key, team] of Object.entries(TEAMS) as Array<
      [TeamKey, (typeof TEAMS)[TeamKey]]
    >) {
      const newTeam = makeId('team')
      const divisionId = divisions[team.division]
      await trx
        .insertInto('teams')
        .values({ id: newTeam, name: team.name, league_id: leagueId })
        .execute()
      await trx
        .insertInto('division_teams')
        .values({ division_id: divisionId, team_id: newTeam })
        .execute()
      await sql`
        INSERT INTO division_team_parents (team_id, division_id)
        VALUES (${newTeam}, ${divisionId})
        ON CONFLICT DO NOTHING`.execute(trx)
      teams.set(key, newTeam)
      players.set(key, await addPlayers(trx, newTeam, team.players))
    }

    const teamId = (key: TeamKey): string => {
      const id = teams.get(key)
      if (id == null) throw new Error(`No team ${key}`)
      return id
    }
    const games: Record<string, string> = {}
    for (const [i, [key, game]] of Object.entries(GAMES).entries()) {
      const gameId = makeId('game')
      await trx
        .insertInto('games')
        .values({
          id: gameId,
          away_team_id: teamId(game.away),
          home_team_id: teamId(game.home),
          division_id: divisions[TEAMS[game.home].division],
          start_at: new Date(Date.now() + (i + 1) * 3600_000),
          venue: 'Softball Field',
          status: 'scheduled',
          game_rules: game.rules == null ? null : JSON.stringify(game.rules)
        })
        .execute()
      games[key] = gameId
    }

    const { scorekeeper, coach, reader, leagueAdmin } = accounts
    for (const team of teams.values())
      await joinTeam(trx, scorekeeper.userId, team, 'scorekeeper')
    await joinTeam(trx, coach.userId, teamId('hostsC'), 'coach')
    await joinTeam(trx, reader.userId, teamId('hostsC'))
    await trx
      .insertInto('league_members')
      .values({
        id: makeId('leagueMember'),
        user_id: reader.userId,
        league_id: leagueId
      })
      .execute()
    await trx
      .insertInto('scope_roles')
      .values([
        {
          id: makeId('scopeRole'),
          user_id: leagueAdmin.userId,
          scope_type: 'league',
          scope_id: leagueId,
          role: 'admin'
        },
        {
          id: makeId('scopeRole'),
          user_id: leagueAdmin.userId,
          scope_type: 'team',
          scope_id: teamId('hostsC'),
          role: 'scorekeeper'
        }
      ])
      .execute()

    return {
      league: leagueId,
      ...games,
      ...divisions,
      ...Object.fromEntries(teams),
      hostsLeadoff: players.get('hostsC')?.userIds[0] ?? '',
      ...Object.fromEntries(
        [...players].map(([key, team]) => [
          `${key}Gumbos`,
          team.gumboIds.join(',')
        ])
      )
    }
  })
  return { world: WORLD, nonce: context.nonce, accounts, ids }
}
