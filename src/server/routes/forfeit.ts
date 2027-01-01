import { Router } from 'express'
import type { Kysely, Transaction } from 'kysely'

import {
  badRequest,
  conflict,
  forbidden,
  notFound,
  unauthorized
} from '../../common/errors'
import { forfeitScoreOf } from '../../common/gameRules/play'
import {
  allowsForfeit,
  checkForfeitBody,
  type ForfeitAnswer,
  type ForfeitBody,
  type GameForfeit
} from '../../common/officialResult'
import {
  type AdminScopes,
  adminScopes,
  canSeeGame,
  GAME_SCOPE_COLUMNS,
  gameScope,
  visibleScopes
} from '../access'
import type { Actor } from '../auth/sessions'
import { lockKeys } from '../db/advisoryLocks'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import { loadGameRules } from '../gameRules/loadGameRules'
import { releaseUnscored } from '../gameRules/lock'
import {
  OFFICIAL_CLEARED,
  OFFICIAL_COLUMNS,
  officialResultOf
} from '../games/officialResult'
import { requireActor } from '../middleware/withAuth'
import { withAsync } from '../middleware/withErrors'
import { mayScheduleIn, scheduleRights } from '../schedule/scheduleGames'
import { crossFor } from '../seasons/crossDivision'
import { knownTeamDivisions } from '../seasons/teamDivision'
import { notifyGameChange } from '../socket/gameChanges'
import { noteGameFigures } from '../socket/syncRevision'

/**
 * A game's official result: `POST /games/:gameId/forfeit` makes a game final
 * as a forfeit by one team (`{forfeitingTeamId}`) or both (`{both: true}`),
 * and `DELETE` takes it back. A single forfeit scores 9–0, or 7–0 in
 * softball, and a double forfeit 0–0; the plays and played scores stay as
 * they were. The score is stored with the result, so a forfeit locks no
 * rules. The undo clears the result and gives the game back the status it
 * held under it (`status_before_forfeit`: its status when the forfeit was
 * entered, as every post made to it since moved it).
 *
 * Who may: a site admin, or an admin of either team's division for this
 * game, or of that division's league, either side or both. That is the
 * division the game is filed in and the one each team plays it in
 * (`forfeitDivisions`); where a team's can't be told, the filed one's admins
 * alone. In a game with no division, a
 * team's schedule admin forfeits only their own team, and nobody but a site
 * admin enters a double forfeit there. A forfeit replaces one the game
 * already holds only when its caller may also undo that one; otherwise it is
 * a 409, so neither team can overwrite the other's forfeit.
 *
 * `GET` on the same path says what the caller may do now and what a forfeit
 * would record. Games and their results are public, so it answers anybody
 * signed in, and it never holds the game's notes or arrival time.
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
  cross_division_id: string | null
  counts_in_both: boolean
  start_at: Date
  status: string
  official_result: 'forfeit' | 'doubleForfeit' | null
  forfeiting_team_id: string | null
  status_before_forfeit: 'scheduled' | 'inProgress' | 'final' | null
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

/** The game columns the right to forfeit it is read from. */
type RightsGame = Pick<
  LockedGame,
  | 'home_team_id'
  | 'away_team_id'
  | 'division_id'
  | 'cross_division_id'
  | 'counts_in_both'
  | 'start_at'
>

type Verdict = { may: true } | { may: false; reason: string }

/**
 * The divisions, beyond the one it is filed in, that a team of this game
 * plays it in, and never another one the team is in. A crossover's own row
 * says (`crossFor`), so a team that moves later changes nothing; any other
 * game asks its teams' divisions, and a team that may have moved since the
 * game gives none (`knownTeamDivisions`).
 */
async function forfeitDivisions(
  trx: Kysely<Database>,
  game: RightsGame
): Promise<string[]> {
  if (game.division_id == null) return []
  const teams = [game.home_team_id, game.away_team_id]
  const played =
    game.cross_division_id != null
      ? teams.map(teamId => crossFor(game, teamId))
      : await knownTeamDivisions(trx, game.division_id, teams, game.start_at)
  return [...new Set(played)].filter(
    (id): id is string => id != null && id !== game.division_id
  )
}

