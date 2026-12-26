import type { Kysely } from 'kysely'

import type { GameIntent } from '../../common/gameApprovals'
import { namedTeamIds } from '../../common/openSides'
import type { Actor } from '../auth/sessions'
import type { Database } from '../db/database'
import { readOnce } from '../db/readOnce'
import { canAdminister } from '../groups/rights'

/**
 * Participation delegates game consent only inside its division, against another
 * member. An open side needs no consent: the named sides must each be an
 * active team of the division.
 */
export async function divisionGameConsent(
  db: Kysely<Database>,
  actor: Actor,
  game: Pick<GameIntent, 'divisionId' | 'homeTeamId' | 'awayTeamId'>
): Promise<boolean> {
  const named = namedTeamIds(game.homeTeamId, game.awayTeamId)
  if (game.divisionId == null || (named.length === 2 && named[0] === named[1]))
    return false
  if (
    !(await canAdminister(db, actor, { kind: 'division', id: game.divisionId }))
  )
    return false
  const divisionId = game.divisionId
  // The division's active teams, read once for all its games.
  const members = await readOnce(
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
  return named.every(teamId => members.has(teamId))
}
