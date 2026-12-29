import { Router } from 'express'
import type { Kysely, Transaction } from 'kysely'

import {
  badRequest,
  forbidden,
  notFound,
  unauthorized
} from '../../common/errors'
import { resolveGameRules } from '../../common/gameRules/resolve'
import { rulesSummary } from '../../common/gameRules/summary'
import {
  checkHomeRunAnswer,
  type GameRulesAnswer,
  type TeamRulesAnswer
} from '../../common/servedGameRules'
import { canScore, canSeeTeam, roleScopes, visibleScopes } from '../access'
import type { Actor } from '../auth/sessions'
import { lockKeys } from '../db/advisoryLocks'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import { requireVisibleGame } from '../events/requireVisibleGame'
import { teamDivision, teamLevels } from '../gameRules/chain'
import { gameRulesState } from '../gameRules/loadGameRules'
import { requireActor } from '../middleware/withAuth'
import { withAsync } from '../middleware/withErrors'
import { mayScheduleIn, scheduleRights } from '../schedule/scheduleGames'
import { notifyGameChange } from '../socket/gameChanges'
import { noteScopeChange } from '../socket/syncRevision'

/**
 * A game's Game Rules: what it folds with, and the answer to the question a
 * league may leave to game start, whose home run limit applies.
 *
 * A scorer of either team, or a schedule admin of either side, answers it.
 * The first answer is the game's: it is stored only while the question is
 * open, and an answer that comes second, or after the first pitch, is not an
 * error but served the rules the game has.
 *
 * The write runs in one transaction that reads the caller's rights, then
 * locks the game row, as a post of plays and a reset do, so it sees what
 * they committed. It tells the game's readers: an answer changes what
 * `GET /games/:gameId` serves.
 */

function pathParam(value: string | string[] | undefined): string {
  if (typeof value !== 'string' || value === '') throw notFound()
  return value
}

/** A body cleaned strictly: a `TypeError` naming the bad field is a 400. */
function clean<T>(fn: (raw: unknown) => T, raw: unknown): T {
  try {
    return fn(raw)
  } catch (error) {
    if (error instanceof TypeError) throw badRequest(error.message)
    throw error
  }
}

/** What both of a game's rules routes answer. */
export async function gameRulesAnswer(
  db: Kysely<Database>,
  gameId: string
): Promise<GameRulesAnswer> {
  const { locked, rules } = await gameRulesState(db, gameId)
  return {
    locked,
    rules,
    summary: rulesSummary(rules.rules, rules.homeRunLimit)
  }
}

/**
 * `GET /teams/:teamId/rules`'s answer, or null when this caller may not see
 * the team's own rules: a member of the team (or a site admin), or a
 * schedule admin of the team or its division. Null too for an unknown team,
 * so the answer does not say which teams exist.
 */
export async function teamRulesAnswer(
  db: Kysely<Database>,
  teamId: string,
  actor: Actor
): Promise<TeamRulesAnswer | null> {
  const team = await db
    .selectFrom('teams')
    .select('id')
    .where('id', '=', teamId)
    .executeTakeFirst()
  if (team == null) return null
  const scopes = await visibleScopes(db, actor.userId, actor.isAdmin)
  if (!canSeeTeam(scopes, teamId)) {
    const rights = await scheduleRights(db, actor.userId, actor.isAdmin)
    if (!mayScheduleIn(rights, teamId, await teamDivision(db, teamId)))
      return null
  }
  const { rules } = resolveGameRules(await teamLevels(db, teamId))
  return { rules }
}

/** The caller as the database holds them now: 401 when signed out since. */
async function liveUser(
  trx: Transaction<Database>,
  actor: Actor
): Promise<{ userId: string; isAdmin: boolean }> {
  const user = await trx
    .selectFrom('users')
    .select(['is_admin', 'disabled_at', 'merged_into'])
    .where('id', '=', actor.userId)
    .executeTakeFirst()
  if (user == null || user.disabled_at != null || user.merged_into != null)
    throw unauthorized()
  return { userId: actor.userId, isAdmin: user.is_admin }
}

/** Stores the answer while the game still asks for one, and tells its readers. */
async function answerGame(
  db: Kysely<Database>,
  actor: Actor,
  gameId: string,
  body: unknown
): Promise<void> {
  const answer = clean(checkHomeRunAnswer, body)
  await atomic(db, async trx => {
    await lockKeys(trx, ['creation:parent-graph'])
    const user = await liveUser(trx, actor)
    const game = await trx
      .selectFrom('games')
      .select(['home_team_id', 'away_team_id', 'division_id'])
      .where('id', '=', gameId)
      .forUpdate()
      .executeTakeFirst()
    if (game == null) throw notFound()
    const scopes = await roleScopes(trx, user.userId, user.isAdmin)
    const teams = [game.home_team_id, game.away_team_id]
    if (!teams.some(teamId => canScore(scopes, teamId))) {
      const rights = await scheduleRights(trx, user.userId, user.isAdmin)
      if (!teams.some(id => mayScheduleIn(rights, id, game.division_id)))
        throw forbidden(
          "Only a scorer of its teams or an admin of its schedule may answer a game's question"
        )
    }
    const { locked, rules } = await gameRulesState(trx, gameId)
    if (locked || rules.pending.length === 0) return
    await trx
      .updateTable('games')
      .set(eb => ({ home_run_rule: answer, updated_at: eb.fn('now') }))
      .where('id', '=', gameId)
      .execute()
    noteScopeChange(trx, { gameId })
    await notifyGameChange(trx, { game: gameId, kind: 'game' })
  })
}

export function gameRulesRoutes(db: Kysely<Database>): Router {
  const router = Router()

  router.get(
    '/games/:gameId/rules',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const gameId = pathParam(req.params.gameId)
      await requireVisibleGame(db, actor.userId, actor.isAdmin, gameId)
      res.json(await gameRulesAnswer(db, gameId))
    })
  )

  /**
   * Whose home run limit applies, where the league leaves it to game start:
   * by a scorer of either team or a schedule admin of either side.
   */
  router.put(
    '/games/:gameId/rules/choices',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const gameId = pathParam(req.params.gameId)
      await requireVisibleGame(db, actor.userId, actor.isAdmin, gameId)
      await answerGame(db, actor, gameId, req.body)
      res.json(await gameRulesAnswer(db, gameId))
    })
  )

  /**
   * The rules a team plays under by default, for its plan grid and its
   * players' positions: to a member of the team or a schedule admin of it.
   * Anybody else gets 404, as for an unknown team.
   */
  router.get(
    '/teams/:teamId/rules',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const teamId = pathParam(req.params.teamId)
      const answer = await teamRulesAnswer(db, teamId, actor)
      if (answer == null) throw notFound()
      res.json(answer)
    })
  )

  return router
}
