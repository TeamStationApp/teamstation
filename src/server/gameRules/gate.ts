import type { Kysely } from 'kysely'

import type { GameRulesForGame } from '../../common/gameRules/forGame'
import { MINIMUM_GAME_RULES_PROTOCOL } from '../../common/gameSocket'
import { foldsLikeBaseball } from '../../common/servedGameRules'
import { type Actor, isMachine } from '../auth/sessions'
import type { Database } from '../db/database'
import { loadGameRules, resolvedRulesForGame } from './loadGameRules'

/**
 * An app built before Game Rules (protocol 7 and below) folds every game as
 * Baseball, so on a game whose rules fold otherwise it would show and save
 * wrong plays. Where a person's app reads or saves a game's plays, such an
 * app is answered `updateRequired` for such a game. API keys and machines
 * are served as before.
 */

export const RULES_UPDATE_MESSAGE =
  'Update TeamStation to score or replay this game.'

/** Whether the request is a person's: not an API key's or a machine's. */
const person = (actor: Actor): boolean =>
  actor.apiKey == null && !isMachine(actor)

/** Whether a protocol is `MINIMUM_GAME_RULES_PROTOCOL` or above. */
const knowsRules = (protocol: number | undefined): boolean =>
  (protocol ?? Number.NaN) >= MINIMUM_GAME_RULES_PROTOCOL

/**
 * Whether the request is a person's app below `MINIMUM_GAME_RULES_PROTOCOL`.
 * A missing or unreadable protocol counts as below.
 */
export const olderApp = (actor: Actor, protocol: number | undefined): boolean =>
  person(actor) && !knowsRules(protocol)

/**
 * Whether the request is a person's app at `MINIMUM_GAME_RULES_PROTOCOL` or
 * above. Such an app posts the rules the server served it with each save of
 * plays, so a save of its with no rules was folded as Baseball, on a detail
 * read before Game Rules (`rulesUnlikeBaseball`).
 */
export const rulesApp = (actor: Actor, protocol: number | undefined): boolean =>
  person(actor) && knowsRules(protocol)

/**
 * Whether a person's older app must update before it reads or saves this
 * game's plays: the game's rules (its locked ones, else what it resolves to
 * today) do not fold like Baseball. The rules are read only for an older app.
 */
export async function needsRulesUpdate(
  db: Kysely<Database>,
  gameId: string,
  actor: Actor,
  protocol: number | undefined
): Promise<boolean> {
  return (
    olderApp(actor, protocol) &&
    !foldsLikeBaseball(await loadGameRules(db, gameId))
  )
}

/**
 * The game's rules when they do not fold like Baseball: the locked ones the
 * caller read (`locked`), else what the game resolves to today. A save of
 * plays folded as Baseball is refused under them, and its sender folds again
 * under them. Null when they fold like Baseball, and such a save is taken.
 */
export async function rulesUnlikeBaseball(
  db: Kysely<Database>,
  gameId: string,
  locked: GameRulesForGame | null
): Promise<GameRulesForGame | null> {
  const rules = locked ?? (await resolvedRulesForGame(db, gameId))
  return foldsLikeBaseball(rules) ? null : rules
}
