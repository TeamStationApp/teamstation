import { type Kysely, sql } from 'kysely'

import type { Actor } from '../auth/sessions'
import type { Database } from '../db/database'
import { imageUrl, PROFILE_SIZE } from '../media/imageUrls'
import type { SpaceSettings } from '../media/spacesHls'
import { cityLineOf, groupFacts } from '../search/engine'
import type { GroupCandidate } from '../search/gather'

export interface TeamLines {
  imageUrl: string | null
  cityLine: string | null
  associations: string
}

/**
 * Each team's emblem, city line and associations line, as the Search screen
 * draws a team: one read of the teams, then the search engine's own
 * `groupFacts` over them all. Draft setup's team search and the draft's own
 * teams both draw from here, so a team looks the same whether it came from a
 * search or was already added. A team gone since it was listed answers no
 * emblem, no city line and an empty associations line.
 */
export async function teamLines(
  db: Kysely<Database>,
  actor: Actor,
  space: SpaceSettings,
  ids: readonly string[]
): Promise<Map<string, TeamLines>> {
  if (ids.length === 0) return new Map()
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
        season: null,
        hasSeason: null,
        inside: true,
        miles: null,
        lastActivityAt: null
      }
    ])
  )
  const [, associations] = await groupFacts(db, actor, [...groups.values()])
  return new Map(
    ids.map((id): [string, TeamLines] => {
      const group = groups.get(id)
      return [
        id,
        {
          imageUrl:
            group == null
              ? null
              : imageUrl(space, group.logoPath, PROFILE_SIZE),
          cityLine: group == null ? null : cityLineOf(group),
          associations: associations.get('team:' + id) ?? ''
        }
      ]
    })
  )
}
