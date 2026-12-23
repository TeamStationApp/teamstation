import type { Kysely } from 'kysely'

import type { Database } from '../db/database'
import { crossFor, type CrossoverRow } from './crossDivision'

/**
 * The division a team plays a game for. A team is active in at most one
 * division of a season (`157thinSeasons`), so when the game's division has a
 * season it is the team's active division in that season, whichever of the
 * season's divisions the game was scheduled in. When it has none, it is the
 * game's division itself if the team is active in it. Otherwise, a game with
 * no division included, null. Given its row, a crossover answers for itself
 * (`crossFor`): its away team's division where it counts in both, and
 * otherwise the one it is filed in.
 */
export async function teamDivisionForGame(
  db: Kysely<Database>,
  gameDivisionId: string | null,
  teamId: string,
  game?: Omit<CrossoverRow, 'division_id'>
): Promise<string | null> {
  if (gameDivisionId == null) return null
  if (game?.cross_division_id != null)
    return (
      crossFor({ ...game, division_id: gameDivisionId }, teamId) ??
      gameDivisionId
    )
  const division = await db
    .selectFrom('divisions')
    .select('season_id')
    .where('id', '=', gameDivisionId)
    .executeTakeFirst()
  if (division == null) return null
  const active = db
    .selectFrom('division_teams')
    .innerJoin('divisions', 'divisions.id', 'division_teams.division_id')
    .select('division_teams.division_id')
    .where('division_teams.team_id', '=', teamId)
    .where('division_teams.active', '=', true)
  const row = await (
    division.season_id == null
      ? active.where('division_teams.division_id', '=', gameDivisionId)
      : active.where('divisions.season_id', '=', division.season_id)
  )
    .orderBy('division_teams.division_id')
    .executeTakeFirst()
  return row?.division_id ?? null
}
