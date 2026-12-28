import type { Transaction } from 'kysely'

import { makeId } from '../../common/ids'
import type { Database } from '../db/database'
import { noteScopeChange } from '../socket/syncRevision'

/**
 * Lets this person see this game as a member does, for good (`game_access`),
 * and nothing else of its teams. Answers whether that is new: somebody let in
 * before keeps the row he has, and nobody is told anything.
 *
 * Only his own Home and schedule screens are told, by a notice that names him
 * and not the game: one that named the game would reload the screens of
 * everybody who sees it. A socket that opens the game reads what he may see
 * afresh, so no other screen of his waits on this.
 *
 * `trx` is a transaction `atomic` opened, which announces the notice.
 */
export async function grantGame(
  trx: Transaction<Database>,
  gameId: string,
  userId: string
): Promise<boolean> {
  const added = await trx
    .insertInto('game_access')
    .values({ id: makeId('gameAccess'), game_id: gameId, user_id: userId })
    .onConflict(conflict =>
      conflict.columns(['game_id', 'user_id']).doNothing()
    )
    .returning('id')
    .executeTakeFirst()
  if (added == null) return false
  noteScopeChange(trx, { userId })
  return true
}
