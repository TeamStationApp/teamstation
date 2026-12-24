import { type Kysely, sql } from 'kysely'

import { onePerson } from '../admin/people'
import type { Actor } from '../auth/sessions'
import type { Database } from '../db/database'
import { type AssessmentScope, seasonAssessmentAccess } from './access'
import { draftTeamEligible } from './candidates'

/** Which of a season's, or of a league's, programs a reader may open. */
export interface ProgramsOpen {
  canOpenAssessments: boolean
  canOpenDrafts: boolean
}

/**
 * Whether the reader may open the scope's assessments and its drafts: an
 * administrator of the league both, anybody else the assessments
 * `seasonAssessmentAccess` lets them see, and the drafts they are the head
 * coach of a team in. It says nothing of how many there are.
 */
export async function programsOpen(
  db: Kysely<Database>,
  actor: Actor,
  scope: AssessmentScope,
  canManage: boolean
): Promise<ProgramsOpen> {
  if (canManage) return { canOpenAssessments: true, canOpenDrafts: true }
  const { leagueId, seasonId } = scope
  const { view } = await seasonAssessmentAccess(db, actor, scope)
  const draft = await db
    .selectFrom('draft_teams as dt')
    .innerJoin('league_drafts as d', 'd.id', 'dt.draft_id')
    .innerJoin('teams', 'teams.id', 'dt.team_id')
    .innerJoin('scope_roles as r', 'r.scope_id', 'dt.team_id')
    .select('d.id')
    .where('d.league_id', '=', leagueId)
    .$if(seasonId != null, query => query.where('d.season_id', '=', seasonId!))
    .where(draftTeamEligible(leagueId, sql.ref<string>('d.season_id')))
    .where('r.scope_type', '=', 'team')
    .where('r.is_head_coach', '=', true)
    .where('r.user_id', 'in', (await onePerson(db, actor.userId)).userIds)
    .executeTakeFirst()
  return { canOpenAssessments: view, canOpenDrafts: draft != null }
}
