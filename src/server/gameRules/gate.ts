import type { Kysely } from 'kysely'

import { MINIMUM_GAME_RULES_PROTOCOL } from '../../common/gameSocket'
import { foldsLikeBaseball } from '../../common/servedGameRules'
import { type Actor, isMachine } from '../auth/sessions'
import type { Database } from '../db/database'
import { loadGameRules } from './loadGameRules'

/**
 * An app built before Game Rules (protocol 7 and below) folds every game as
 * Baseball, so on a game whose rules fold otherwise it would show and save
 * wrong plays. Where a person's app reads or saves a game's plays, such an
 * app is answered `updateRequired` for such a game. API keys and machines
 * are served as before.
 */

export const RULES_UPDATE_MESSAGE =
  'Update TeamStation to score or replay this game.'

/**
 * Whether the request is a person's app below `MINIMUM_GAME_RULES_PROTOCOL`.
 * A missing or unreadable protocol counts as below.
 */
export const olderApp = (actor: Actor, protocol: number | undefined): boolean =>
  actor.apiKey == null &&
  !isMachine(actor) &&
  !((protocol ?? Number.NaN) >= MINIMUM_GAME_RULES_PROTOCOL)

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
