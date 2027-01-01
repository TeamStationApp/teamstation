import { asObject, asOptional, asString } from 'cleaners'
import type { Kysely } from 'kysely'

import { asLiteral } from '../../common/asLiteral'
import { forbidden, unavailable } from '../../common/errors'
import {
  BASEBALL_GAME_RULES,
  type GameRulesForGame
} from '../../common/gameRules/forGame'
import { type Tool, toolSchema } from '../../common/scoring/actions'
import {
  type RosterTool,
  rosterToolSchema
} from '../../common/scoring/rosterCommands'
import { canCoach, canScore, roleScopes } from '../access'
import { type Actor, isHumanSession } from '../auth/sessions'
import type { Database } from '../db/database'
import { requireVisibleGame } from '../events/requireVisibleGame'

/**
 * What a dictation socket can be talking about.
 *
 * A `start` names a scope and a target. The scope says which tools the LLM is
 * offered and who may speak about the target; the route asks it before any of
 * the utterance's audio is read, on every `start`, so a socket opened while
 * looking at one game is not a capability for another. A later scope — game
 * setup, admin settings — is another entry here and touches neither the route
 * nor the client.
 */
export interface Scope {
  tools: readonly Tool[]
  /** Roster tools, offered beside `tools`. Absent means none. */
  rosterTools?: readonly RosterTool[]
  /**
   * The utterance ends at its transcript: the LLM is never asked, and the
   * socket takes the next `start` as soon as the words are sent.
   */
  transcriptOnly?: boolean
  /** Throws, an `HttpError` or a `TypeError`, unless the actor may speak about the target. */
  authorise: (
    db: Kysely<Database>,
    actor: Actor,
    target: Record<string, unknown>
  ) => Promise<void>
}

const asScoringTarget = asObject({ gameId: asString })
const asRosterTarget = asObject({
  gameId: asString,
  side: asOptional(asLiteral('away', 'home'))
})
const asPracticeTarget = asObject({
  practice: asLiteral(true),
  side: asOptional(asLiteral('away', 'home'))
})

/**
 * Whether the target is a practice game, which lives only on the device that
 * scores it, so there is no game here to ask about. Any person signed in
 * themselves may speak about one, and a machine token may not. A target that
 * also names a game is refused: it would skip that game's own check.
 */
function authorisePractice(
  actor: Actor,
  target: Record<string, unknown>
): boolean {
  if (target.practice === undefined) return false
  asPracticeTarget(target)
  if (target.gameId !== undefined)
    throw new TypeError('A practice game has no gameId')
  if (!isHumanSession(actor)) throw forbidden('Sign in to practice scoring')
  return true
}

/**
 * The roster sheet: a scorekeeper of either team, or a coach or assistant of
 * the team that plays `side`. A coach names his side; a scorekeeper need not.
 */
async function authoriseRoster(
  db: Kysely<Database>,
  actor: Actor,
  target: Record<string, unknown>
): Promise<void> {
  if (authorisePractice(actor, target)) return
  const { gameId, side } = asRosterTarget(target)
  await requireVisibleGame(db, actor.userId, actor.isAdmin, gameId)
  const game = await db
    .selectFrom('games')
    .select(['home_team_id', 'away_team_id'])
    .where('id', '=', gameId)
    .executeTakeFirstOrThrow()
  const roles = await roleScopes(db, actor.userId, actor.isAdmin)
  if (canScore(roles, game.home_team_id) || canScore(roles, game.away_team_id))
    return
  if (
    side != null &&
    canCoach(roles, side === 'home' ? game.home_team_id : game.away_team_id)
  )
    return
  throw forbidden(
    "Only the team's coach, an assistant or a scorekeeper may change its lineup"
  )
}

/**
 * The scopes, as this server offers them: `tess` speaks only where Tess is
 * configured, and, as `/me/tess` does, only to a person signed in themselves,
 * never to a machine token.
 */
export function dictationScopes(options: {
  tess: boolean
}): ReadonlyMap<string, Scope> {
  return new Map<string, Scope>([
    ...SCOPES_BUT_TESS,
    [
      // Tess: what was said becomes the person's next chat message, and Tess
      // reads it with that person's own permissions. The target is `{}`.
      'tess',
      {
        tools: [],
        transcriptOnly: true,
        authorise: async (_db, actor) => {
          if (!options.tess)
            throw unavailable('Tess is not available on this server')
          if (!isHumanSession(actor)) throw forbidden('Sign in to talk to Tess')
        }
      }
    ]
  ])
}

/**
 * The scoring scope's tools under `rules`. Substitutions are roster commands
 * now; the screen still makes the `lineup` actions when they are saved, but
 * the model never does.
 */
export function scoringTools(rules: GameRulesForGame): {
  tools: readonly Tool[]
  rosterTools: readonly RosterTool[]
  rules: GameRulesForGame
} {
  return {
    tools: toolSchema(rules).filter(tool => tool.name !== 'lineup'),
    rosterTools: rosterToolSchema(rules),
    rules
  }
}

const SCOPES_BUT_TESS: ReadonlyArray<[string, Scope]> = [
  [
    'scoring',
    {
      tools: scoringTools(BASEBALL_GAME_RULES).tools,
      rosterTools: scoringTools(BASEBALL_GAME_RULES).rosterTools,
      authorise: async (db, actor, target) => {
        if (authorisePractice(actor, target)) return
        const { gameId } = asScoringTarget(target)
        await requireVisibleGame(db, actor.userId, actor.isAdmin, gameId)
      }
    }
  ],
  [
    'roster',
    {
      tools: [],
      rosterTools: rosterToolSchema(BASEBALL_GAME_RULES),
      authorise: authoriseRoster
    }
  ]
]

/** The scopes on a server without Tess. */
export const SCOPES: ReadonlyMap<string, Scope> = dictationScopes({
  tess: false
})
