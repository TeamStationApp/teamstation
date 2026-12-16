import { Router } from 'express'
import { type Kysely, sql, type Transaction } from 'kysely'

import {
  badRequest,
  conflict,
  forbidden,
  notFound,
  unauthorized
} from '../../common/errors'
import {
  checkForfeitBody,
  type ForfeitAnswer,
  type ForfeitBody
} from '../../common/officialResult'
import { adminScopes } from '../access'
import type { Actor } from '../auth/sessions'
import { lockKeys } from '../db/advisoryLocks'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import { requireVisibleGame } from '../events/requireVisibleGame'
import {
  lockGameRules,
  releaseGameRules,
  storesScoring
} from '../gameRules/lock'
import {
  doubleForfeitSql,
  OFFICIAL_CLEARED,
  officialResultOf
} from '../games/officialResult'
import { scoringActivitySql } from '../games/scoringActivity'
import { requireActor } from '../middleware/withAuth'
import { withAsync } from '../middleware/withErrors'
import { mayScheduleIn, scheduleRights } from '../schedule/scheduleGames'
import { notifyGameChange } from '../socket/gameChanges'
import { noteGameFigures } from '../socket/syncRevision'

/**
 * A game's official result: `POST /games/:gameId/forfeit` makes a game final
 * as a forfeit by one team (`{forfeitingTeamId}`) or both (`{both: true}`),
 * and `DELETE` takes it back. A single forfeit scores the game's
 * `forfeitScore`, a double forfeit 0–0; the plays and played scores stay as
 * they were, and the game's rules are locked (an unlocked game locks what it
 * resolves to), so a double forfeit counts by the rules it was entered
 * under. The undo clears the result, gives the game the status its plays
 * make it, and releases the lock of a game that stores nothing scored.
 *
 * Who may: a site admin, or an admin of the game's division or of that
 * division's league, either side or both. In a game with no division, a
 * team's schedule admin forfeits only their own team, and nobody but a site
 * admin enters a double forfeit there. A forfeit replaces one the game
 * already holds only when its caller may also undo that one; otherwise it is
 * a 409, so neither team can overwrite the other's forfeit.
 *
 * Each write runs in one transaction that takes the keys a withdrawal takes,
 * reads the caller as the database holds them now, and locks the game row
 * before its guards, as a post of plays and a reset do. It tells the game's
 * readers, its teams and its division.
 */

/** The game row a forfeit write reads, locked. */
interface LockedGame {
  home_team_id: string
  away_team_id: string
  division_id: string | null
  status: string
  official_result: 'forfeit' | 'doubleForfeit' | null
  forfeiting_team_id: string | null
  locked_rules: unknown
  locked_at: Date | null
  currentPlay: unknown
  scoringOwner: string | null
  home_score: number | null
  away_score: number | null
  lineups_digest: string | null
}

/** What is being forfeited or undone: one team's forfeit, both, or nothing held. */
export type Which = { teamId: string } | { both: true } | { none: true }

/** The result a game holds now, as a `Which`. */
export function heldResult(
  game: Pick<LockedGame, 'official_result' | 'forfeiting_team_id'>
): Which {
  if (game.official_result == null) return { none: true }
  if (game.official_result === 'doubleForfeit') return { both: true }
  return { teamId: game.forfeiting_team_id ?? '' }
}

