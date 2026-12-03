import type { Kysely } from 'kysely'

import type { GameRulesForGame } from '../../common/gameRules/forGame'
import { pregameRecord } from '../../common/scoring/sideSwap'
import { foldsAlike } from '../../common/servedGameRules'
import type { Database } from '../db/database'
import { resolvedRulesForGame } from './loadGameRules'
import { type LockColumns, lockedRulesOf } from './lockedRules'

/**
 * A game's rules are locked in the transaction that first stores anything
 * scored, and released when a post or a reset leaves it storing nothing
 * scored again. Locked rules are never rewritten by a post, and never
 * resolved again: only an administrator's reapply replaces them.
 */

/**
 * Whether a post's rules would fold the game otherwise than its locked ones.
 * Only what folds is compared: two sets that differ in preset id, exhibition,
 * choices or division snapshot store the same plays, so a session that opens
 * on Baseball is accepted on any game whose locked rules fold like Baseball.
 */
export const rulesChanged = (
  locked: GameRulesForGame,
  posted: GameRulesForGame
): boolean => !foldsAlike(locked, posted)

/**
 * Whether a game left with these stored plays and this at-bat stores
 * anything scored: a play, or an at-bat past its pregame, which is what
 * `atBatWrite` stores as non-null and what `maySwapSides` refuses.
 */
export const storesScoring = (
  plays: readonly unknown[],
  currentPlay: unknown
): boolean => plays.length > 0 || !pregameRecord(currentPlay)

/** The lock's columns, cleared: what a reset and a take-back of the first pitch write. */
export const RELEASED_LOCK = Object.freeze({
  locked_rules: null,
  locked_at: null,
  home_division_id: null,
  away_division_id: null,
  home_division_class: null,
  away_division_class: null
})

/**
 * Writes `rules` as the game's locked rules, now, with its division
 * snapshot, over any lock it holds (an administrator's reapply), or with
 * `unlockedOnly` only to a game that holds none. Answers whether it wrote.
 */
export async function writeLockedRules(
  trx: Kysely<Database>,
  gameId: string,
  rules: GameRulesForGame,
  options: { unlockedOnly?: boolean } = {}
): Promise<boolean> {
  let write = trx
    .updateTable('games')
    .set(eb => ({
      locked_rules: JSON.stringify(rules),
      locked_at: eb.fn('now'),
      home_division_id: rules.divisions.home?.id ?? null,
      away_division_id: rules.divisions.away?.id ?? null,
      home_division_class: rules.divisions.home?.class ?? null,
      away_division_class: rules.divisions.away?.class ?? null
    }))
    .where('id', '=', gameId)
  if (options.unlockedOnly === true)
    write = write
      .where('locked_rules', 'is', null)
      .where('locked_at', 'is', null)
  const written = await write.executeTakeFirst()
  return Number(written.numUpdatedRows) > 0
}

/**
 * The game's locked rules, locking them now when it has none: the posted
 * rules when the post carried readable ones, else what the game resolves to.
 * Either way the division snapshot is what the game resolves to: it folds
 * nothing, and decides who may reapply the game (`reappliesGame`), so a post
 * that names another division, or a phone's older one, never writes it.
 * `held` is the game's lock as the caller read it under the game row's lock,
 * which spares reading it again. The write takes only an unlocked row, so a
 * lock is never overwritten here, whoever wrote it first.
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
  const resolved = await resolvedRulesForGame(trx, gameId)
  const rules =
    posted == null ? resolved : { ...posted, divisions: resolved.divisions }
  if (await writeLockedRules(trx, gameId, rules, { unlockedOnly: true }))
    return rules
  // Somebody else locked it since `held`, or since the read above.
  const since = await read()
  return (since == null ? null : lockedRulesOf(gameId, since)) ?? rules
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
