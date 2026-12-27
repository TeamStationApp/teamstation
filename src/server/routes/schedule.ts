import { asObject, asString } from 'cleaners'
import { Router } from 'express'
import type { Kysely } from 'kysely'

import {
  badRequest,
  conflict,
  forbidden,
  HttpError,
  notFound,
  unauthorized
} from '../../common/errors'
import { asFenceDistanceBody } from '../../common/fenceDistance'
import { systemCancelled } from '../../common/gameApprovals'
import { namedTeamIds } from '../../common/openSides'
import { asScheduleGamesBody } from '../../common/scheduleGames'
import { WITHDRAWN_GAME } from '../../common/scoring/playsLost'
import {
  canSeeGame,
  canSeeTeam,
  GAME_SCOPE_COLUMNS,
  gameScope,
  visibleScopes
} from '../access'
import type { Actor } from '../auth/sessions'
import { lockKeys } from '../db/advisoryLocks'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import { gameHasPlays, resolvedFenceDistance } from '../games/fenceDistance'
import { settlePlaceholders } from '../games/openSides'
import { maySwapSides } from '../games/swapSides'
import { canAdminister, canScheduleFor, currentActor } from '../groups/rights'
import { cleanBody } from '../jsonBody'
import { auditInTransaction, setAudit } from '../middleware/withAudit'
import { requireActor } from '../middleware/withAuth'
import { withAsync } from '../middleware/withErrors'
import {
  mayScheduleIn,
  scheduleGames,
  type ScheduleRights,
  scheduleRights
} from '../schedule/scheduleGames'
import { requestedSides } from '../schedule/supersedeGameRequests'
import { teamDivisionForGame } from '../seasons/teamDivision'
import { notifyGameChange } from '../socket/gameChanges'
import { noteGameFigures, noteScopeChange } from '../socket/syncRevision'
import { requestGameStats } from '../statsBuilder/request'
import { dropUnheldUmpireSlots } from '../umpires/assignments'
import { tellGameWritten } from './gameWritten'

export const DIVISION_MOVE_REFUSED =
  'A game can move to another division only before the first pitch'

/**
 * A team's schedule, and a game's field, written through the API.
 *
 * Only an admin of the team, of a division it plays in, or of that division's
 * league — or a site admin — may write it. A team the caller can neither see
 * nor administer answers 404, so probing cannot reveal it exists. Admin
 * rights stand on their own: a division admin with no membership anywhere
 * still passes.
 */
export interface ScheduleRouteOptions {
  /**
   * Told each game an import row updated, as `lineupRoutes`' hook is, so its
   * scoreboard follows a moved time or a side flip. Fire and forget.
   */
  onGameWritten?: (gameId: string) => void
}

