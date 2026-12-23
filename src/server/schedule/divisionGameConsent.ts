import type { Kysely } from 'kysely'

import type { GameIntent } from '../../common/gameApprovals'
import type { Actor } from '../auth/sessions'
import type { Database } from '../db/database'
import { readOnce } from '../db/readOnce'
import { canAdminister } from '../groups/rights'

/** The division's active teams, read once for all its games. */
async function activeTeams(
  db: Kysely<Database>,
  divisionId: string
): Promise<Set<string>> {
  return await readOnce(
    db,
    `division_teams:${divisionId}:active`,
    async () =>
      new Set(
        (
          await db
            .selectFrom('division_teams')
            .select('team_id')
            .where('division_id', '=', divisionId)
            .where('active', '=', true)
            .execute()
        ).map(row => row.team_id)
      )
  )
}

/**
 * Participation delegates game consent only inside its division, against
 * another member. A crossover has a member of each of its two divisions, so
 * it takes an administrator of both, and to cancel it only of the one it is
 * filed in.
 */
export async function divisionGameConsent(
  db: Kysely<Database>,
  actor: Actor,
  game: Pick<GameIntent, 'divisionId' | 'homeTeamId' | 'awayTeamId'> & {
    status?: GameIntent['status']
    crossDivisionId?: string | null
  }
): Promise<boolean> {
  if (game.divisionId == null || game.homeTeamId === game.awayTeamId)
    return false
  const asked = [
    game.divisionId,
    ...(game.crossDivisionId == null || game.status === 'cancelled'
      ? []
      : [game.crossDivisionId])
  ]
  for (const id of asked)
    if (!(await canAdminister(db, actor, { kind: 'division', id })))
      return false
  const members = await activeTeams(db, game.divisionId)
  if (game.crossDivisionId == null)
    return members.has(game.homeTeamId) && members.has(game.awayTeamId)
  const visitors = await activeTeams(db, game.crossDivisionId)
  // Either way round, as a change that swaps the sides has them.
  return (
    (members.has(game.homeTeamId) && visitors.has(game.awayTeamId)) ||
    (members.has(game.awayTeamId) && visitors.has(game.homeTeamId))
  )
}
