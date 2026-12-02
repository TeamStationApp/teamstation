import type { Kysely } from 'kysely'

import { afterCommit } from '../db/atomic'
import type { Database } from '../db/database'

/**
 * Tells the scoreboard that a committed write changed this game. Fire and
 * forget: whatever the hook throws is logged and never fails the request.
 */
export function tellGameWritten(
  onGameWritten: ((gameId: string) => void) | undefined,
  gameId: string
): void {
  try {
    onGameWritten?.(gameId)
  } catch (error) {
    console.error('onGameWritten %s', gameId, error)
  }
}

/**
 * `tellGameWritten` once what `db` wrote has committed: at once outside a
 * transaction, or, in the transaction `atomic` opened around a write that
 * filled the game's open sides (`withOpenSidesFilled`), once it commits. A
 * write that rolls back tells nothing.
 */
export async function tellGameWrittenOnCommit(
  db: Kysely<Database>,
  onGameWritten: ((gameId: string) => void) | undefined,
  gameId: string
): Promise<void> {
  if (!db.isTransaction) {
    tellGameWritten(onGameWritten, gameId)
    return
  }
  await afterCommit(db, async () => {
    tellGameWritten(onGameWritten, gameId)
  })
}

/**
 * One hook from several, each told in turn, as `tellGameWritten` tells one:
 * a hook that throws is logged, and the ones after it are still told.
 */
export function eachGameWritten(
  ...hooks: Array<(gameId: string) => void>
): (gameId: string) => void {
  return gameId => {
    for (const hook of hooks) tellGameWritten(hook, gameId)
  }
}
