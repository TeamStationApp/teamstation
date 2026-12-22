import { Router } from 'express'
import type { Kysely, Transaction } from 'kysely'

import {
  badRequest,
  conflict,
  forbidden,
  notFound,
  unauthorized
} from '../../common/errors'
import {
  asStoredGameRules,
  type StoredGameRules
} from '../../common/gameRules/stored'
import { rulesSummary } from '../../common/gameRules/summary'
import {
  checkGameChoices,
  checkStoredGameRules,
  type GameRulesAnswer,
  ownGameRules,
  type TeamRulesAnswer
} from '../../common/servedGameRules'
import {
  adminScopes,
  canScore,
  canSeeTeam,
  roleScopes,
  visibleScopes
} from '../access'
import type { Actor } from '../auth/sessions'
import { lockKeys } from '../db/advisoryLocks'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import { refoldGame } from '../dev/refoldScoredGames'
import { requireVisibleGame } from '../events/requireVisibleGame'
import { groupGameRules, teamDivision } from '../gameRules/chain'
import {
  gameRulesState,
  resolvedRulesForGame
} from '../gameRules/loadGameRules'
import { writeLockedRules } from '../gameRules/lock'
import { isLocked } from '../gameRules/lockedRules'
import { requireActor } from '../middleware/withAuth'
import { withAsync } from '../middleware/withErrors'
import { mayScheduleIn, scheduleRights } from '../schedule/scheduleGames'
import { notifyGameChange } from '../socket/gameChanges'
import { noteScopeChange } from '../socket/syncRevision'
import { requestGameStats } from '../statsBuilder/request'

/**
 * A game's Game Rules: what it folds with, and the writes that set it up
 * before its first pitch or re-lock it after.
 *
 * Before the first pitch a scorer of either team, or a schedule admin of
 * either side, answers the choices its division pair leaves to game
 * start, and a schedule admin may give the game a preset and overrides of
 * its own. Once the game stores anything scored its rules are locked, and
 * both answer 409. An administrator of the game's division, of either side's
 * division when it was locked, or of one of their leagues, may re-apply what
 * the game resolves to now over its locked rules, and what the game stores
 * is folded again under them. A game with no division
 * resolves each side through the team's own rules, so there the team's own
 * division (or, for a team in none, its league) counts for a side locked
 * with no division.
 *
 * Each write runs in one transaction that reads the caller's rights, then
 * locks the game row before its guard, as a post of plays and a reset do, so
 * the guard sees what they committed. Each tells the game's readers: a
 * rules write changes what `GET /games/:gameId` serves. A body that does
 * not clean exactly is refused with 400 before the game row is locked, and
 * nothing is written.
 */

/** The game row a rules write reads, locked. */
interface LockedGame {
  home_team_id: string
  away_team_id: string
  division_id: string | null
  game_rules: unknown
  locked_rules: unknown
  locked_at: Date | null
  home_division_id: string | null
  away_division_id: string | null
}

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

/**
 * What every rules route answers, for this caller: `mayEdit` is whether they
 * may set the game's own rules (the test `PUT /games/:gameId/rules` applies),
 * and `own` is what the game stores of its own.
 */
