import {
  type Kysely,
  type RawBuilder,
  type Selectable,
  sql,
  type Transaction
} from 'kysely'

import { badRequest, conflict, notFound } from '../../common/errors'
import { guardedRows, roleScopes } from '../access'
import type { Actor } from '../auth/sessions'
import type { Database } from '../db/database'
import { canAdminister, currentActor } from '../groups/rights'
import { reachTeamsSql, searchReach } from '../search/reach'
import { fullAccount } from '../users/rosterCandidates'

/** Actual league affiliations. Merely playing a visiting team in this league grants no rights. */
export function leagueTeams(leagueId: string): RawBuilder<unknown> {
  return sql`select t.id from teams t where t.merged_into is null and t.kind = 'full' and (
    t.league_id = ${leagueId} or exists (
      select 1 from season_team_parents p join seasons s on s.id = p.season_id
      where p.team_id = t.id and s.league_id = ${leagueId}
    ))`
}

/** The same predicate is used by assessor search, assignment and later authorization. */
export function eligibleAssessor(leagueId: string): RawBuilder<boolean> {
  return sql<boolean>`users.disabled_at is null and users.deleted_at is null and users.merged_into is null and ${fullAccount('users')} and (
    users.id in (
      with recursive members(id) as (
        select user_id from league_members where league_id = ${leagueId}
        union select m.user_id from season_members m join seasons s on s.id = m.season_id
          where s.league_id = ${leagueId}
      ), resolved(id) as (
        select id from members union select u.merged_into from users u join resolved r on r.id = u.id
          where u.merged_into is not null
      ) select id from resolved
    ) or
    exists (select 1 from memberships m where m.user_id = users.id and m.team_id in (${leagueTeams(leagueId)})) or
    exists (select 1 from scope_roles r where r.user_id = users.id and (
      (r.scope_type = 'league' and r.scope_id = ${leagueId}) or
      (r.scope_type = 'season' and r.scope_id in (select id from seasons where league_id = ${leagueId})) or
      (r.scope_type = 'team' and r.scope_id in (${leagueTeams(leagueId)})))))
  `
}

/** Team Add Player's player-only reach, plus players already registered in this league. */
export async function eligiblePoolPlayer(
  db: Kysely<Database>,
  actor: Actor,
  leagueId: string
): Promise<RawBuilder<boolean>> {
  const [reach, wards] = await Promise.all([
    searchReach(db, actor),
    guardedRows(db, actor.userId)
  ])
  // The caller has checked that the organizer may add players in this league.
  reach.leagueIds.add(leagueId)
  return sql<boolean>`users.disabled_at is null and users.deleted_at is null and users.merged_into is null and
    users.id in (
      with recursive ${reachTeamsSql(reach)},
      candidates(id) as (
        select m.user_id from memberships m join teams t on t.id = m.team_id
          where t.merged_into is null and m.is_player and t.id in (select id from inside_teams)
        union select unnest(${wards}::text[])
        union select i.user_id from league_pool_identities i where i.league_id = ${leagueId}
        union select p.user_id from assessment_players p join league_assessments a
          on a.id = p.assessment_id where a.league_id = ${leagueId}
        union select p.user_id from draft_players p join league_drafts d
          on d.id = p.draft_id where d.league_id = ${leagueId}
      ), resolved(id) as (
        select id from candidates union select u.merged_into from users u join resolved r on r.id = u.id
          where u.merged_into is not null
      ) select id from resolved)`
}

export async function leagueAssessmentAccess(
  db: Kysely<Database>,
  actor: Actor,
  leagueId: string
): Promise<{ admin: boolean; view: boolean }> {
  const fresh = await currentActor(db, actor)
  const admin = await canAdminister(db, fresh, { kind: 'league', id: leagueId })
  if (admin) return { admin, view: true }
  const scopes = await roleScopes(db, fresh.userId, false)
  const teamIds = [
    ...new Set([...scopes.coach.teamIds, ...scopes.assistant.teamIds])
  ]
  const seasonIds = [
    ...new Set([...scopes.coach.seasonIds, ...scopes.assistant.seasonIds])
  ]
  const coach =
    scopes.coach.leagueIds.has(leagueId) ||
    scopes.assistant.leagueIds.has(leagueId) ||
    (teamIds.length > 0 &&
      (await db
        .selectFrom('teams')
        .select('id')
        .where('id', 'in', teamIds)
        .where(sql<boolean>`id in (${leagueTeams(leagueId)})`)
        .executeTakeFirst()) != null) ||
    (seasonIds.length > 0 &&
      (await db
        .selectFrom('seasons')
        .select('id')
        .where('league_id', '=', leagueId)
        .where('id', 'in', seasonIds)
        .executeTakeFirst()) != null)
  if (coach) return { admin, view: true }
  const assessor = await db
    .selectFrom('assessment_assessors as x')
    .innerJoin('league_assessments as a', 'a.id', 'x.assessment_id')
    .innerJoin('users', 'users.id', 'x.user_id')
    .select('x.user_id')
    .where('x.user_id', '=', fresh.userId)
    .where('a.league_id', '=', leagueId)
    .where(eligibleAssessor(leagueId))
    .executeTakeFirst()
  return { admin, view: assessor != null }
}

export async function lockedAssessment(
  trx: Transaction<Database>,
  leagueId: string,
  assessmentId: string,
  write: boolean | 'authorize-entry' = true
): Promise<Selectable<Database['league_assessments']>> {
  const query = trx
    .selectFrom('league_assessments')
    .selectAll()
    .where('id', '=', assessmentId)
    .where('league_id', '=', leagueId)
  const assessment = await (
    write === false ? query.forShare() : query.forUpdate()
  ).executeTakeFirst()
  if (assessment == null) throw notFound()
  if (write === true && assessment.state === 'closed')
    throw conflict('This assessment is permanently closed')
  return assessment
}

export function expectedVersion(
  expected: unknown,
  actual: number,
  details?: unknown
): void {
  if (
    typeof expected !== 'number' ||
    !Number.isSafeInteger(expected) ||
    expected < 0
  )
    throw badRequest('An expected version is required')
  if (expected !== actual)
    throw conflict('This has changed. Refresh and try again.', details)
}
