import {
  type Expression,
  type Kysely,
  type RawBuilder,
  sql,
  type SqlBool
} from 'kysely'

import type { Database } from '../db/database'

/**
 * Where a game counts, beyond the division it is filed in.
 *
 * A team plays in at most one division of a season (`135thinSeasons`), and a
 * game is filed in one division. A game between teams of two divisions of a
 * season counts in each team's own division: it is on both divisions'
 * schedules, and each team's lines count in its own division's figures.
 * Every SQL fragment that reads a division's season for that lives here.
 */

/**
 * The division a line for `team` counts in, for a game filed in
 * `gameDivision`: the team's active division in the season of the game's
 * division, or the game's division itself when that division has no season
 * (no league), when the team has no division in that season (an external or
 * unplaced team), or when there is no team (a credit naming none). A game
 * with no division counts in none.
 *
 * The SQL form of `teamDivisionForGame` (`teamDivision.ts`), with the game's
 * division in place of its null: wherever that answers a division, this
 * answers the same one.
 */
export function statDivision(
  team: Expression<unknown>,
  gameDivision: Expression<unknown> = sql.ref('games.division_id')
): RawBuilder<string | null> {
  // The aliases are this fragment's own, so no query it is put in shadows
  // them, or they it.
  return sql<string | null>`coalesce((select counted_member.division_id
    from division_teams counted_member
    join divisions counted_division on counted_division.id = counted_member.division_id
    join divisions counted_game on counted_game.id = ${gameDivision}
   where counted_member.team_id = ${team} and counted_member.active
     and counted_game.season_id is not null
     and counted_division.season_id = counted_game.season_id
   order by counted_member.division_id limit 1), ${gameDivision})`
}

/**
 * Whether a `games` row is listed in one of `divisionIds`: filed in one of
 * them, or a game of one of their active teams filed in another division of
 * the same season. A division with no season lists only its own games, and
 * an empty list lists none.
 *
 * Each arm compares an indexed column of `games` with a fixed list, so only
 * the divisions' own teams' games are checked for their season.
 */
export function listedIn(divisionIds: readonly string[]): RawBuilder<SqlBool> {
  const ids = [...divisionIds]
  const teams = sql`array(select team_id from division_teams
    where division_id = any(${ids}::text[]) and active)`
  return sql<SqlBool>`(games.division_id = any(${ids}::text[])
    or ((games.home_team_id = any(${teams}) or games.away_team_id = any(${teams}))
      and exists (select 1 from division_teams listed_member
        join divisions listed_division on listed_division.id = listed_member.division_id
        join divisions listed_game on listed_game.id = games.division_id
       where listed_member.division_id = any(${ids}::text[]) and listed_member.active
         and listed_member.team_id in (games.home_team_id, games.away_team_id)
         and listed_game.season_id = listed_division.season_id)))`
}

/** A game's teams and the division it is filed in, as its row names them. */
export interface GameTeamsRow {
  home_team_id: string
  away_team_id: string
  division_id: string | null
}

/** The division each team of a game counts it in (`statDivision`). */
export async function gameTeamDivisions(
  db: Kysely<Database>,
  game: GameTeamsRow
): Promise<{ home: string | null; away: string | null }> {
  const division = sql.val<string | null>(game.division_id)
  return await db
    .selectNoFrom([
      statDivision(sql.val(game.home_team_id), division).as('home'),
      statDivision(sql.val(game.away_team_id), division).as('away')
    ])
    .executeTakeFirstOrThrow()
}

/**
 * Every division a game counts in: the one it is filed in and each team's,
 * once each. A game with no division counts in none.
 */
export async function countedIn(
  db: Kysely<Database>,
  game: GameTeamsRow
): Promise<string[]> {
  const { home, away } = await gameTeamDivisions(db, game)
  return [
    ...new Set(
      [game.division_id, home, away].filter((id): id is string => id != null)
    )
  ]
}
