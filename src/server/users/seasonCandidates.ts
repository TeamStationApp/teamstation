import { type Kysely, type RawBuilder, sql } from 'kysely'

import { badRequest } from '../../common/errors'
import type { Actor } from '../auth/sessions'
import type { Database } from '../db/database'
import type { SpaceSettings } from '../media/spacesHls'
import { adminReadsInFull, seasonAccountIds } from '../seasons/players'
import {
  LIVE_USER,
  type NameAsk,
  nameAskOf,
  type NameCursors,
  namePage,
  type NameRow
} from './namePages'
import { readerOf } from './readerNames'
import { type RosterCandidate, rosterRows } from './rosterCandidates'

/**
 * `GET /users?forSeason=`: the league's people who are not in one of its
 * seasons yet, for its administrators to add. A league's people are whoever
 * plays or has played on a team the league owns, whoever was added straight to
 * another of its seasons, and whoever was made in one of its assessments or
 * drafts, also once they were taken out of their only season. A visiting
 * team's players are not its people: they are in a season only while that team
 * plays in it.
 */
export interface SeasonCandidateQuery extends NameAsk {
  seasonId: string
}

export interface SeasonCandidatePage {
  items: RosterCandidate[]
  nextCursor: string | null
}

/** The query string of `GET /users?forSeason=`, checked. */
export function seasonCandidateQueryOf(
  cursors: NameCursors,
  query: Record<string, unknown>
): SeasonCandidateQuery {
  const ask = nameAskOf(cursors, query, 'after', ['forSeason'])
  const seasonId = query.forSeason
  if (typeof seasonId !== 'string' || seasonId === '' || seasonId.length > 100)
    throw badRequest('forSeason must be a season id')
  return { ...ask, seasonId }
}

/**
 * Whether the league owns the team `t`. A division that is a team's parent
 * is always of the team's own league (`creation_check_parents`).
 */
function owned(leagueId: string): RawBuilder<boolean> {
  return sql<boolean>`(t.merged_into is null and t.kind = 'full'
    and t.league_id = ${leagueId})`
}

/** The league's people who are not in the season, as `namePage` reads them. */
function leaguePeople(leagueId: string, seasonId: string): RawBuilder<unknown> {
  return sql`
    with recursive known(id) as (
      select m.user_id from memberships m
        where m.is_player
          and m.team_id in (select t.id from teams t where ${owned(leagueId)})
      union
      select sp.user_id from season_players sp
        join seasons s on s.id = sp.season_id
        where s.league_id = ${leagueId}
      union
      select i.user_id from league_pool_identities i
        where i.league_id = ${leagueId}
      union
      select u.merged_into from known k join users u on u.id = k.id
        where u.merged_into is not null
    )
    select u.id, u.first_name, u.last_name, u.display_name, u.avatar_path,
      u.bats, u.throws, g.gumbo_id
    from known k
    join users u on u.id = k.id
    left join gumbo_ids g on g.user_id = u.id
    where ${LIVE_USER}
      and u.id not in (${seasonAccountIds(seasonId)})`
}

interface CandidateRow extends NameRow {
  avatar_path: string | null
  bats: RosterCandidate['bats']
  throws: RosterCandidate['throws']
  gumbo_id: number | null
}

/**
 * A page of them by name, each as the card Add Player draws. The caller has
 * checked that the actor administers the season's league.
 */
export async function seasonCandidates(
  db: Kysely<Database>,
  actor: Actor,
  leagueId: string,
  ask: SeasonCandidateQuery,
  space?: SpaceSettings
): Promise<SeasonCandidatePage> {
  const page = await namePage<CandidateRow>(
    db,
    readerOf(actor),
    leaguePeople(leagueId, ask.seasonId),
    ask,
    adminReadsInFull
  )
  const rows = await rosterRows(
    db,
    actor,
    page.rows.map(row => ({
      kind: 'person',
      id: row.id,
      name: page.naming.names.get(row.id) ?? '',
      firstName: row.first_name,
      lastName: row.last_name,
      displayName: row.display_name,
      avatarPath: row.avatar_path,
      bats: row.bats,
      throws: row.throws,
      gumboId: row.gumbo_id,
      tier: 'league',
      matched: page.typed
    })),
    page.naming,
    { space }
  )
  return {
    items: rows.map(row => ({
      ...row,
      ...(page.typed.length === 0 ? {} : { matched: page.typed }),
      cursor: ''
    })),
    nextCursor: page.nextCursor
  }
}

/**
 * Whether somebody is one of the league's people, by any id of theirs: the
 * test `seasonCandidates` lists by, asked about one person from their own
 * rows. Whoever has no open account is not.
 */
export async function isLeaguePerson(
  db: Kysely<Database>,
  leagueId: string,
  userId: string
): Promise<boolean> {
  const { rows } = await sql`
    with recursive risen(id) as (
      select ${userId}::text
      union
      select u.merged_into from risen r join users u on u.id = r.id
        where u.merged_into is not null
    ),
    accounts(id) as (
      select u.id from risen r join users u on u.id = r.id where ${LIVE_USER}
      union
      select u.id from accounts a join users u on u.merged_into = a.id
    )
    select 1 from accounts a
      join memberships m on m.user_id = a.id and m.is_player
      join teams t on t.id = m.team_id
      where ${owned(leagueId)}
    union all
    select 1 from accounts a
      join season_players sp on sp.user_id = a.id
      join seasons s on s.id = sp.season_id
      where s.league_id = ${leagueId}
    union all
    select 1 from accounts a
      join league_pool_identities i on i.user_id = a.id
      where i.league_id = ${leagueId}
    limit 1`.execute(db)
  return rows.length > 0
}