export function scheduleRoutes(
  db: Kysely<Database>,
  options: ScheduleRouteOptions = {}
): Router {
  const router = Router()

  router.post(
    '/teams/:teamId/games',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor == null ? null : await currentActor(db, req.actor)
      if (actor == null) throw unauthorized()
      const teamId = pathParam(req.params.teamId)

      const team = await db
        .selectFrom('teams')
        .select(['id', 'kind'])
        .where('id', '=', teamId)
        .executeTakeFirst()
      if (team == null) throw notFound()

      const administers = await canAdminister(db, actor, {
        kind: 'team',
        id: teamId
      })
      if (!administers) {
        const scopes = await visibleScopes(db, actor.userId, actor.isAdmin)
        if (!canSeeTeam(scopes, teamId)) throw notFound()
        throw forbidden(
          'Only an admin of this team, its division or its league may schedule its games'
        )
      }

      if (team.kind === 'external') {
        throw badRequest(
          'An opponent from outside a division has no schedule of its own'
        )
      }
      let body: { games: unknown[] }
      try {
        body = asScheduleGamesBody(req.body)
      } catch (error) {
        throw badRequest(
          error instanceof Error ? error.message : 'Malformed request body'
        )
      }

      const scheduled = await scheduleGames(db, {
        teamId,
        rows: body.games,
        actor
      })
      res.json(scheduled)
      for (const row of scheduled.results)
        if (row.result === 'updated' && row.gameId != null)
          tellGameWritten(options.onGameWritten, row.gameId)
    })
  )

  /**
   * How far the fence stands for one game, or `null` to play it to its
   * division's or league's. A site admin, an admin of either team, or of the
   * game's division or league may set it; a game the caller cannot see answers
   * 404, and one they see but do not administer 403.
   */
  router.put(
    '/games/:gameId/field',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const gameId = pathParam(req.params.gameId)

      const game = await db
        .selectFrom('games')
        .select([...GAME_SCOPE_COLUMNS, 'fence_distance_ft'])
        .where('id', '=', gameId)
        .executeTakeFirst()
      if (game == null) throw notFound()

      const rights = await scheduleRights(db, actor.userId, actor.isAdmin)
      if (
        !mayScheduleIn(rights, game.home_team_id, game.division_id) &&
        !mayScheduleIn(rights, game.away_team_id, game.division_id)
      ) {
        const scopes = await visibleScopes(db, actor.userId, actor.isAdmin)
        const seen = canSeeGame(scopes, gameScope(game))
        if (!seen) throw notFound()
        throw forbidden(
          'Only an admin of its teams, its division or its league may set a game’s field'
        )
      }

      const body = cleanBody(asFenceDistanceBody, req.body)
      // Only a game without plays: posting its first fixes its fence, in the
      // same transaction that stores them. The game row is locked first, as
      // a post locks it, and its plays read after, so a post that stored
      // some while this waited is seen.
      // `atomic`: its last statements tell the game's screens.
      const updated = await atomic(db, async trx => {
        await lockKeys(trx, ['creation:parent-graph'])
        const current = await trx
          .selectFrom('users')
          .select(['is_admin', 'disabled_at', 'merged_into'])
          .where('id', '=', actor.userId)
          .executeTakeFirst()
        if (
          current == null ||
          current.disabled_at != null ||
          current.merged_into != null
        )
          throw unauthorized()
        const liveRights = await scheduleRights(
          trx,
          actor.userId,
          current.is_admin
        )
        const locked = await trx
          .selectFrom('games')
          .select(['id', 'home_team_id', 'away_team_id', 'division_id'])
          .where('id', '=', gameId)
          .forUpdate()
          .executeTakeFirst()
        if (locked == null) throw notFound()
        if (
          !mayScheduleIn(liveRights, locked.home_team_id, locked.division_id) &&
          !mayScheduleIn(liveRights, locked.away_team_id, locked.division_id)
        )
          throw forbidden(
            'Administrator authority changed. Reload before changing the field.'
          )
        if (await gameHasPlays(trx, gameId))
          throw conflict('The fence is fixed once a game has plays')
        const set = await trx
          .updateTable('games')
          .set({
            fence_distance_ft: body.fenceDistanceFt,
            updated_at: new Date()
          })
          .where('id', '=', gameId)
          .returning(resolvedFenceDistance.as('resolved'))
          .executeTakeFirstOrThrow()
        noteScopeChange(trx, { gameId })
        return set
      })

      setAudit(res.locals, {
        entityType: 'game',
        entityId: gameId,
        before: { fenceDistanceFt: game.fence_distance_ft },
        after: { fenceDistanceFt: body.fenceDistanceFt }
      })
      res.json({
        gameId,
        fenceDistanceFt: body.fenceDistanceFt,
        resolvedFenceDistanceFt: Number(updated.resolved)
      })
    })
  )

  /**
   * Where a game counts: its division, the home and the away team's division
   * for it, whether the caller may move it to the other one, and whether it is
   * still before the first pitch. A game the caller cannot see answers 404.
   */
  router.get(
    '/games/:gameId/division',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const game = await seenGame(db, actor, pathParam(req.params.gameId))
      res.json(await divisionAnswer(db, actor, game))
    })
  )

  /**
   * Moves a game that has not started to its home or its away team's
   * division, for a caller who may schedule one of its teams and may
   * schedule for that division. Both divisions' screens and lists hear of
   * it, the game's screens read it again, and its stats are rebuilt.
   */
  router.put(
    '/games/:gameId/division',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const gameId = pathParam(req.params.gameId)
      const game = await seenGame(db, actor, gameId)
      const rights = await scheduleRights(db, actor.userId, actor.isAdmin)
      if (!schedulesTeamOf(rights, game)) throw forbidden(MOVE_FORBIDDEN)
      const { divisionId } = cleanBody(asMoveDivisionBody, req.body)
      mustNotBeCrossover(game, divisionId)
      const target = await targetDivision(db, actor, game, divisionId)
      if (
        !(await canScheduleFor(db, actor, { kind: 'division', id: divisionId }))
      )
        throw forbidden(
          `Only an administrator of ${target.name} may move a game into it`
        )
      await mustMayLeaveHost(db, actor, game)
      if (divisionId === game.division_id) {
        res.json(await divisionAnswer(db, actor, game))
        return
      }

      // Under the keys a swap and a withdrawal of this game take, so each
      // waits for the others; the first-pitch guard is read after the row
      // lock, as a post of the game's first play takes it.
      // `atomic`: its last statements tell both divisions' screens. The audit
      // row and the answer are made in it too, so a move is never committed
      // unrecorded or answered as a failure.
      const answer = await atomic(db, async trx => {
        await lockKeys(trx, ['creation:parent-graph', `game:${gameId}`])
        const current = await trx
          .selectFrom('users')
          .select(['is_admin', 'disabled_at', 'merged_into'])
          .where('id', '=', actor.userId)
          .executeTakeFirst()
        if (
          current == null ||
          current.disabled_at != null ||
          current.merged_into != null
        )
          throw unauthorized()
        const live = { ...actor, isAdmin: current.is_admin }
        const locked = await trx
          .selectFrom('games')
          .select(DIVISION_GAME_COLUMNS)
          .where('id', '=', gameId)
          .forUpdate()
          .executeTakeFirst()
        if (locked == null) throw notFound()
        if (
          !schedulesTeamOf(
            await scheduleRights(trx, actor.userId, current.is_admin),
            locked
          ) ||
          !(await canScheduleFor(trx, live, {
            kind: 'division',
            id: divisionId
          }))
        )
          throw forbidden(
            'Administrator authority changed. Reload before moving this game.'
          )
        mustNotBeCrossover(locked, divisionId)
        await mustMayLeaveHost(trx, live, locked)
        if (systemCancelled(locked.cancellation_reason))
          throw conflict(WITHDRAWN_GAME)
        if (!(await maySwapSides(trx, locked)))
          throw conflict(DIVISION_MOVE_REFUSED)
        await targetDivision(trx, live, locked, divisionId)
        // A concurrent move got there first: nothing to write or audit.
        if (locked.division_id === divisionId)
          return await divisionAnswer(trx, live, locked)
        const movedAt = new Date()
        await trx
          .updateTable('games')
          .set({ division_id: divisionId, updated_at: movedAt })
          .where('id', '=', gameId)
          .execute()
        // A game the Auto-Scheduler published counts in its new division on
        // the rescheduling list too, and is placed again there.
        await trx
          .updateTable('schedule_preview_games')
          .set({ division_id: divisionId })
          .where('game_id', '=', gameId)
          .execute()
        // A pending proposal for the game kept it in the division it left:
        // its terms no longer say what accepting would agree to, so it
        // closes, as a withdrawal's or a replacement's do.
        const closed = await trx
          .updateTable('group_requests')
          .set({
            status: 'superseded',
            resolved_at: movedAt,
            resolved_by: actor.userId
          })
          .where('kind', '=', 'game')
          .where('game_id', '=', gameId)
          .where('status', '=', 'pending')
          .returning(['kind', 'terms'])
          .execute()
        await settlePlaceholders(
          trx,
          [locked.home_team_id, locked.away_team_id, ...requestedSides(closed)],
          undefined,
          gameId
        )
        await dropUnheldUmpireSlots(trx, gameId)
        await noteGameFigures(trx, gameId, locked)
        await notifyGameChange(trx, { game: gameId, kind: 'game' })
        await requestGameStats(trx, gameId)
        await auditInTransaction(trx, req, res.locals, {
          entityType: 'game',
          entityId: gameId,
          before: { divisionId: locked.division_id },
          after: { divisionId }
        })
        return await divisionAnswer(trx, live, {
          ...locked,
          division_id: divisionId
        })
      })
      res.json(answer)
    })
  )

  return router
}

