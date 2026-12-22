import { Router } from 'express'
import { type Kysely, sql } from 'kysely'

import { membersOnly, notFound, unauthorized } from '../../common/errors'
import { asRecapDocument, type GameRecap } from '../../common/gameRecap'
import { canSeeGame, crossDivisionScope, visibleScopes } from '../access'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import { readPlays } from '../events/postPlays'
import { hasRecapPlaysSql } from '../games/scoringActivity'
import { requireActor } from '../middleware/withAuth'
import { withAsync } from '../middleware/withErrors'
import { recapClips } from '../recap/clips'
import { askRecap, askRecapAgain, recapDigest } from '../recap/queue'
import { recapVersion, scopeOf } from '../recap/version'
import { highlightSettings } from '../settings'

/** A recap with nothing to show, and why. */
const without = (status: 'absent' | 'pending' | 'failed'): GameRecap => ({
  status,
  document: null,
  clips: {}
})

/**
 * GET /games/:gameId/recap: a finished game's written recap, for whoever may
 * see the game, and where each of its plays is on video.
 *
 * A visit is also what asks for a recap that is missing, no longer true to
 * the game's names, teams, venue or date, or that failed for a reason outside
 * the game some minutes ago. Each is answered `pending`. Nothing else about a
 * reader matters: everybody reads the one text.
 */
export function recapRoutes(db: Kysely<Database>): Router {
  const router = Router()
  router.get(
    '/games/:gameId/recap',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const { gameId } = req.params
      if (typeof gameId !== 'string') throw notFound()
      const row = await db
        .selectFrom('games')
        .leftJoin('game_recaps', 'game_recaps.game_id', 'games.id')
        .select([
          'games.home_team_id as homeTeamId',
          'games.away_team_id as awayTeamId',
          'games.division_id as divisionId',
          crossDivisionScope.as('crossDivisionId'),
          'games.status as gameStatus',
          'game_recaps.request_id as requestId',
          'game_recaps.status as status',
          'game_recaps.document as document',
          'game_recaps.context_version as version',
          'game_recaps.names_scope as scope',
          hasRecapPlaysSql.as('hasPlays'),
          sql<boolean>`coalesce(game_recaps.status = 'failed'
            and game_recaps.failure = 'outside'
            and game_recaps.available_at <= now(), false)`.as('mayRetry')
        ])
        .where('games.id', '=', gameId)
        .executeTakeFirst()
      if (row == null) throw notFound()
      const scopes = await visibleScopes(db, actor.userId, actor.isAdmin)
      if (!canSeeGame(scopes, row)) throw membersOnly()

      const { requestId, status } = row
      const answer = async (): Promise<GameRecap> => {
        if (row.gameStatus !== 'final' || !row.hasPlays)
          return without('absent')
        if (requestId == null) return await firstAsked(db, gameId)
        if (status === 'ready') {
          const scope = scopeOf(row.scope)
          if (row.version === (await recapVersion(db, gameId, scope)))
            return {
              status,
              document: asRecapDocument(row.document),
              clips: await gameClips(db, gameId)
            }
          await askRecapAgain(db, { gameId, requestId, status })
          return without('pending')
        }
        if (status === 'failed' && !row.mayRetry) return without('failed')
        if (status === 'failed')
          await askRecapAgain(db, { gameId, requestId, status })
        return without('pending')
      }
      res.json(await answer())
    })
  )
  return router
}

/**
 * Asks for the recap of a game that has none. The game is locked, as a post
 * locks it, so the digest kept is of the plays as they stand.
 */
async function firstAsked(
  db: Kysely<Database>,
  gameId: string
): Promise<GameRecap> {
  return await atomic(db, async trx => {
    const game = await trx
      .selectFrom('games')
      .select(['id', 'status'])
      .select(hasRecapPlaysSql.as('hasPlays'))
      .where('id', '=', gameId)
      .forUpdate()
      .executeTakeFirst()
    if (game?.status !== 'final' || !game.hasPlays) return without('absent')
    const asked = await trx
      .selectFrom('game_recaps')
      .select('game_id')
      .where('game_id', '=', gameId)
      .executeTakeFirst()
    // Visits at the same moment wait here, and find the first one's row.
    if (asked == null)
      await askRecap(trx, gameId, recapDigest(await readPlays(trx, gameId)))
    return without('pending')
  })
}

/** The plays' clips over the game's ready, visible recordings. */
async function gameClips(
  db: Kysely<Database>,
  gameId: string
): Promise<GameRecap['clips']> {
  const events = await db
    .selectFrom('events')
    .select([
      'atBatIndex',
      'startTime',
      'endTime',
      'eventType',
      'timeNudgeSec',
      'isScoringPlay',
      'hidden'
    ])
    .where('gameId', '=', gameId)
    .execute()
  const videos = await db
    .selectFrom('videos')
    .select(['id', 'kind', 'start_at', 'sync_offset_sec', 'duration_sec'])
    .where('game_id', '=', gameId)
    .where('status', '=', 'ready')
    .where('hidden', '=', false)
    .execute()
  return recapClips(events, videos, await highlightSettings(db))
}
