import { type Kysely, sql } from 'kysely'

import { notFound } from '../../common/errors'
import type { DraftDivision } from '../../common/leagueDrafts'
import { draftTeamPlace } from '../assessments/candidates'
import type { Actor } from '../auth/sessions'
import type { Database } from '../db/database'
import { requireGroupAdmin } from '../groups/rights'
import type { SpaceSettings } from '../media/spacesHls'
import { seasonDivisions } from '../seasons/seasons'

/**
 * Draft setup's Add teams from division: every division of the draft's
 * season, in the season's order, each with the teams of it that may draft
 * (`draftTeamPlace`), by name. A division with none has an empty list. For
 * the league's administrators, who set drafts up.
 */
export async function draftDivisions(
  db: Kysely<Database>,
  actor: Actor,
  space: SpaceSettings,
  leagueId: string,
  draftId: string
): Promise<{ divisions: DraftDivision[] }> {
  await requireGroupAdmin(db, actor, { kind: 'league', id: leagueId })
  const draft = await db
    .selectFrom('league_drafts')
    .select('season_id')
    .where('league_id', '=', leagueId)
    .where('id', '=', draftId)
    .executeTakeFirst()
  if (draft == null) throw notFound()
  const seasonId = draft.season_id
  const [divisions, { rows }] = await Promise.all([
    seasonDivisions(db, space, [seasonId]),
    sql<{ division_id: string; id: string; name: string }>`
      select s.id as division_id, teams.id, teams.name from divisions s
        join division_teams st on st.division_id = s.id
        join teams on teams.id = st.team_id
        where ${draftTeamPlace(leagueId, seasonId)}
        order by lower(teams.name), teams.id`.execute(db)
  ])
  const teams = new Map<string, DraftDivision['teams']>()
  for (const { division_id: division, id, name } of rows)
    teams.set(division, [...(teams.get(division) ?? []), { id, name }])
  return {
    divisions: (divisions.get(seasonId) ?? []).map(division => ({
      id: division.id,
      name: division.name,
      logoUrl: division.logoUrl,
      leaguePictureUrl: division.leaguePictureUrl,
      teams: teams.get(division.id) ?? []
    }))
  }
}