const MOVE_FORBIDDEN =
  'Only an admin of its teams, its division or its league may move a game to another division'

const CROSSOVER_MOVE_REFUSED =
  'This game was scheduled across divisions by the Auto-Scheduler. Clear it there to change where it counts.'

/** 409 for a crossover, which counts where its schedule's switch says. */
function mustNotBeCrossover(game: DivisionGame, divisionId: string): void {
  if (game.cross_division_id != null && divisionId !== game.division_id)
    throw conflict(CROSSOVER_MOVE_REFUSED)
}

/** What a game's division answer and its move read of it. */
const DIVISION_GAME_COLUMNS = [
  'id',
  'home_team_id',
  'away_team_id',
  'division_id',
  'status',
  'currentPlay',
  'cancellation_reason',
  'cross_division_id',
  'counts_in_both'
] as const

interface DivisionGame {
  id: string
  /** Null for an open side: it has no team, so no division of its own. */
  home_team_id: string | null
  away_team_id: string | null
  division_id: string | null
  status: string
  currentPlay: unknown
  cancellation_reason: string | null
  cross_division_id: string | null
  counts_in_both: boolean
}

/** A division a game may count in: its home or its away team's for it. */
interface DivisionOption {
  divisionId: string
  name: string
  teamId: string
}

/** An option as the caller reads it: whether they may move the game there. */
interface AnsweredOption extends DivisionOption {
  canMove: boolean
}

