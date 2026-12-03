import type { Kysely } from 'kysely'

import {
  asGameRulesForGame,
  type GameRulesForGame
} from '../../common/gameRules/forGame'
import { pregameRecord } from '../../common/scoring/sideSwap'
import { foldsAlike } from '../../common/servedGameRules'
import type { Database } from '../db/database'
import { resolvedRulesForGame } from './loadGameRules'

/**
 * A game's rules are locked in the transaction that first stores anything
 * scored, and released when a post or a reset leaves it storing nothing
 * scored again. Locked rules are never rewritten by a post.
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

/** Writes `rules` as the game's locked rules, now, with its division snapshot. */
export async function writeLockedRules(
  trx: Kysely<Database>,
  gameId: string,
  rules: GameRulesForGame
): Promise<void> {
  await trx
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
    .execute()
}

/**
 * The game's locked rules, locking them now when it has none: the posted
 * rules when the post carried readable ones, else what the game resolves to.
 */
export async function lockGameRules(
  trx: Kysely<Database>,
  gameId: string,
  posted: GameRulesForGame | null
): Promise<GameRulesForGame> {
  const game = await trx
    .selectFrom('games')
    .select('locked_rules')
    .where('id', '=', gameId)
    .executeTakeFirst()
  const locked = asGameRulesForGame(game?.locked_rules)
  if (locked != null) return locked
  const rules = posted ?? (await resolvedRulesForGame(trx, gameId))
  await writeLockedRules(trx, gameId, rules)
  return rules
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