/** Whether these scopes administer any of these divisions, or its league. */
async function administersAny(
  trx: Kysely<Database>,
  scopes: AdminScopes,
  divisionIds: readonly string[]
): Promise<boolean> {
  if (divisionIds.some(id => scopes.divisionIds.has(id))) return true
  if (divisionIds.length === 0 || scopes.leagueIds.size === 0) return false
  const divisions = await trx
    .selectFrom('divisions')
    .select('league_id')
    .where('id', 'in', divisionIds)
    .execute()
  return divisions.some(
    ({ league_id: id }) => id != null && scopes.leagueIds.has(id)
  )
}

/**
 * What this caller may forfeit in this game, or undo (`undo: true`, which
 * only changes the refusal's words): see the module comment. Their rights
 * are read here once, for every answer asked of what it returns. A game with
 * no division that holds no result may be undone by either team's schedule
 * admin, who then meets its 409.
 */
async function forfeitRights(
  trx: Kysely<Database>,
  user: { userId: string; isAdmin: boolean },
  game: RightsGame,
  held?: AdminScopes
): Promise<(which: Which, undo?: boolean) => Verdict> {
  const scopes = held ?? (await adminScopes(trx, user.userId, user.isAdmin))
  if (scopes.isAdmin) return () => ({ may: true })
  if (game.division_id != null) {
    if (await administersAny(trx, scopes, [game.division_id]))
      return () => ({ may: true })
    const others = await forfeitDivisions(trx, game)
    if (await administersAny(trx, scopes, others)) return () => ({ may: true })
    const who =
      others.length > 0
        ? "Only an admin of either team's division, or of its league,"
        : 'Only an admin of its division or league'
    return (_, undo = false) => ({
      may: false,
      reason: `${who} may ${undo ? 'undo this forfeit' : 'forfeit this game'}`
    })
  }
  const rights = await scheduleRights(trx, user.userId, user.isAdmin)
  return (which, undo = false) => {
    if ('both' in which)
      return {
        may: false,
        reason: undo
          ? 'Only a site admin may undo a double forfeit of a game with no division'
          : 'Only a site admin may enter a double forfeit of a game with no division'
      }
    if ('teamId' in which)
      return mayScheduleIn(rights, which.teamId, null)
        ? { may: true }
        : {
            may: false,
            reason: `Only an admin of the forfeiting team may ${undo ? 'undo this forfeit' : 'forfeit this game'}`
          }
    return mayScheduleIn(rights, game.home_team_id, null) ||
      mayScheduleIn(rights, game.away_team_id, null)
      ? { may: true }
      : {
          may: false,
          reason: 'Only an admin of either team may undo a forfeit of this game'
        }
  }
}

/** `forfeitRights`, for a caller with one thing to ask. */
export async function mayForfeit(
  trx: Kysely<Database>,
  user: { userId: string; isAdmin: boolean },
  game: RightsGame,
  which: Which,
  undo = false
): Promise<Verdict> {
  return (await forfeitRights(trx, user, game))(which, undo)
}

/**
 * Throws 404 unless the game exists and this person can see it or may
 * forfeit it: the admin of the other team's division may, of a game they are
 * not otherwise shown.
 */
async function requireReachableGame(
  db: Kysely<Database>,
  actor: Actor,
  gameId: string
): Promise<void> {
  const game = await db
    .selectFrom('games')
    .select([...GAME_SCOPE_COLUMNS, 'start_at'])
    .where('id', '=', gameId)
    .executeTakeFirst()
  if (game == null) throw notFound()
  const scopes = await visibleScopes(db, actor.userId, actor.isAdmin)
  if (canSeeGame(scopes, gameScope(game))) return
  const may = await forfeitRights(db, actor, game)
  if (
    ![game.home_team_id, game.away_team_id].some(id => may({ teamId: id }).may)
  )
    throw notFound()
}

