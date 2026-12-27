import type { Kysely } from 'kysely'

import type { GameRequestTerms } from '../../common/gameApprovals'
import { namedTeamIds } from '../../common/openSides'
import type { Database } from '../db/database'
import type { Clock } from '../groups/requests'
import { noteScopeChange } from '../socket/syncRevision'
import { refreshFieldWarnings } from '../venues/fieldWarnings'
import { proposalDivisions } from './pendingProjection'

/** Tell every team and division whose schedule shows this proposal. */
export function noteProposalScheduleScopes(
  db: Kysely<Database>,
  terms: GameRequestTerms
): void {
  const teams = new Set([
    ...namedTeamIds(terms.game.homeTeamId, terms.game.awayTeamId),
    ...(terms.affectedTeamIds ?? [])
  ])
  for (const teamId of teams) noteScopeChange(db, { teamId })
  const divisions = new Set([
    ...(terms.game.divisionId == null ? [] : [terms.game.divisionId]),
    ...proposalDivisions(terms)
  ])
  for (const divisionId of divisions)
    noteScopeChange(db, { divisionId, ofGames: true })
}

/**
 * Closes the changes of a game still waiting for approval, once the game
 * itself has changed under them: each was asked of the game as it was
 * (`expected`), so none can be accepted any more. Every schedule that shows
 * one is told, and the field it held is free. The caller tells the game's
 * own change (`notifyGameChange`).
 */
export async function supersedeGameRequests(
  db: Kysely<Database>,
  gameId: string,
  clock: Clock
): Promise<void> {
  const closed = await db
    .updateTable('group_requests')
    .set({ status: 'superseded', resolved_at: clock.now() })
    .where('kind', '=', 'game')
    .where('status', '=', 'pending')
    .where('game_id', '=', gameId)
    .returning('terms')
    .execute()
  if (closed.length === 0) return
  const terms = closed.map(row => row.terms as GameRequestTerms)
  for (const each of terms) noteProposalScheduleScopes(db, each)
  await refreshFieldWarnings(
    db,
    terms.map(each => each.game.fieldId),
    clock,
    [gameId]
  )
}