function pathParam(value: string | string[] | undefined): string {
  if (typeof value !== 'string' || value === '') throw notFound()
  return value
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
 * Whether the caller may forfeit `which` in this game, or undo it
 * (`undo: true`, which only changes the refusal's words): see the module
 * comment. A game with no division that holds no result may be undone by
 * either team's schedule admin, who then meets its 409.
 */
export async function mayForfeit(
  trx: Kysely<Database>,
  user: { userId: string; isAdmin: boolean },
  game: Pick<LockedGame, 'home_team_id' | 'away_team_id' | 'division_id'>,
  which: Which,
  undo = false
): Promise<{ may: true } | { may: false; reason: string }> {
  const act = undo ? 'undo this forfeit' : 'forfeit this game'
  const scopes = await adminScopes(trx, user.userId, user.isAdmin)
  if (scopes.isAdmin) return { may: true }
  if (game.division_id != null) {
    if (scopes.divisionIds.has(game.division_id)) return { may: true }
    const division = await trx
      .selectFrom('divisions')
      .select('league_id')
      .where('id', '=', game.division_id)
      .executeTakeFirst()
    if (division?.league_id != null && scopes.leagueIds.has(division.league_id))
      return { may: true }
    return {
      may: false,
      reason: `Only an admin of its division or league may ${act}`
    }
  }
  if ('both' in which)
    return {
      may: false,
      reason: undo
        ? 'Only a site admin may undo a double forfeit of a game with no division'
        : 'Only a site admin may enter a double forfeit of a game with no division'
    }
  const rights = await scheduleRights(trx, user.userId, user.isAdmin)
  if ('teamId' in which)
    return mayScheduleIn(rights, which.teamId, null)
      ? { may: true }
      : {
          may: false,
          reason: `Only an admin of the forfeiting team may ${act}`
        }
  return mayScheduleIn(rights, game.home_team_id, null) ||
    mayScheduleIn(rights, game.away_team_id, null)
    ? { may: true }
    : {
        may: false,
        reason: 'Only an admin of either team may undo a forfeit of this game'
      }
}

/**
 * The status a game's plays make it once its forfeit is undone, as its
 * posts would leave it: final when a stored play ends it (a live post's
 * `final_score`), or when an outside scorer's or a typed-in game that no
 * live post wrote (none kept its `lineups_digest`) holds both scores, as a
 * replace post makes it; under way when something is scored; else
 * scheduled. A live scorer's game holds its running score, and stays under
 * way until its `final_score`.
 */
async function statusWithoutForfeit(
  trx: Transaction<Database>,
  gameId: string,
  game: LockedGame
): Promise<'scheduled' | 'inProgress' | 'final'> {
  const ended = await trx
    .selectFrom('events')
    .select('id')
    .where('gameId', '=', gameId)
    .where('eventType', '=', 'final_score')
    .executeTakeFirst()
  if (ended != null) return 'final'
  if (
    game.scoringOwner !== 'teamstation' &&
    game.home_score != null &&
    game.away_score != null &&
    game.lineups_digest == null
  )
    return 'final'
  const { started } = await trx
    .selectFrom('games')
    .select(scoringActivitySql(sql.ref('games.currentPlay')).as('started'))
    .where('games.id', '=', gameId)
    .executeTakeFirstOrThrow()
  return started ? 'inProgress' : 'scheduled'
}

/**
 * Runs a forfeit write: the keys a withdrawal takes, the caller, the game
 * row locked, then `write`. Notes the game, its teams and its division, and
 * tells the game's readers, in the same transaction.
 */
async function forfeitWrite(
  db: Kysely<Database>,
  actor: Actor,
  gameId: string,
  write: (
    trx: Transaction<Database>,
    user: { userId: string; isAdmin: boolean },
    game: LockedGame
  ) => Promise<void>
): Promise<ForfeitAnswer> {
  return await atomic(db, async trx => {
    await lockKeys(trx, ['creation:parent-graph', `game:${gameId}`])
    const user = await liveUser(trx, actor)
    const game = await trx
      .selectFrom('games')
      .select([
        'home_team_id',
        'away_team_id',
        'division_id',
        'status',
        'official_result',
        'forfeiting_team_id',
        'locked_rules',
        'locked_at',
        'currentPlay',
        'scoringOwner',
        'home_score',
        'away_score',
        'lineups_digest'
      ])
      .where('id', '=', gameId)
      .forUpdate()
      .executeTakeFirst()
    if (game == null) throw notFound()
    await write(trx, user, game)
    await noteGameFigures(trx, gameId)
    await notifyGameChange(trx, { game: gameId, kind: 'game' })
    const row = await trx
      .selectFrom('games')
      .select([
        'status',
        'official_result',
        'forfeiting_team_id',
        'official_home_score',
        'official_away_score'
      ])
      .select(doubleForfeitSql.as('double_forfeit'))
      .where('id', '=', gameId)
      .executeTakeFirstOrThrow()
    return { status: row.status, officialResult: officialResultOf(row) }
  })
}

/** A body cleaned strictly: a `TypeError` naming the bad field is a 400. */
function cleanBody(raw: unknown): ForfeitBody {
  try {
    return checkForfeitBody(raw)
  } catch (error) {
    if (error instanceof TypeError) throw badRequest(error.message)
    throw error
  }
}

export function forfeitRoutes(db: Kysely<Database>): Router {
  const router = Router()

  router.post(
    '/games/:gameId/forfeit',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const gameId = pathParam(req.params.gameId)
      await requireVisibleGame(db, actor.userId, actor.isAdmin, gameId)
      const body = cleanBody(req.body)
      res.json(
        await forfeitWrite(db, actor, gameId, async (trx, user, game) => {
          const teams = [game.home_team_id, game.away_team_id]
          if (
            'forfeitingTeamId' in body &&
            !teams.includes(body.forfeitingTeamId)
          )
            throw badRequest("forfeitingTeamId is not one of the game's teams")
          const which: Which =
            'both' in body ? { both: true } : { teamId: body.forfeitingTeamId }
          const rights = await mayForfeit(trx, user, game, which)
          if (!rights.may) throw forbidden(rights.reason)
          if (game.status === 'cancelled')
            throw conflict('This game is cancelled')
          // Replacing a result undoes it: only someone who may undo it may.
          const held = heldResult(game)
          if (
            !('none' in held) &&
            !(await mayForfeit(trx, user, game, held, true)).may
          )
            throw conflict('This game already has a forfeit you may not undo')
          const rules = await lockGameRules(trx, gameId, null, game)
          const { winner, loser } = rules.rules.forfeitScore
          const forfeiter = 'teamId' in which ? which.teamId : null
          await trx
            .updateTable('games')
            .set(eb => ({
              status: 'final',
              official_result: forfeiter == null ? 'doubleForfeit' : 'forfeit',
              forfeiting_team_id: forfeiter,
              official_home_score:
                forfeiter == null
                  ? 0
                  : forfeiter === game.home_team_id
                    ? loser
                    : winner,
              official_away_score:
                forfeiter == null
                  ? 0
                  : forfeiter === game.away_team_id
                    ? loser
                    : winner,
              updated_at: eb.fn('now')
            }))
            .where('id', '=', gameId)
            .execute()
        })
      )
    })
  )

  router.delete(
    '/games/:gameId/forfeit',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const gameId = pathParam(req.params.gameId)
      await requireVisibleGame(db, actor.userId, actor.isAdmin, gameId)
      res.json(
        await forfeitWrite(db, actor, gameId, async (trx, user, game) => {
          const rights = await mayForfeit(
            trx,
            user,
            game,
            heldResult(game),
            true
          )
          if (!rights.may) throw forbidden(rights.reason)
          if (game.official_result == null)
            throw conflict('This game has no forfeit')
          const status = await statusWithoutForfeit(trx, gameId, game)
          await trx
            .updateTable('games')
            .set(eb => ({
              ...OFFICIAL_CLEARED,
              status,
              updated_at: eb.fn('now')
            }))
            .where('id', '=', gameId)
            .execute()
          const plays = await trx
            .selectFrom('events')
            .select('id')
            .where('gameId', '=', gameId)
            .limit(1)
            .execute()
          if (!storesScoring(plays, game.currentPlay))
            await releaseGameRules(trx, gameId)
        })
      )
    })
  )

  return router
}