const asMoveDivisionBody = asObject({
  divisionId: (raw: unknown): string => {
    const id = asString(raw)
    if (id === '') throw new TypeError('divisionId names no division')
    return id
  }
})

/** The game, or 404 when there is none or the caller cannot see it. */
async function seenGame(
  db: Kysely<Database>,
  actor: Actor,
  gameId: string
): Promise<DivisionGame> {
  const game = await db
    .selectFrom('games')
    .select(DIVISION_GAME_COLUMNS)
    .where('id', '=', gameId)
    .executeTakeFirst()
  if (game == null) throw notFound()
  const scopes = await visibleScopes(db, actor.userId, actor.isAdmin)
  const seen = canSeeGame(scopes, gameScope(game))
  if (!seen) throw notFound()
  return game
}

/** Whether the caller schedules one of the game's teams in its division. */
function schedulesTeamOf(rights: ScheduleRights, game: DivisionGame): boolean {
  return (
    mayScheduleIn(rights, game.home_team_id, game.division_id) ||
    mayScheduleIn(rights, game.away_team_id, game.division_id)
  )
}

/** The home and then the away team's division for the game, those it has. */
async function divisionOptions(
  db: Kysely<Database>,
  game: DivisionGame
): Promise<DivisionOption[]> {
  const options: DivisionOption[] = []
  for (const teamId of namedTeamIds(game.home_team_id, game.away_team_id)) {
    const divisionId = await teamDivisionForGame(
      db,
      game.division_id,
      teamId,
      game
    )
    if (divisionId == null) continue
    const { name } = await db
      .selectFrom('divisions')
      .select('name')
      .where('id', '=', divisionId)
      .executeTakeFirstOrThrow()
    options.push({ divisionId, name, teamId })
  }
  return options
}

