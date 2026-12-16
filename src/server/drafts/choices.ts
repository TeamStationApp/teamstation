import { type Kysely, sql } from 'kysely'

import { notFound } from '../../common/errors'
import type { DraftChoices, DraftTeamChoice } from '../../common/leagueDrafts'
import { draftTeamEligible } from '../assessments/candidates'
import { personDetails } from '../assessments/people'
import type { Actor } from '../auth/sessions'
import { anyOf } from '../db/anyOf'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import { canAdminister } from '../groups/rights'
import { imageUrl, PROFILE_SIZE } from '../media/imageUrls'
import type { SpaceSettings } from '../media/spacesHls'
import { cityLineOf, groupFacts } from '../search/engine'
import type { GroupCandidate } from '../search/gather'
import { rowsOfPeople } from '../teams/teamStaff'

/**
 * Each draft team's emblem, city line and associations line, as
 * `draftTeamSearch` gives a team to add: one read of the teams, then the
 * search engine's own `groupFacts` over them all.
 */
async function teamDetails(
  db: Kysely<Database>,
  actor: Actor,
  space: SpaceSettings,
  ids: readonly string[]
): Promise<DraftTeamChoice[]> {
  if (ids.length === 0) return []
  const rows = await db
    .selectFrom('teams')
    .select([
      'id',
      'name',
      'logo_path',
      'league_id',
      sql<string | null>`locality->>'city'`.as('city'),
      sql<string | null>`locality->>'region'`.as('region'),
      sql<string | null>`locality->>'country'`.as('country')
    ])
    .where('id', 'in', ids)
    .execute()
  // Each team as the engine gathers one, for its lines.
  const groups = new Map(
    rows.map((row): [string, GroupCandidate] => [
      row.id,
      {
        kind: 'team',
        id: row.id,
        name: row.name,
        place: [row.city, row.region, row.country],
        logoPath: row.logo_path,
        leagueLogoPath: null,
        leagueId: row.league_id,
        startsOn: null,
        endsOn: null,
        inside: true,
        miles: null,
        lastActivityAt: null
      }
    ])
  )
  const [, associations] = await groupFacts(db, actor, [...groups.values()])
  return ids.map(teamId => {
    const group = groups.get(teamId)
    return {
      teamId,
      imageUrl:
        group == null ? null : imageUrl(space, group.logoPath, PROFILE_SIZE),
      cityLine: group == null ? null : cityLineOf(group),
      associations: associations.get('team:' + teamId) ?? ''
    }
  })
}

/**
 * Draft setup's Add teams (`kind` team) and Add player manually (`kind`
 * player): the draft's teams, or its pool's players, each with what the
 * Search screen draws it with. The league administrator, or the head coach
 * of one of the draft's eligible teams (`listDrafts`' check), may read
 * them; anybody else, or a draft not in this league, gets 404. The check
 * and the list are one short read without a row lock, a fixed number of
 * statements however many teams the draft has; the lines are read after it
 * commits.
 */
export async function readDraftChoices(
  db: Kysely<Database>,
  actor: Actor,
  space: SpaceSettings,
  leagueId: string,
  draftId: string,
  kind: 'team' | 'player'
): Promise<DraftChoices> {
  const listed = await atomic(db, async trx => {
    const draft = await trx
      .selectFrom('league_drafts')
      .select(['id', 'season_id'])
      .where('league_id', '=', leagueId)
      .where('id', '=', draftId)
      .where(eb =>
        eb.exists(
          eb
            .selectFrom('seasons')
            .select('seasons.id')
            .whereRef('seasons.id', '=', 'league_drafts.season_id')
            .where('seasons.league_id', '=', leagueId)
        )
      )
      .executeTakeFirst()
    if (draft == null) throw notFound()
    const admin = await canAdminister(trx, actor, {
      kind: 'league',
      id: leagueId
    })
    if (!admin) {
      const identities = await rowsOfPeople(trx, [actor.userId])
      const coach = await trx
        .selectNoFrom(eb =>
          eb
            .exists(
              eb
                .selectFrom('draft_teams')
                .innerJoin('teams', 'teams.id', 'draft_teams.team_id')
                .innerJoin('scope_roles', 'scope_roles.scope_id', 'teams.id')
                .select('draft_teams.draft_id')
                .where('draft_teams.draft_id', '=', draft.id)
                .where('scope_roles.is_head_coach', '=', true)
                .where('scope_roles.user_id', '=', anyOf(identities))
                .where(draftTeamEligible(leagueId, draft.season_id))
            )
            .as('coach')
        )
        .executeTakeFirstOrThrow()
      if (coach.coach !== true) throw notFound()
    }
    if (kind === 'team') {
      const teams = await trx
        .selectFrom('draft_teams')
        .select('team_id')
        .where('draft_id', '=', draft.id)
        .orderBy('position')
        .execute()
      return { kind, ids: teams.map(team => team.team_id) } as const
    }
    const players = await trx
      .selectFrom('draft_players as p')
      .innerJoin('users', 'users.id', 'p.user_id')
      .select(['p.user_id as userId', 'users.avatar_path as avatarPath'])
      .where('p.draft_id', '=', draft.id)
      .orderBy('p.user_id')
      .execute()
    return { kind, players } as const
  })
  if (listed.kind === 'team')
    return { teams: await teamDetails(db, actor, space, listed.ids) }
  return { players: await personDetails(db, actor, space, listed.players) }
}
