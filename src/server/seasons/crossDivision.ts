import {
  type AliasedRawBuilder,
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
 * A team plays in at most one division of a season (`157thinSeasons`), and a
 * game is filed in one division. A game between teams of two divisions of a
 * season counts in each team's own division: it is on both divisions'
 * schedules, and each team's lines count in its own division's figures.
 * Every SQL fragment that reads a division's season for that lives here.
 *
 * A game the Auto-Scheduler placed between two divisions, a crossover, is
 * filed in its home team's and names its away team's in `cross_division_id`:
 * with `counts_in_both` it counts in each team's of the two, whatever their
 * seasons and leagues, and without it in the one it is filed in, for both.
 * Its row alone answers, so a team that moves later leaves it where it is.
 */

/** The game columns that say where a crossover counts. */
export interface CrossoverRow {
  /** Null for an open side. */
  away_team_id: string | null
  division_id: string | null
  cross_division_id: string | null
  counts_in_both: boolean
}

/**
 * The division a crossover's row says `teamId` counts it in: the one it is
 * filed in, or its away team's where it counts in both. An open side (null)
 * has no team to count it elsewhere, so it is in the one it is filed in. Null
 * for any other game, of which the row says nothing.
 */
export function crossFor(
  game: CrossoverRow,
  teamId: string | null
): string | null {
  if (game.cross_division_id == null) return null
  return game.counts_in_both && teamId != null && teamId === game.away_team_id
    ? game.cross_division_id
    : game.division_id
}

/** `crossFor` in SQL, from the columns of the statement's `games` row. */
function crossSql(team: Expression<unknown>): RawBuilder<string | null> {
  return sql<string | null>`case when games.cross_division_id is null then null
    when games.counts_in_both and ${team} = games.away_team_id then games.cross_division_id
    else games.division_id end`
}

/**
 * The division a line for `team` counts in, for a game filed in
 * `gameDivision`: the team's active division in the season of the game's
 * division, or the game's division itself when that division is in no season
 * (with a league or without), when the team has no division in that season (an external or
 * unplaced team), or when there is no team (a credit naming none). A game
 * with no division counts in none. A crossover's own answer (`cross`) comes
 * first: by default the `games` row's of the statement this is put in, and
 * `crossFor`'s for one that reads no such row.
 *
 * The SQL form of `teamDivisionForGame` (`teamDivision.ts`), with the game's
 * division in place of its null: wherever that answers a division, this
 * answers the same one.
 *
 * A subquery, for a game or two. A read over many lines reads
 * `elsewhereDivisions` once and joins `statDivisionJoin` instead.
 */
export function statDivision(
  team: Expression<unknown>,
  gameDivision: Expression<unknown> = sql.ref('games.division_id'),
  cross: Expression<string | null> = crossSql(team)
): RawBuilder<string | null> {
  // The aliases are this fragment's own, so no query it is put in shadows
  // them, or they it.
  return sql<
    string | null
  >`coalesce(${cross}, (select counted_member.division_id
    from division_teams counted_member
    join divisions counted_division on counted_division.id = counted_member.division_id
    join divisions counted_game on counted_game.id = ${gameDivision}
   where counted_member.team_id = ${team} and counted_member.active
     and counted_game.season_id is not null
     and counted_division.season_id = counted_game.season_id
   order by counted_member.division_id limit 1), ${gameDivision})`
}

/**
 * A team whose lines in games filed in `game_division_id` count in another
 * division of its season, `id` (`statDivision`).
 */
export interface CountingDivision {
  team_id: string
  game_division_id: string
  id: string
  name: string
  year: number
}

/** What a read over many lines is narrowed to (`elsewhereDivisions`). */
export interface ElsewhereScope {
  /**
   * A read filtered to this division (`countedDivision`): the set keeps the
   * rows of the division's own teams and of games filed in it, which are the
   * only rows such a read can count. With no team it drops the rest of the
   * division's season, so a line of a game filed elsewhere by a team of
   * another division names the game's division, not its own.
   */
  divisionId?: string | null
  gameId?: string | null
  teamId?: string | null
  /** Any of these teams. */
  teamIds?: readonly string[] | null
  /**
   * The teams a read over one person's lines can meet: a subquery of team
   * ids, from the table the read takes its lines from.
   */
  teamsOf?: RawBuilder<unknown> | null
}

/**
 * The seasons of two divisions or more, as an `array(...)` worked out before
 * the statement that reads it, so those seasons are looked up by index: with
 * `divisionId` or `gameId`, only that division's or game's season, read by
 * key; with `teams` (an array of team ids), the seasons those teams play in;
 * otherwise every one.
 */
function seasonsOfTwo(
  divisionId: string | null | undefined,
  gameId: string | null | undefined,
  teams: RawBuilder<unknown> | null
): RawBuilder<string[]> {
  const own =
    divisionId != null
      ? sql`select counted_own.season_id from divisions counted_own
             where counted_own.id = ${divisionId}`
      : gameId != null
        ? sql`select counted_own.season_id from games counted_played
               join divisions counted_own on counted_own.id = counted_played.division_id
              where counted_played.id = ${gameId}`
        : null
  // A season of one division sends no line elsewhere: the set's `having`
  // drops it, so the teams' seasons need no count.
  if (own == null && teams != null)
    return sql<
      string[]
    >`array(select distinct team_division.season_id from division_teams team_member
      join divisions team_division on team_division.id = team_member.division_id
     where team_member.active and team_division.season_id is not null
       and team_member.team_id = any(${teams}))`
  if (own == null)
    return sql<
      string[]
    >`array(select counted_any.season_id from divisions counted_any
      where counted_any.season_id is not null
      group by counted_any.season_id having count(*) > 1)`
  return sql<
    string[]
  >`array(select own_season.season_id from (${own}) own_season
    where (select count(*) from divisions counted_any
            where counted_any.season_id = own_season.season_id) > 1)`
}

/**
 * Every team and game division whose lines count in another division of the
 * season (`CountingDivision`): only a season of two divisions or more can
 * send a line elsewhere, so it is a small set, read once for a read over many
 * lines. A read narrowed to a division, a game or a team needs only part of
 * it: with `divisionId` and no team, the rows of that division's own teams
 * and of games filed in it, the rows a read filtered to that division counts
 * (`ElsewhereScope.divisionId`), within its season; with `gameId`,
 * the season of that game's division; with `teamId` or `teamIds`, those
 * teams' rows; with `teamsOf`, the rows of the teams that subquery names.
 */
export async function elsewhereDivisions(
  db: Kysely<Database>,
  scope: ElsewhereScope = {}
): Promise<CountingDivision[]> {
  return (await elsewhereQuery(scope).execute(db)).rows
}

/**
 * `elsewhereDivisions` as a subquery, for a read that meets every team (an
 * admin's whole read): joined in the statement rather than fetched first.
 */
export function elsewhereQuery(
  scope: ElsewhereScope = {}
): RawBuilder<CountingDivision> {
  const { divisionId, gameId, teamId, teamIds, teamsOf } = scope
  // The scope's teams are read once, then both the set and its seasons read
  // that one list.
  const scoped =
    teamsOf == null
      ? null
      : sql`(select scoped_teams.ids from scoped_teams)::text[]`
  // A team's division in a season is its first active one by id, as
  // `statDivision` takes it.
  return sql<CountingDivision>`
    ${
      teamsOf == null
        ? sql``
        : sql`with scoped_teams as materialized (select array(${teamsOf}) as ids)`
    }
    select elsewhere.team_id, elsewhere.game_division_id, elsewhere.id,
           counted_division.name, counted_division.year
      from (select counted_member.team_id,
                   counted_game.id as game_division_id,
                   min(counted_member.division_id) as id
              from divisions counted_game
              join divisions counted_sibling
                on counted_sibling.season_id = counted_game.season_id
              join division_teams counted_member
                on counted_member.division_id = counted_sibling.id
             where counted_member.active
               ${teamId == null ? sql`` : sql`and counted_member.team_id = ${teamId}`}
               ${
                 teamIds == null
                   ? sql``
                   : sql`and counted_member.team_id = any(${[...teamIds]}::text[])`
               }
               ${
                 teamsOf == null
                   ? sql``
                   : sql`and counted_member.team_id = any(${scoped})`
               }
               ${
                 // A division's read keeps the lines of its own teams and of
                 // games filed in it; the filter is on the team, so every
                 // membership a team has still decides its row.
                 divisionId != null &&
                 teamId == null &&
                 teamIds == null &&
                 teamsOf == null
                   ? sql`and (counted_game.id = ${divisionId}
                       or counted_member.team_id = any(array(
                         select own_member.team_id from division_teams own_member
                          where own_member.division_id = ${divisionId}
                            and own_member.active)))`
                   : sql``
               }
               -- A list worked out before the rest, so the seasons of two
               -- divisions or more are looked up by index.
               and counted_game.season_id = any(${seasonsOfTwo(
                 divisionId,
                 gameId,
                 teamId != null
                   ? sql`array[${teamId}]::text[]`
                   : teamIds != null
                     ? sql`${[...teamIds]}::text[]`
                     : teamsOf != null
                       ? scoped
                       : null
               )})
             group by counted_member.team_id, counted_game.id
            having min(counted_member.division_id) <> counted_game.id) elsewhere
      join divisions counted_division on counted_division.id = elsewhere.id`
}

/**
 * `elsewhereDivisions`' rows as a table to left join under `alias` with
 * `statDivisionOn`; read the division with `countedDivision(alias)`: a line
 * it does not name counts in its game's.
 */
export function statDivisionJoin<A extends string>(
  elsewhere: readonly CountingDivision[] | RawBuilder<CountingDivision>,
  alias: A
): AliasedRawBuilder<CountingDivision, A> {
  if (!Array.isArray(elsewhere))
    return sql<CountingDivision>`(${elsewhere as RawBuilder<CountingDivision>})`.as(
      alias
    )
  const rows = elsewhere as readonly CountingDivision[]
  return sql<CountingDivision>`(select * from unnest(
      ${rows.map(row => row.team_id)}::text[],
      ${rows.map(row => row.game_division_id)}::text[],
      ${rows.map(row => row.id)}::text[],
      ${rows.map(row => row.name)}::text[],
      ${rows.map(row => row.year)}::int[])
    as elsewhere(team_id, game_division_id, id, name, year))`.as(alias)
}

/**
 * The condition `statDivisionJoin` under `alias` is joined on, for a line of
 * `team` in a game filed in `gameDivision`.
 */
export function statDivisionOn(
  alias: string,
  team: Expression<unknown>,
  gameDivision: Expression<unknown> = sql.ref('games.division_id')
): RawBuilder<SqlBool> {
  return sql<SqlBool>`${sql.ref(`${alias}.team_id`)} = ${team} and ${sql.ref(`${alias}.game_division_id`)} = ${gameDivision}`
}

/**
 * What a line of `team` reads of the division it counts in, from the columns
 * of its `games` row: of the division a crossover is filed in, of its other
 * one for its away team where it counts in both, or, for every other game,
 * what `own` reads of its team's (`crossFor`).
 */
export function ofCounted<T>(
  team: Expression<unknown>,
  from: {
    filed: Expression<unknown>
    cross: Expression<unknown>
    own: Expression<unknown>
  }
): RawBuilder<T> {
  return sql<T>`case when games.cross_division_id is null then ${from.own}
    when games.counts_in_both and ${team} = games.away_team_id then ${from.cross}
    else ${from.filed} end`
}

/**
 * The division a line of `team` counts in, read from `statDivisionJoin`
 * under `alias`: its team's, else the game's (`statDivision`). The statement
 * reads its game as `games`. Pass the same `team` as to `statDivisionOn`.
 */
export function countedDivision(
  alias: string,
  team: Expression<unknown>
): RawBuilder<string | null> {
  const filed = sql.ref('games.division_id')
  return ofCounted(team, {
    filed,
    cross: sql.ref('games.cross_division_id'),
    own: sql`coalesce(${sql.ref(`${alias}.id`)}, ${filed})`
  })
}

/**
 * Whether a `games` row is listed in one of `divisionIds`: filed in one of
 * them, a crossover that counts in one, or any other game of one of their
 * active teams filed in another division of the same season. A crossover is
 * listed only in the divisions its row names, where it counts, whatever
 * division its teams are in now (`crossFor`). A division with no
 * season lists only its own games and the crossovers counting in it, and an
 * empty list lists none.
 *
 * Each arm compares an indexed column of `games` with a fixed list: the
 * last only games filed in the divisions' seasons, of their own teams, so
 * only those are checked for their season.
 */
export function listedIn(divisionIds: readonly string[]): RawBuilder<SqlBool> {
  const ids = [...divisionIds]
  const teams = sql`array(select team_id from division_teams
    where division_id = any(${ids}::text[]) and active)`
  const seasonDivisions = sql`array(select listed_sibling.id
      from divisions listed_own
      join divisions listed_sibling on listed_sibling.season_id = listed_own.season_id
     where listed_own.id = any(${ids}::text[]))`
  return sql<SqlBool>`(games.division_id = any(${ids}::text[])
    or (games.cross_division_id = any(${ids}::text[]) and games.counts_in_both)
    or (games.division_id = any(${seasonDivisions})
      and games.cross_division_id is null
      and (games.home_team_id = any(${teams}) or games.away_team_id = any(${teams}))
      and exists (select 1 from division_teams listed_member
        join divisions listed_division on listed_division.id = listed_member.division_id
        join divisions listed_game on listed_game.id = games.division_id
       where listed_member.division_id = any(${ids}::text[]) and listed_member.active
         and listed_member.team_id in (games.home_team_id, games.away_team_id)
         and listed_game.season_id = listed_division.season_id)))`
}

/**
 * `listedIn([divisionId])` for a read over many games: the division's season
 * and teams are read first, so the filter compares indexed columns of
 * `games` with fixed lists and keeps the read's parallel plan.
 */
export async function listedInDivision(
  db: Kysely<Database>,
  divisionId: string
): Promise<RawBuilder<SqlBool>> {
  const found = await sql<{ seasonDivisions: string[]; teams: string[] }>`
    select
      array(select listed_sibling.id from divisions listed_sibling
             where listed_sibling.season_id = listed_division.season_id)
        as "seasonDivisions",
      array(select listed_member.team_id from division_teams listed_member
             where listed_member.division_id = listed_division.id
               and listed_member.active) as teams
      from divisions listed_division
     where listed_division.id = ${divisionId}`.execute(db)
  const seasonDivisions = found.rows[0]?.seasonDivisions ?? []
  const teams = found.rows[0]?.teams ?? []
  return sql<SqlBool>`(games.division_id = ${divisionId}
    or (games.cross_division_id = ${divisionId} and games.counts_in_both)
    or (games.division_id = any(${seasonDivisions}::text[])
      and games.cross_division_id is null
      and (games.home_team_id = any(${teams}::text[])
        or games.away_team_id = any(${teams}::text[]))))`
}

/** A game's teams and the divisions it is filed in, as its row names them. */
export interface GameTeamsRow extends CrossoverRow {
  /** Null for an open side, which counts in the game's own division. */
  home_team_id: string | null
}

/**
 * The division each team of a game counts it in (`statDivision`), and for an
 * open side the one it is filed in.
 */
export async function gameTeamDivisions(
  db: Kysely<Database>,
  game: GameTeamsRow
): Promise<{ home: string | null; away: string | null }> {
  const division = sql.val<string | null>(game.division_id)
  const of = (teamId: string | null): RawBuilder<string | null> =>
    statDivision(
      sql.val(teamId),
      division,
      sql<string | null>`${crossFor(game, teamId)}::text`
    )
  return await db
    .selectNoFrom([
      of(game.home_team_id).as('home'),
      of(game.away_team_id).as('away')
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