type ForfeitAllowed = Pick<GameForfeit, 'teamIds' | 'both' | 'undo'>

/**
 * What `POST` and `DELETE` would let this caller do now, their refusals of
 * the game's state included. `held` is the caller's scopes, where they are
 * already read: somebody who administers nothing then costs no read.
 */
export async function forfeitAllowed(
  db: Kysely<Database>,
  user: { userId: string; isAdmin: boolean },
  game: RightsGame &
    Pick<LockedGame, 'status' | 'official_result' | 'forfeiting_team_id'>,
  held?: AdminScopes
): Promise<ForfeitAllowed> {
  if (
    held != null &&
    !held.isAdmin &&
    held.leagueIds.size + held.divisionIds.size + held.teamIds.size === 0
  )
    return { teamIds: [], both: false, undo: false }
  const may = await forfeitRights(db, user, game, held)
  const result = heldResult(game)
  const undo = !('none' in result) && may(result, true).may
  const open = game.status !== 'cancelled' && ('none' in result || undo)
  return {
    teamIds: open
      ? [game.home_team_id, game.away_team_id].filter(
          teamId => may({ teamId }).may
        )
      : [],
    both: open && may({ both: true }).may,
    undo
  }
}

/**
 * What this caller may do about the game's forfeit, and what one would
 * record. The rules are read only for somebody who may do something.
 */
async function gameForfeit(
  db: Kysely<Database>,
  actor: Actor,
  gameId: string
): Promise<GameForfeit> {
  const game = await db
    .selectFrom('games')
    .select([...GAME_SCOPE_COLUMNS, 'start_at', ...OFFICIAL_COLUMNS])
    .where('id', '=', gameId)
    .executeTakeFirst()
  if (game == null) throw notFound()
  const allowed = await forfeitAllowed(db, actor, game)
  return {
    ...allowed,
    result: officialResultOf(game),
    score: allowsForfeit(allowed)
      ? forfeitScoreOf((await loadGameRules(db, gameId)).rules)
      : null
  }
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
        ...GAME_SCOPE_COLUMNS,
        'start_at',
        'status',
        'official_result',
        'forfeiting_team_id',
        'status_before_forfeit'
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

  router.get(
    '/games/:gameId/forfeit',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      res.json(await gameForfeit(db, actor, pathParam(req.params.gameId)))
    })
  )

  router.post(
    '/games/:gameId/forfeit',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const gameId = pathParam(req.params.gameId)
      await requireReachableGame(db, actor, gameId)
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
          const may = await forfeitRights(trx, user, game)
          const rights = may(which)
          if (!rights.may) throw forbidden(rights.reason)
          if (game.status === 'cancelled')
            throw conflict('This game is cancelled')
          // Replacing a result undoes it: only someone who may undo it may.
          const held = heldResult(game)
          if (!('none' in held) && !may(held, true).may)
            throw conflict('This game already has a forfeit you may not undo')
          const { rules } = await loadGameRules(trx, gameId)
          const { winner, loser } = forfeitScoreOf(rules)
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
              // The status the undo restores: a replaced result keeps the
              // one its game held before the first.
              status_before_forfeit:
                game.official_result == null
                  ? (game.status as 'scheduled' | 'inProgress' | 'final')
                  : game.status_before_forfeit,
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
      await requireReachableGame(db, actor, gameId)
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
          // A result written by no forfeit (none kept the status before
          // it) was held by a game that was final.
          const status = game.status_before_forfeit ?? 'final'
          await trx
            .updateTable('games')
            .set(eb => ({
              ...OFFICIAL_CLEARED,
              status,
              updated_at: eb.fn('now')
            }))
            .where('id', '=', gameId)
            .execute()
          // The first pitch taken back under the forfeit left the rules
          // locked with nothing scored: they are free again without it.
          await releaseUnscored(trx, gameId)
        })
      )
    })
  )

  return router
}
