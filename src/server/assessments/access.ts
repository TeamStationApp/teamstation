import {
  type Kysely,
  type RawBuilder,
  type Selectable,
  sql,
  type Transaction
} from 'kysely'

import { badRequest, conflict, notFound } from '../../common/errors'
import type { Actor } from '../auth/sessions'
import type { Database } from '../db/database'
import { canAdminister, currentActor } from '../groups/rights'
import { fullAccount } from '../users/rosterCandidates'

/** Actual league affiliations. Merely playing a visiting team in this league grants no rights. */
export function leagueTeams(leagueId: string): RawBuilder<unknown> {
  return sql`select t.id from teams t where t.merged_into is null and t.kind = 'full' and (
    t.league_id = ${leagueId} or exists (
      select 1 from division_team_parents p join divisions s on s.id = p.division_id
      where p.team_id = t.id and s.league_id = ${leagueId}
    ))`
}

/**
 * Whether `user` (the users table, or its alias) is associated with the
 * league: a league member, or a member of one of its divisions, past ones
 * included; a holder of a scope role on the league, one of its divisions or
 * one of its owned teams (`leagueTeams`); a member of an owned team in any
 * role; or one of this league's pool identities, registered through its
 * enrollment, enrolled in one of its assessments or added to one of its
 * drafts. A merged identity counts as its survivor. Only live, unmerged
 * users are associated.
 */
export function leagueAssociated(
  leagueId: string,
  user = 'users',
  /** More ids, as `union select …`, for `eligiblePoolPlayer`. */
  others: RawBuilder<unknown> = sql``
): RawBuilder<boolean> {
  const column = (name: string): RawBuilder<unknown> =>
    sql.ref(`${user}.${name}`)
  return sql<boolean>`(${column('disabled_at')} is null and ${column('deleted_at')} is null
    and ${column('merged_into')} is null and ${column('id')} in (
      with recursive owned(id) as (${leagueTeams(leagueId)}),
      league_divisions(id) as (select id from divisions where league_id = ${leagueId}),
      associated(id) as (
        select user_id from league_members where league_id = ${leagueId}
        union select user_id from division_members
          where division_id in (select id from league_divisions)
        union select user_id from scope_roles
          where (scope_type = 'league' and scope_id = ${leagueId})
            or (scope_type = 'division' and scope_id in (select id from league_divisions))
            or (scope_type = 'team' and scope_id in (select id from owned))
        union select user_id from memberships where team_id in (select id from owned)
        union select user_id from league_pool_identities where league_id = ${leagueId}
        union select p.user_id from assessment_players p
          join league_assessments a on a.id = p.assessment_id where a.league_id = ${leagueId}
        union select p.user_id from draft_players p
          join league_drafts d on d.id = p.draft_id where d.league_id = ${leagueId}
        ${others}
      ), resolved(id) as (
        select id from associated
        union select u.merged_into from users u join resolved r on r.id = u.id
          where u.merged_into is not null
      ) select id from resolved))`
}

/**
 * `leagueAssociated` for a query that asks about one user, such as
 * `users.id = <actor>`: the same answer, found from that person's own rows
 * rather than by building the league's whole association set. It walks the
 * rows merged into `user` (`users_merged_into`), then probes each of them by
 * its user key: league and division memberships, scope roles and team
 * memberships (each tested against its league), the league pool identity
 * (its key), and the league's assessments and drafts (`league_assessments_list`,
 * `league_draft_list`) to their players' `(assessment_id, user_id)` and
 * `(draft_id, user_id)` keys. Its cost follows the person and the number of
 * the league's assessments and drafts, not the league's people. A list
 * filter over many users keeps `leagueAssociated`.
 */
export function leagueAssociatedOne(
  leagueId: string,
  user = 'users',
  /** More of the person's rows `i`, as `or exists (…)`, for `eligiblePoolPlayerOne`. */
  others: RawBuilder<unknown> = sql``
): RawBuilder<boolean> {
  const column = (name: string): RawBuilder<unknown> =>
    sql.ref(`${user}.${name}`)
  // Whether a team, by its id, is one of the league's own (`leagueTeams`).
  const owned = (team: string): RawBuilder<boolean> =>
    sql<boolean>`exists (select 1 from teams lt where lt.id = ${sql.ref(team)}
      and lt.merged_into is null and lt.kind = 'full' and (
        lt.league_id = ${leagueId} or exists (
          select 1 from division_team_parents lp join divisions ls on ls.id = lp.division_id
          where lp.team_id = lt.id and ls.league_id = ${leagueId}
        )))`
  return sql<boolean>`(${column('disabled_at')} is null and ${column('deleted_at')} is null
    and ${column('merged_into')} is null and exists (
      with recursive person_rows(id) as (
        select ${column('id')}
        union select lu.id from users lu join person_rows lr on lu.merged_into = lr.id
          where lu.merged_into is not null
      ) select 1 from person_rows i where
        exists (select 1 from league_members lm
          where lm.user_id = i.id and lm.league_id = ${leagueId})
        or exists (select 1 from division_members sm join divisions ss on ss.id = sm.division_id
          where sm.user_id = i.id and ss.league_id = ${leagueId})
        or exists (select 1 from scope_roles sr where sr.user_id = i.id and (
          (sr.scope_type = 'league' and sr.scope_id = ${leagueId})
          or (sr.scope_type = 'division' and exists (select 1 from divisions rs
            where rs.id = sr.scope_id and rs.league_id = ${leagueId}))
          or (sr.scope_type = 'team' and ${owned('sr.scope_id')})))
        or exists (select 1 from memberships tm
          where tm.user_id = i.id and ${owned('tm.team_id')})
        or exists (select 1 from league_pool_identities lpi
          where lpi.user_id = i.id and lpi.league_id = ${leagueId})
        or exists (select 1 from league_assessments la
          join assessment_players ap on ap.assessment_id = la.id and ap.user_id = i.id
          where la.league_id = ${leagueId})
        or exists (select 1 from league_drafts ld
          join draft_players dp on dp.draft_id = ld.id and dp.user_id = i.id
          where ld.league_id = ${leagueId})
        ${others}
    ))`
}

