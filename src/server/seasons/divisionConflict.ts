import type { Kysely } from 'kysely'

import { conflict, type HttpError } from '../../common/errors'
import type { Database } from '../db/database'

/**
 * The 409 for a refusal of migration 144's triggers: `TS001` when a team
 * would play in two divisions of one season (its `detail` names the other
 * division), `TS002` when a division's season is not its league's. Undefined
 * for any other error.
 */
export function divisionConflict(error: unknown): HttpError | undefined {
  const { code, detail } = (error ?? {}) as { code?: unknown; detail?: unknown }
  if (code === 'TS001')
    return conflict(`This team already plays in ${String(detail)} this season`)
  if (code === 'TS002') return conflict('That season belongs to another league')
  return undefined
}

/**
 * Runs a write that can make a team active in a division, answering the
 * trigger's refusal as its 409. Thrown inside the caller's transaction, it
 * rolls everything back, so nothing changes.
 */
export async function withDivisionConflict<T>(
  run: () => Promise<T>
): Promise<T> {
  try {
    return await run()
  } catch (error) {
    throw divisionConflict(error) ?? error
  }
}

/**
 * Refuses a division joining a season while one of its active teams plays
 * in another division of that season, before the trigger would: a 409 naming
 * the team and the other division, "Tigers already plays in 10U this season".
 * The trigger's own refusal, left for a race between two joins, names only
 * the division.
 */
export async function refuseSeasonConflict(
  db: Kysely<Database>,
  divisionId: string,
  seasonId: string
): Promise<void> {
  const other = await db
    .selectFrom('division_teams as mine')
    .innerJoin('division_teams as theirs', join =>
      join
        .onRef('theirs.team_id', '=', 'mine.team_id')
        .on('theirs.active', '=', true)
        .onRef('theirs.division_id', '!=', 'mine.division_id')
    )
    .innerJoin('divisions', 'divisions.id', 'theirs.division_id')
    .innerJoin('teams', 'teams.id', 'mine.team_id')
    .select(['divisions.name', 'teams.name as teamName'])
    .where('mine.division_id', '=', divisionId)
    .where('mine.active', '=', true)
    .where('divisions.season_id', '=', seasonId)
    .orderBy('divisions.name')
    .orderBy('divisions.id')
    .orderBy('teams.name')
    .executeTakeFirst()
  if (other != null)
    throw conflict(
      `${other.teamName} already plays in ${other.name} this season`
    )
}
