import { type RequestHandler, Router } from 'express'
import type { Kysely } from 'kysely'

import { membersOnly, notFound, unauthorized } from '../../common/errors'
import { canSeeGame, visibleScopes } from '../access'
import type { Database } from '../db/database'
import { presignGetUrl } from '../media/presign'
import type { SpaceSettings } from '../media/spacesHls'
import { requireActor } from '../middleware/withAuth'
import { withAsync } from '../middleware/withErrors'

/**
 * The auto-director's timeline for a game, for the rough preview on a
 * development seat.
 *
 * `GET /games/:gameId/director.jsonl` answers the JSON Lines file the
 * auto-director wrote to the seat's Space under
 * `autoDirector/timelines/<gameId>.jsonl`, to anybody who may see the game's
 * videos. A `Range` header passes through, so a reader that already holds the
 * start of the file is sent only the lines after it. The route answers only
 * where `autoDirectorPreview` is set in the server's configuration; on every
 * other server it is not mounted at all.
 */

export type GameAccess = (
  actor: { userId: string; isAdmin: boolean },
  gameId: string
) => Promise<'visible' | 'hidden' | 'missing'>

export interface AutoDirectorPreviewOptions {
  space: SpaceSettings
  access: GameAccess
  fetcher?: typeof fetch
  auth?: RequestHandler
}

export function timelineKey(gameId: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(gameId)) throw notFound()
  return `autoDirector/timelines/${gameId}.jsonl`
}

/** Whether a game's videos are visible to the actor, from the game's teams and season. */
export function gameAccess(db: Kysely<Database>): GameAccess {
  return async (actor, gameId) => {
    const game = await db
      .selectFrom('games')
      .select([
        'games.home_team_id as homeTeamId',
        'games.away_team_id as awayTeamId',
        'games.season_id as seasonId'
      ])
      .where('games.id', '=', gameId)
      .executeTakeFirst()
    if (game == null) return 'missing'
    const scopes = await visibleScopes(db, actor.userId, actor.isAdmin)
    return canSeeGame(scopes, game) ? 'visible' : 'hidden'
  }
}

export function autoDirectorPreviewRoutes(
  options: AutoDirectorPreviewOptions
): Router {
  const router = Router()
  const fetcher = options.fetcher ?? fetch
  router.get(
    '/games/:gameId/director.jsonl',
    options.auth ?? requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const gameId = String(req.params.gameId)
      const key = timelineKey(gameId)
      const seen = await options.access(actor, gameId)
      if (seen === 'missing') throw notFound()
      if (seen === 'hidden') throw membersOnly()
      const range = req.header('range')
      const answer = await fetcher(
        presignGetUrl({ ...options.space, key, expiresSec: 300 }),
        range == null ? {} : { headers: { range } }
      )
      if (answer.status === 404 || answer.status === 403) throw notFound()
      if (!answer.ok && answer.status !== 416) {
        throw new Error(`the Space answered ${answer.status} for the timeline`)
      }
      res.status(answer.status)
      res.set('content-type', 'application/x-ndjson; charset=utf-8')
      res.set('cache-control', 'no-store')
      const contentRange = answer.headers.get('content-range')
      if (contentRange != null) res.set('content-range', contentRange)
      res.send(await answer.text())
    })
  )
  return router
}
