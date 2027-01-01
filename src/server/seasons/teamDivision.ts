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
    return crossFor({ ...game, division_id: gameDivisionId }, teamId)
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

/** A team's row in a division of a season (`joinedLastBefore`). */
export interface SeasonMembership {
  division_id: string
  active: boolean
  /** The day it first joined. A team that left and came back keeps it. */
  joined_at: Date
}

/**
 * The division a team is known to have played a game at `startAt` in, from
 * its rows in the divisions of the game's season: its active one, when it
 * joined that on or before the start and joined no other of them later.
 * Otherwise it may have moved since, and the answer is null. `division_teams`
 * keeps a division a team left, but not the day it left or came back, so two
 * things cannot be seen: a team that left a division and came back to it
 * twice, and two teams merged into one, which keeps the earlier of their two
 * joining days.
 */
export function joinedLastBefore(
  rows: readonly SeasonMembership[],
  startAt: Date
): string | null {
  const now = rows.find(row => row.active)
  if (now == null || now.joined_at > startAt) return null
  return rows.some(row => row.joined_at > now.joined_at)
    ? null
    : now.division_id
}

/**
 * The divisions these teams are known to have played a game in, filed in
 * `gameDivisionId` and starting at `startAt`: each one's `teamDivisionForGame`
 * unless it may have moved since (`joinedLastBefore`). None for a division
 * in no season. One read, for the game's two teams.
 */
export async function knownTeamDivisions(
  db: Kysely<Database>,
  gameDivisionId: string,
  teamIds: readonly string[],
  startAt: Date
): Promise<string[]> {
  const rows = await db
    .selectFrom('division_teams')
    .innerJoin('divisions', 'divisions.id', 'division_teams.division_id')
    .innerJoin('divisions as filed', 'filed.season_id', 'divisions.season_id')
    .select([
      'division_teams.team_id',
      'division_teams.division_id',
      'division_teams.active',
      'division_teams.joined_at'
    ])
    .where('filed.id', '=', gameDivisionId)
    .where('division_teams.team_id', 'in', teamIds)
    .orderBy('division_teams.division_id')
    .execute()
  return teamIds.flatMap(
    teamId =>
      joinedLastBefore(
        rows.filter(row => row.team_id === teamId),
        startAt
      ) ?? []
  )
}