/**
 * The option `divisionId` names, or 400. The refusal names the division only
 * to a caller who can see it or administers it.
 */
async function targetDivision(
  db: Kysely<Database>,
  actor: Actor,
  game: DivisionGame,
  divisionId: string
): Promise<DivisionOption> {
  const option = (await divisionOptions(db, game)).find(
    candidate => candidate.divisionId === divisionId
  )
  if (option != null) return option
  const named = await db
    .selectFrom('divisions')
    .select('name')
    .where('id', '=', divisionId)
    .executeTakeFirst()
  const scopes = await visibleScopes(db, actor.userId, actor.isAdmin)
  const seen =
    named != null &&
    (scopes.isAdmin ||
      scopes.divisionIds.has(divisionId) ||
      (await schedulesFor(db, actor, divisionId)))
  throw badRequest(
    seen
      ? `${named.name} is neither team’s division for this game`
      : 'Choose the home or the away team’s division'
  )
}

/**
 * Whether the caller may take the game out of the division it counts in: a
 * division that is neither team's for it (a host division) asks for its own
 * administrator, as an immediate change to a game's placement does; a team's
 * own division asks for nothing more, since either side may move it back.
 */
async function mayLeaveHost(
  db: Kysely<Database>,
  actor: Actor,
  game: DivisionGame,
  options: DivisionOption[]
): Promise<boolean> {
  const current = game.division_id
  if (current == null) return true
  if (options.some(option => option.divisionId === current)) return true
  return await schedulesFor(db, actor, current)
}

/** 403 unless the caller may take the game out of its host division. */
async function mustMayLeaveHost(
  db: Kysely<Database>,
  actor: Actor,
  game: DivisionGame
): Promise<void> {
  if (await mayLeaveHost(db, actor, game, await divisionOptions(db, game)))
    return
  const host = await db
    .selectFrom('divisions')
    .select('name')
    .where('id', '=', game.division_id!)
    .executeTakeFirst()
  throw forbidden(
    `Only an administrator of ${host?.name ?? 'its division'} may move a game out of it`
  )
}

/**
 * Whether the caller may schedule for the division, as a move into it asks.
 * A machine token manages no organization, so it may not.
 */
async function schedulesFor(
  db: Kysely<Database>,
  actor: Actor,
  divisionId: string
): Promise<boolean> {
  try {
    return await canScheduleFor(db, actor, { kind: 'division', id: divisionId })
  } catch (error) {
    if (error instanceof HttpError && error.code === 'forbidden') return false
    throw error
  }
}

/**
 * Where the game counts, where it could, whether this caller may move it to
 * each of those divisions and to any, and whether it is still before the
 * first pitch.
 */
async function divisionAnswer(
  db: Kysely<Database>,
  actor: Actor,
  game: DivisionGame
): Promise<{
  divisionId: string | null
  options: AnsweredOption[]
  canMove: boolean
  movable: boolean
}> {
  const options = await divisionOptions(db, game)
  const mayMove =
    game.cross_division_id == null &&
    options.some(option => option.divisionId !== game.division_id) &&
    schedulesTeamOf(
      await scheduleRights(db, actor.userId, actor.isAdmin),
      game
    ) &&
    (await mayLeaveHost(db, actor, game, options))
  const answered: AnsweredOption[] = []
  for (const option of options)
    answered.push({
      ...option,
      canMove:
        mayMove &&
        option.divisionId !== game.division_id &&
        (await schedulesFor(db, actor, option.divisionId))
    })
  return {
    divisionId: game.division_id,
    options: answered,
    canMove: answered.some(option => option.canMove),
    movable:
      !systemCancelled(game.cancellation_reason) &&
      (await maySwapSides(db, game))
  }
}

/** A path segment, or 404 for one Express could not give as one string. */
function pathParam(value: string | string[] | undefined): string {
  if (typeof value !== 'string' || value === '') throw notFound()
  return value
}
