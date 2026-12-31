import type { Kysely } from 'kysely'

import { conflict, type HttpError } from '../../common/errors'
import type { GameRulesForGame } from '../../common/gameRules/forGame'
import { carriesScore } from '../../common/scoring/lineup'
import { pregameRecord } from '../../common/scoring/sideSwap'
import { foldsAlike } from '../../common/servedGameRules'
import type { Database } from '../db/database'
import { type ResolvedGame, resolvedGame } from './loadGameRules'
import { isLocked, type LockColumns, lockedRulesOf } from './lockedRules'

/**
 * A game's rules are locked in the transaction that first stores anything
 * scored, and released when a post or a reset leaves it storing nothing
 * scored again. Locked rules are never rewritten, and never resolved again.
 */

/**
 * Whether a post's rules would fold the game otherwise than its locked ones.
 * Only what folds is compared: two answers that come to the same limits store
 * the same plays, and a session that opens on Baseball is accepted on any game whose locked rules fold like Baseball.
 */
export const rulesChanged = (
  locked: GameRulesForGame,
  posted: GameRulesForGame
): boolean => !foldsAlike(locked, posted)

/** The refusal of a post folded under other rules than the game's locked ones. */
export const RULES_CHANGED = "This game's rules changed since it was opened"

/** The refusal of a post folded otherwise than `rules`, the game's. */
export const rulesRefusal = (rules: GameRulesForGame): HttpError =>
  conflict(RULES_CHANGED, { stale: true, reason: 'rulesChanged', rules })

/**
 * Whether a game left with these stored plays and this at-bat stores
 * anything scored: a play, or an at-bat past its pregame, which is what
 * `atBatWrite` stores as non-null and what `maySwapSides` refuses.
 */
export const storesScoring = (
  plays: readonly unknown[],
  currentPlay: unknown
): boolean => plays.length > 0 || !pregameRecord(currentPlay)

/**
 * Whether these are only the score a game was reopened with (`carriedScore`)
 * and nothing scored on it. Such a game does not lock the rules while its
 * league's question is open: it is asked before the first thing scored.
 */
export const onlyCarriesScore = (
  plays: ReadonlyArray<{ result: { eventType?: string } }>,
  currentPlay: unknown
): boolean =>
  plays.length > 0 && plays.every(carriesScore) && pregameRecord(currentPlay)

/** The lock's columns, cleared: what a reset and a take-back of the first pitch write. */
export const RELEASED_LOCK = Object.freeze({
  locked_rules: null,
  locked_at: null,
  home_division_id: null,
  away_division_id: null
})

/**
 * Writes `rules` as the locked rules of a game that holds none, now, with
 * the division each side plays it for. Answers whether it wrote: a lock is
 * never overwritten.
 */
export async function writeLockedRules(
  trx: Kysely<Database>,
  gameId: string,
  { rules, divisions }: ResolvedGame
): Promise<boolean> {
  const written = await trx
    .updateTable('games')
    .set(eb => ({
      locked_rules: JSON.stringify(rules),
      locked_at: eb.fn('now'),
      home_division_id: divisions.home,
      away_division_id: divisions.away
    }))
    .where('id', '=', gameId)
    .where('locked_rules', 'is', null)
    .where('locked_at', 'is', null)
    .executeTakeFirst()
  return Number(written.numUpdatedRows) > 0
}

/**
 * The game's locked rules, locking them now when it has none: the posted
 * rules when the post carried readable ones, else what the game resolves to.
 * Either way the divisions are what the game resolves to: they fold nothing,
 * and a phone's may be older. `held` is the game's lock as the caller read
 * it under the game row's lock, which spares reading it again.
 *
 * An answer given at game start with no connection arrives in the posted
 * rules: it is the game's where nobody has answered yet. Where another
 * scorer's was stored first, that one stays the game's: a post that folds the
 * same is taken and the game's own rules are locked, and one that folds
 * otherwise is refused with them, as one folded under any other rules is. A
 * post still asking the question the game has an answer to folds otherwise.
 */
export async function lockGameRules(
  trx: Kysely<Database>,
  gameId: string,
  posted: GameRulesForGame | null,
  held?: LockColumns
): Promise<GameRulesForGame> {
  const read = async (): Promise<LockColumns | undefined> =>
    await trx
      .selectFrom('games')
      .select(['locked_rules', 'locked_at'])
      .where('id', '=', gameId)
      .executeTakeFirst()
  const row = held ?? (await read())
  const locked = row == null ? null : lockedRulesOf(gameId, row)
  if (locked != null) return locked
  const resolved = await resolvedGame(trx, gameId)
  let rules = posted ?? resolved.rules
  if (posted != null && (posted.answer != null || posted.pending.length > 0)) {
    const { answer, pending } = resolved.rules
    if (answer != null && answer !== posted.answer) {
      if (rulesChanged(resolved.rules, posted))
        throw rulesRefusal(resolved.rules)
      rules = resolved.rules
    }
    if (posted.answer != null && pending.length > 0)
      await trx
        .updateTable('games')
        .set({ home_run_rule: posted.answer })
        .where('id', '=', gameId)
        .execute()
  }
  if (
    await writeLockedRules(trx, gameId, {
      rules,
      divisions: resolved.divisions
    })
  )
    return rules
  // Somebody else locked it since `held`, or since the read above.
  const since = await read()
  return (since == null ? null : lockedRulesOf(gameId, since)) ?? rules
}

/**
 * Clears the game's lock when it stores nothing scored, for a write that
 * leaves its plays alone. A game with any keeps it.
 */
export async function releaseUnscored(
  trx: Kysely<Database>,
  gameId: string
): Promise<void> {
  const game = await trx
    .selectFrom('games')
    .select(['currentPlay', 'locked_rules', 'locked_at'])
    .where('id', '=', gameId)
    .executeTakeFirst()
  if (game == null || !isLocked(game)) return
  const plays = await trx
    .selectFrom('events')
    .select('id')
    .where('gameId', '=', gameId)
    .limit(1)
    .execute()
  if (!storesScoring(plays, game.currentPlay))
    await releaseGameRules(trx, gameId)
}

/** Clears the game's lock, so the next first pitch locks afresh. */
export async function releaseGameRules(
  trx: Kysely<Database>,
  gameId: string
): Promise<void> {
  await trx
    .updateTable('games')
    .set(RELEASED_LOCK)
    .where('id', '=', gameId)
    .execute()
}
