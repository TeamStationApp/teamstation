import {
  type Kysely,
  type RawBuilder,
  type Selectable,
  sql,
  type Transaction
} from 'kysely'

import { badRequest, conflict, notFound } from '../../common/errors'
import { roleScopes } from '../access'
import type { Actor } from '../auth/sessions'
import type { Database } from '../db/database'
import { canAdminister, currentActor } from '../groups/rights'
import { fullAccount } from '../users/rosterCandidates'

/** Actual league affiliations. Merely playing a visiting team in this league grants no rights. */
export function leagueTeams(leagueId: string): RawBuilder<unknown> {
  return sql`select t.id from teams t where t.merged_into is null and t.kind = 'full' and (
    t.league_id = ${leagueId} or exists (
      select 1 from season_team_parents p join seasons s on s.id = p.season_id
      where p.team_id = t.id and s.league_id = ${leagueId}
    ))`
}

/**
 * Whether `user` (the users table, or its alias) is associated with the
 * league: a league member, or a member of one of its seasons, past ones
 * included; a holder of a scope role on the league, one of its seasons or
 * one of its owned teams (`leagueTeams`); a member of an owned team in any
 * role; or one of this league's pool identities, registered through its
 * enrollment, enrolled in one of its assessments or added to one of its
 * drafts. A merged identity counts as its survivor. Only live, unmerged
 * users are associated.
 */
export function leagueAssociated(
  leagueId: string,
  user = 'users'
): RawBuilder<boolean> {
  const column = (name: string): RawBuilder<unknown> =>
    sql.ref(`${user}.${name}`)
  return sql<boolean>`(${column('disabled_at')} is null and ${column('deleted_at')} is null
    and ${column('merged_into')} is null and ${column('id')} in (
      with recursive owned(id) as (${leagueTeams(leagueId)}),
      league_seasons(id) as (select id from seasons where league_id = ${leagueId}),
      associated(id) as (
        select user_id from league_members where league_id = ${leagueId}
        union select user_id from season_members
          where season_id in (select id from league_seasons)
        union select user_id from scope_roles
          where (scope_type = 'league' and scope_id = ${leagueId})
            or (scope_type = 'season' and scope_id in (select id from league_seasons))
            or (scope_type = 'team' and scope_id in (select id from owned))
        union select user_id from memberships where team_id in (select id from owned)
        union select user_id from league_pool_identities where league_id = ${leagueId}
        union select p.user_id from assessment_players p
          join league_assessments a on a.id = p.assessment_id where a.league_id = ${leagueId}
        union select p.user_id from draft_players p
          join league_drafts d on d.id = p.draft_id where d.league_id = ${leagueId}
      ), resolved(id) as (
        select id from associated
        union select u.merged_into from users u join resolved r on r.id = u.id
          where u.merged_into is not null
      ) select id from resolved))`
}

/**
 * Who may be in the league's player pool: anybody associated with it, with
 * no age or account condition. Pool search, enrollment, registration
 * matching and the draft's manual add all use it.
 */
export function eligiblePoolPlayer(
  leagueId: string,
  user = 'users'
): RawBuilder<boolean> {
  return leagueAssociated(leagueId, user)
}

/**
 * Who may assess for the league: anybody associated with it whose account
 * can sign in (`fullAccount`). Assessor search, assignment and later
 * authorization all use it.
 */
export function eligibleAssessor(
  leagueId: string,
  user = 'users'
): RawBuilder<boolean> {
  return sql<boolean>`(${leagueAssociated(leagueId, user)} and ${fullAccount(user)})`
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