/**
 * Who may be in the league's player pool: anybody associated with it, and
 * everybody in one of its seasons (a player of a visiting team that plays in
 * one, somebody added straight to one), with no age or account condition.
 * Pool search, enrollment, registration matching and the draft's manual add
 * all use it. Being in a season gives nobody a role: `eligibleAssessor`
 * leaves its people out.
 */
export function eligiblePoolPlayer(
  leagueId: string,
  user = 'users'
): RawBuilder<boolean> {
  return leagueAssociated(
    leagueId,
    user,
    sql`union select sp.user_id from season_players sp
          join seasons ps on ps.id = sp.season_id where ps.league_id = ${leagueId}
        union select pm.user_id from divisions pd
          join division_teams pt on pt.division_id = pd.id and pt.active
          join teams t on t.id = pt.team_id and t.merged_into is null
          join memberships pm on pm.team_id = t.id and pm.is_player
          where pd.league_id = ${leagueId} and pd.season_id is not null`
  )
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

/** `eligiblePoolPlayer` for a query that asks about one user (`leagueAssociatedOne`). */
export function eligiblePoolPlayerOne(
  leagueId: string,
  user = 'users'
): RawBuilder<boolean> {
  return leagueAssociatedOne(
    leagueId,
    user,
    sql`or exists (select 1 from season_players sp
          join seasons ps on ps.id = sp.season_id
          where sp.user_id = i.id and ps.league_id = ${leagueId})
        or exists (select 1 from memberships pm
          join teams t on t.id = pm.team_id and t.merged_into is null
          join division_teams pt on pt.team_id = t.id and pt.active
          join divisions pd on pd.id = pt.division_id
          where pm.user_id = i.id and pm.is_player
            and pd.league_id = ${leagueId} and pd.season_id is not null)`
  )
}

/**
 * `eligibleAssessor` for a query that asks about one user
 * (`leagueAssociatedOne`): saving a rating, reading an assessment as its
 * assessor and assigning one assessor.
 */
export function eligibleAssessorOne(
  leagueId: string,
  user = 'users'
): RawBuilder<boolean> {
  return sql<boolean>`(${leagueAssociatedOne(leagueId, user)} and ${fullAccount(user)})`
}

/** Where an assessment is asked about: its league, and its season and id when known. */
export interface AssessmentScope {
  leagueId: string
  seasonId?: string
  assessmentId?: string
}

/**
 * Who sees assessments, the one place that says so: for the Season screen's
 * row, the list and every read of a record. Administrators of the league see
 * all of them; an assessor sees those they are assigned to, and no other of
 * the season; nobody else sees any, coaches of the league included. As few
 * people as can be read children's ratings: a head coach reads them for the
 * players of their own draft, on its board.
 *
 * `view` is about the assessment named, or, with none named, about whether
 * there is any to see in the season (in the league with no season): a list
 * still keeps to the reader's own unless they are its `admin`.
 */
export async function seasonAssessmentAccess(
  db: Kysely<Database>,
  actor: Actor,
  { leagueId, seasonId, assessmentId }: AssessmentScope
): Promise<{ admin: boolean; view: boolean }> {
  const fresh = await currentActor(db, actor)
  const admin = await canAdminister(db, fresh, { kind: 'league', id: leagueId })
  if (admin) return { admin, view: true }
  const assessor = await db
    .selectFrom('assessment_assessors as x')
    .innerJoin('league_assessments as a', 'a.id', 'x.assessment_id')
    .innerJoin('users', 'users.id', 'x.user_id')
    .select('x.user_id')
    .where('x.user_id', '=', fresh.userId)
    .where('a.league_id', '=', leagueId)
    .$if(seasonId != null, query => query.where('a.season_id', '=', seasonId!))
    .$if(assessmentId != null, query => query.where('a.id', '=', assessmentId!))
    .where(eligibleAssessorOne(leagueId))
    .limit(1)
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