export async function gameRulesAnswer(
  db: Kysely<Database>,
  gameId: string,
  actor: Actor
): Promise<GameRulesAnswer> {
  const { locked, rules } = await gameRulesState(db, gameId)
  const game = await db
    .selectFrom('games')
    .select(['home_team_id', 'away_team_id', 'division_id', 'game_rules'])
    .where('id', '=', gameId)
    .executeTakeFirst()
  if (game == null) throw notFound()
  const rights = await scheduleRights(db, actor.userId, actor.isAdmin)
  return {
    locked,
    rules,
    summary: rulesSummary(rules.rules, rules.homeRunLimit),
    divisions: rules.divisions,
    mayEdit:
      mayScheduleIn(rights, game.home_team_id, game.division_id) ||
      mayScheduleIn(rights, game.away_team_id, game.division_id),
    own: ownGameRules(game.game_rules)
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
  const { presetId, rules } = await groupGameRules(db, {
    kind: 'team',
    id: teamId
  })
  return { presetId, rules }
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

/**
 * Runs a rules write: the caller's rights read in the transaction under the
 * parent graph's lock, then the game row locked, then `write` with both.
 * Moves the game's `updated_at` and tells its readers.
 */
async function rulesWrite(
  db: Kysely<Database>,
  actor: Actor,
  gameId: string,
  write: (
    trx: Transaction<Database>,
    user: { userId: string; isAdmin: boolean },
    game: LockedGame
  ) => Promise<void>
): Promise<void> {
  await atomic(db, async trx => {
    await lockKeys(trx, ['creation:parent-graph'])
    const user = await liveUser(trx, actor)
    const game = await trx
      .selectFrom('games')
      .select([
        'home_team_id',
        'away_team_id',
        'division_id',
        'game_rules',
        'locked_rules',
        'locked_at',
        'home_division_id',
        'away_division_id'
      ])
      .where('id', '=', gameId)
      .forUpdate()
      .executeTakeFirst()
    if (game == null) throw notFound()
    await write(trx, user, game)
    await trx
      .updateTable('games')
      .set(eb => ({ updated_at: eb.fn('now') }))
      .where('id', '=', gameId)
      .execute()
    noteScopeChange(trx, { gameId })
    await notifyGameChange(trx, { game: gameId, kind: 'game' })
  })
}

/** A schedule admin of either side: a site admin, an admin of a team, of the game's division or its league. */
async function schedulesGame(
  trx: Transaction<Database>,
  user: { userId: string; isAdmin: boolean },
  game: LockedGame
): Promise<boolean> {
  const rights = await scheduleRights(trx, user.userId, user.isAdmin)
  return (
    mayScheduleIn(rights, game.home_team_id, game.division_id) ||
    mayScheduleIn(rights, game.away_team_id, game.division_id)
  )
}

/**
 * An administrator of a division or league whose rules the game was locked
 * under or resolves through: a site admin; an admin of the game's division,
 * of either side's division when it was locked, or of one of their leagues.
 * In a game with no division a side locked with no division resolved its
 * team's own rules, so its team's own division counts, or, for a team in
 * none, its league.
 */
async function reappliesGame(
  trx: Transaction<Database>,
  user: { userId: string; isAdmin: boolean },
  game: LockedGame
): Promise<boolean> {
  const scopes = await adminScopes(trx, user.userId, user.isAdmin)
  if (scopes.isAdmin) return true
  const ownSides =
    game.division_id != null
      ? []
      : [
          ...(game.home_division_id == null ? [game.home_team_id] : []),
          ...(game.away_division_id == null ? [game.away_team_id] : [])
        ]
  const owned: Array<{ teamId: string; divisionId: string | null }> = []
  for (const teamId of ownSides)
    owned.push({ teamId, divisionId: await teamDivision(trx, teamId) })
  const divisionIds = [
    ...new Set(
      [
        game.division_id,
        game.home_division_id,
        game.away_division_id,
        ...owned.map(side => side.divisionId)
      ].filter((id): id is string => id != null)
    )
  ]
  if (divisionIds.some(id => scopes.divisionIds.has(id))) return true
  const undivided = owned
    .filter(side => side.divisionId == null)
    .map(side => side.teamId)
  const leagues = [
    ...(divisionIds.length === 0
      ? []
      : await trx
          .selectFrom('divisions')
          .select('league_id')
          .where('id', 'in', divisionIds)
          .execute()),
    ...(undivided.length === 0
      ? []
      : await trx
          .selectFrom('teams')
          .select('league_id')
          .where('id', 'in', undivided)
          .execute())
  ]
  return leagues.some(
    row => row.league_id != null && scopes.leagueIds.has(row.league_id)
  )
}

/** Writes the game's own stored rules; null when nothing is left. */
async function storeGameRules(
  trx: Transaction<Database>,
  gameId: string,
  stored: StoredGameRules
): Promise<void> {
  await trx
    .updateTable('games')
    .set({
      game_rules:
        Object.keys(stored).length === 0 ? null : JSON.stringify(stored)
    })
    .where('id', '=', gameId)
    .execute()
}

const LOCKED =
  "This game's rules are locked: it has started. An administrator can re-apply them."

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
      res.json(await gameRulesAnswer(db, gameId, actor))
    })
  )

  /**
   * The choices a division pair leaves to game start, before the first
   * pitch: by a scorer of either team or a schedule admin of either side.
   */
  router.put(
    '/games/:gameId/rules/choices',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const gameId = pathParam(req.params.gameId)
      await requireVisibleGame(db, actor.userId, actor.isAdmin, gameId)
      const choices = clean(checkGameChoices, req.body)
      await rulesWrite(db, actor, gameId, async (trx, user, game) => {
        const scopes = await roleScopes(trx, user.userId, user.isAdmin)
        if (
          !canScore(scopes, game.home_team_id) &&
          !canScore(scopes, game.away_team_id) &&
          !(await schedulesGame(trx, user, game))
        )
          throw forbidden(
            "Only a scorer of its teams or an admin of its schedule may answer a game's rule choices"
          )
        if (isLocked(game)) throw conflict(LOCKED)
        const { preset, overrides } = asStoredGameRules(game.game_rules)
        await storeGameRules(trx, gameId, {
          ...(preset == null ? {} : { preset }),
          ...(overrides == null ? {} : { overrides }),
          ...(Object.keys(choices).length === 0 ? {} : { choices })
        })
      })
      res.json(await gameRulesAnswer(db, gameId, actor))
    })
  )

  /** The game's own preset and overrides, before the first pitch: by a schedule admin. */
  router.put(
    '/games/:gameId/rules',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const gameId = pathParam(req.params.gameId)
      await requireVisibleGame(db, actor.userId, actor.isAdmin, gameId)
      if (!Object.hasOwn(req.body ?? {}, 'gameRules'))
        throw badRequest('Send the game rules, or null to clear them')
      const { preset, overrides } =
        req.body.gameRules === null
          ? {}
          : clean(checkStoredGameRules, req.body.gameRules)
      await rulesWrite(db, actor, gameId, async (trx, user, game) => {
        if (!(await schedulesGame(trx, user, game)))
          throw forbidden(
            "Only an admin of its teams, its division or its league may set a game's rules"
          )
        if (isLocked(game)) throw conflict(LOCKED)
        const { choices } = asStoredGameRules(game.game_rules)
        await storeGameRules(trx, gameId, {
          ...(preset == null ? {} : { preset }),
          ...(overrides == null ? {} : { overrides }),
          ...(choices == null ? {} : { choices })
        })
      })
      res.json(await gameRulesAnswer(db, gameId, actor))
    })
  )

  /**
   * Re-locks a started game with what it resolves to now, as after its
   * league's rules changed: by an administrator of its division, of either
   * side's division when it was locked, or of one of their leagues; in a
   * game with no division, of a side's own team division or league
   * (`reappliesGame`). The game's stored plays are folded again under them
   * (`refoldGame`), or, where they no longer play, it is refused with 409.
   * Its scorer's next save under the old rules is refused as stale.
   */
  router.post(
    '/games/:gameId/rules/reapply',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const gameId = pathParam(req.params.gameId)
      await requireVisibleGame(db, actor.userId, actor.isAdmin, gameId)
      await rulesWrite(db, actor, gameId, async (trx, user, game) => {
        if (!(await reappliesGame(trx, user, game)))
          throw forbidden(
            "Only an admin of its division or league may re-apply a game's rules"
          )
        if (!isLocked(game))
          throw conflict("This game's rules are not locked yet")
        await writeLockedRules(
          trx,
          gameId,
          await resolvedRulesForGame(trx, gameId)
        )
        // What the game stores was folded under the old rules: its plays
        // and at-bat are folded again under the new ones and written as a
        // scorer's save writes them, its line score and score with them, so
        // what it stores is what every replay of it now folds. Rules its
        // scored plays no longer play under are refused, and the old lock
        // stays.
        const refold = await refoldGame(trx, gameId, false)
        if (refold.kind === 'skipped')
          throw conflict(
            `This game's scored plays do not play under the rules it resolves to now: ${refold.problem}`
          )
        await requestGameStats(trx, gameId)
      })
      res.json(await gameRulesAnswer(db, gameId, actor))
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
