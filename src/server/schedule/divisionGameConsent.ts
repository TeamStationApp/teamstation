import type { Kysely } from 'kysely'

import type { GameIntent } from '../../common/gameApprovals'
import type { Actor } from '../auth/sessions'
import type { Database } from '../db/database'
import { readOnce } from '../db/readOnce'
import { canAdminister } from '../groups/rights'

/** Participation delegates game consent only inside its division, against another member. */
export async function divisionGameConsent(
  db: Kysely<Database>,
  actor: Actor,
  game: Pick<GameIntent, 'divisionId' | 'homeTeamId' | 'awayTeamId'>
): Promise<boolean> {
  if (game.divisionId == null || game.homeTeamId === game.awayTeamId)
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
  return members.has(game.homeTeamId) && members.has(game.awayTeamId)
}
