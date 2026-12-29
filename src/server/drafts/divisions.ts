import type { Kysely } from 'kysely'

import { notFound } from '../../common/errors'
import type { DraftDivisions } from '../../common/leagueDrafts'
import { compareIds, compareNames } from '../../common/nameOrder'
import { draftTeamIn } from '../assessments/candidates'
import type { Actor } from '../auth/sessions'
import type { Database } from '../db/database'
import { requireGroupAdmin } from '../groups/rights'
import type { SpaceSettings } from '../media/spacesHls'
import { seasonDivisions } from '../seasons/seasons'

/**
 * Draft setup's Add teams from division: the divisions of the draft's season,
 * in the season's order, each with its teams the draft may take, by name. A
 * division with none is listed too. For the league's administrators; 404 for
 * a draft the league does not have.
 *
 * Three queries after those two checks, however many divisions and teams:
 * the divisions, their league's picture, and all their teams.
 */
export async function readDraftDivisions(
  db: Kysely<Database>,
  actor: Actor,
  space: SpaceSettings,
  leagueId: string,
  draftId: string
): Promise<DraftDivisions> {
  await requireGroupAdmin(db, actor, { kind: 'league', id: leagueId })
  const draft = await db
    .selectFrom('league_drafts')
    .select('season_id')
    .where('league_id', '=', leagueId)
    .where('id', '=', draftId)
    .executeTakeFirst()
  if (draft == null) throw notFound()
  const held = await seasonDivisions(db, space, [draft.season_id])
  const divisions = held.get(draft.season_id) ?? []
  const rows = await db
    .selectFrom('division_teams as st')
    .innerJoin('divisions as s', 's.id', 'st.division_id')
    .innerJoin('teams', 'teams.id', 'st.team_id')
    .select(['s.id as divisionId', 'teams.id', 'teams.name'])
    .where(draftTeamIn(leagueId, draft.season_id))
    .execute()
  const teams = new Map<string, DraftDivisions['divisions'][number]['teams']>()
  rows.sort((a, b) => {
    const byName = compareNames(a.name, b.name)
    return byName === 0 ? compareIds(a.id, b.id) : byName
  })
  for (const { divisionId, id, name } of rows) {
    const listed = teams.get(divisionId)
    if (listed == null) teams.set(divisionId, [{ id, name }])
    else listed.push({ id, name })
  }
  return {
    divisions: divisions.map(({ id, name, logoUrl, leaguePictureUrl }) => ({
      id,
      name,
      logoUrl,
      leaguePictureUrl,
      teams: teams.get(id) ?? []
    }))
  }
}
