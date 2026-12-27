import { type Kysely, type RawBuilder, sql } from 'kysely'

import type { Actor } from '../auth/sessions'
import type { Database } from '../db/database'
import { isOpenSideTeam } from '../games/namedSides'

/**
 * The leagues, divisions and teams a reader's search can find people in: their
 * own groups, never the ones they only follow.
 *
 * - **Teams:** every team they hold a membership on (any role, spectators
 *   included) or a team role on, and the teams of the players they are a
 *   guardian of.
 * - **Divisions:** every division they are a member of or hold a division role on,
 *   and the managing division of each of those teams.
 * - **Leagues:** every league they are a member of or hold a league role on,
 *   and the league of each of those teams and divisions.
 *
 * A signed-out reader's reach is empty.
 */
export interface SearchReach {
  teamIds: Set<string>
  divisionIds: Set<string>
  leagueIds: Set<string>
}

export function emptyReach(): SearchReach {
  return { teamIds: new Set(), divisionIds: new Set(), leagueIds: new Set() }
}

/** Whether a group is one of the reader's own. */
export function inReach(
  reach: SearchReach,
  kind: 'league' | 'division' | 'team',
  id: string
): boolean {
  const ids =
    kind === 'league'
      ? reach.leagueIds
      : kind === 'division'
        ? reach.divisionIds
        : reach.teamIds
  return ids.has(id)
}

/**
 * The reader's reach. With `forTeam`, as Add Existing Player asks, it also
 * holds that team, its managing division, every division it plays in (an active
 * `division_teams` row, such as a tournament another league runs), the game's
 * division (`forDivision`), and their leagues: `candidateTarget` has checked by
 * then that the reader may add players there.
 */
export async function searchReach(
  db: Kysely<Database>,
  actor: Actor | null,
  forTeam?: string,
  forDivision?: string | null
): Promise<SearchReach> {
  const reach = emptyReach()
  if (actor == null) return reach
  const userId = actor.userId
  const extra =
    forTeam == null ? sql`` : sql`union select ${forTeam}::text as id`
  const targetDivisions =
    forTeam == null
      ? sql``
      : sql`union
      select division_id from division_teams
        where active and team_id = ${forTeam}
      ${forDivision == null ? sql`` : sql`union select ${forDivision}::text`}`
  const { rows } = await sql<{
    kind: 'team' | 'division' | 'league'
    id: string
  }>`
    with
    guarded as (
      select related_user_id as id from user_links
        where user_id = ${userId} and kind = 'guardian'
    ),
    own_teams as (
      select team_id as id from memberships where user_id = ${userId}
      union
      select scope_id from scope_roles
        where user_id = ${userId} and scope_type = 'team'
      union
      select team_id from memberships
        where user_id in (select id from guarded)
      ${extra}
    ),
    live_teams as (
      select t.id, t.league_id from teams t
        where t.id in (select id from own_teams) and t.merged_into is null
    ),
    own_divisions as (
      select division_id as id from division_members where user_id = ${userId}
      union
      select scope_id from scope_roles
        where user_id = ${userId} and scope_type = 'division'
      union
      select division_id from division_team_parents
        where team_id in (select id from live_teams)
      ${targetDivisions}
    ),
    own_leagues as (
      select league_id as id from league_members where user_id = ${userId}
      union
      select scope_id from scope_roles
        where user_id = ${userId} and scope_type = 'league'
      union
      select league_id from live_teams where league_id is not null
      union
      select league_id from divisions
        where id in (select id from own_divisions) and league_id is not null
    )
    select 'team' as kind, id from live_teams
    union all
    select 'division', id from own_divisions
    union all
    select 'league', id from own_leagues
  `.execute(db)
  for (const row of rows)
    (row.kind === 'team'
      ? reach.teamIds
      : row.kind === 'division'
        ? reach.divisionIds
        : reach.leagueIds
    ).add(row.id)
  return reach
}

/** Common-table expressions for the teams a player finder can draw from. */
export function reachTeamsSql(reach: SearchReach): RawBuilder<unknown> {
  const teams = [...reach.teamIds]
  const divisions = [...reach.divisionIds]
  const leagues = [...reach.leagueIds]
  return sql`reach_teams as (select unnest(${teams}::text[]) as id),
    reach_divisions as (select unnest(${divisions}::text[]) as id),
    reach_leagues as (select unnest(${leagues}::text[]) as id),
    inside_teams as (
      select id from reach_teams
      union
      select p.team_id from division_team_parents p
        join teams t on t.id = p.team_id and not ${isOpenSideTeam('t')}
        where p.division_id in (select id from reach_divisions)
      union
      select team_id from division_teams
        where active and division_id in (select id from reach_divisions)
      union
      select id from teams where league_id in (select id from reach_leagues)
      union
      select st.team_id from division_team_parents st
        join teams t on t.id = st.team_id and not ${isOpenSideTeam('t')}
        join divisions s on s.id = st.division_id
        where s.league_id in (select id from reach_leagues)
    )`
}
