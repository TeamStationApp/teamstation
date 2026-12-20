import { type Request, Router } from 'express'
import type { Kysely } from 'kysely'

import { badRequest, unauthorized } from '../../common/errors'
import { asRetryKey } from '../../common/groupCreation'
import {
  asCreateSeason,
  asUpdateSeason,
  MOST_SEASONS
} from '../../common/seasons'
import type { Actor } from '../auth/sessions'
import { lockKeys } from '../db/advisoryLocks'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import { type Clock, realClock } from '../groups/requests'
import { requireGroupAdmin, requireSeasonAdmin } from '../groups/rights'
import type { MediaContext } from '../media/mediaContext'
import { requireActor } from '../middleware/withAuth'
import { withAsync } from '../middleware/withErrors'
import {
  copyDivisions,
  createSeason,
  creationLock,
  deleteSeason,
  leagueDivisionGroups,
  SEASON_PAGE,
  seasonDetail,
  seasonPage,
  sortDivisions,
  updateSeason
} from '../seasons/seasons'

function clean<T>(fn: (raw: unknown) => T, raw: unknown): T {
  try {
    return fn(raw)
  } catch (error) {
    if (error instanceof TypeError) throw badRequest(error.message)
    throw error
  }
}
function actorOf(req: Request): Actor {
  if (req.actor == null) throw unauthorized()
  return req.actor
}

/** A whole number from the query, `fallback` when absent, or a 400. */
function countAsked(
  raw: unknown,
  fallback: number,
  min: number,
  max: number,
  refusal: string
): number {
  if (raw == null) return fallback
  const count = typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : NaN
  if (!Number.isSafeInteger(count) || count < min || count > max)
    throw badRequest(refusal)
  return count
}

/**
 * A league's seasons (`szn_`), which group its divisions and hold the dates
 * they take. Anybody reads them, as anybody reads a league; its
 * administrators make, edit, sort, copy and delete them. A season's writes
 * hold the parent graph's lock, as every change to what a league holds does,
 * and those that write the league's division order hold its umpire lock too,
 * as the umpire priority save does.
 *
 * A 1.x app's `GET /seasons` and `POST /seasons` meant divisions; the 1.x
 * filter (`legacySeasons.ts`) answers those before they reach here, and lets
 * through a list that names its `league` and a create that names its
 * `leagueId`.
 */
export function seasonRoutes(
  db: Kysely<Database>,
  media: MediaContext,
  options: { clock?: Clock } = {}
): Router {
  const router = Router()
  const clock = options.clock ?? realClock

  router.get(
    '/seasons',
    withAsync(async (req, res) => {
      const league = req.query.league
      if (typeof league !== 'string' || league === '' || league.length > 100)
        throw badRequest('Choose a league')
      res.json(
        await seasonPage(db, media.space, league, {
          limit: countAsked(
            req.query.limit,
            SEASON_PAGE,
            1,
            MOST_SEASONS,
            `limit must be 1 to ${MOST_SEASONS}`
          ),
          offset: countAsked(
            req.query.offset,
            0,
            0,
            Number.MAX_SAFE_INTEGER,
            'offset must be 0 or more'
          )
        })
      )
    })
  )

  // Every division of a league, in a season or in none: Add existing
  // division's list of the league's divisions. Anybody reads it, as anybody
  // reads a league.
  router.get(
    '/league-divisions',
    withAsync(async (req, res) => {
      const league = req.query.league
      if (typeof league !== 'string' || league === '' || league.length > 100)
        throw badRequest('Choose a league')
      res.json(await leagueDivisionGroups(db, media.space, league))
    })
  )

  router.get(
    '/seasons/:seasonId',
    withAsync(async (req, res) => {
      res.json(
        await seasonDetail(
          db,
          media.space,
          String(req.params.seasonId),
          req.actor
        )
      )
    })
  )

  router.post(
    '/seasons',
    requireActor,
    withAsync(async (req, res) => {
      const actor = actorOf(req)
      const body = clean(asCreateSeason, req.body)
      const id = await atomic(db, async trx => {
        await lockKeys(trx, [
          'creation:parent-graph',
          creationLock(actor.userId, body.idempotencyKey)
        ])
        await requireGroupAdmin(trx, actor, {
          kind: 'league',
          id: body.leagueId
        })
        return await createSeason(trx, actor.userId, body, clock.now())
      })
      res.status(201).json(await seasonDetail(db, media.space, id, actor))
    })
  )

  router.put(
    '/seasons/:seasonId',
    requireActor,
    withAsync(async (req, res) => {
      const actor = actorOf(req)
      const seasonId = String(req.params.seasonId)
      await atomic(db, async trx => {
        await lockKeys(trx, ['creation:parent-graph'])
        await requireSeasonAdmin(trx, actor, seasonId)
        await updateSeason(
          trx,
          seasonId,
          clean(asUpdateSeason, req.body),
          clock.now()
        )
      })
      res.json(await seasonDetail(db, media.space, seasonId, actor))
    })
  )

  router.delete(
    '/seasons/:seasonId',
    requireActor,
    withAsync(async (req, res) => {
      const actor = actorOf(req)
      const seasonId = String(req.params.seasonId)
      await atomic(db, async trx => {
        await lockKeys(trx, ['creation:parent-graph'])
        await requireSeasonAdmin(trx, actor, seasonId)
        await deleteSeason(trx, seasonId)
      })
      res.status(204).end()
    })
  )

  router.post(
    '/seasons/:seasonId/copy-divisions',
    requireActor,
    withAsync(async (req, res) => {
      const actor = actorOf(req)
      const seasonId = String(req.params.seasonId)
      const fromSeasonId: unknown = req.body?.fromSeasonId
      if (
        typeof fromSeasonId !== 'string' ||
        fromSeasonId === '' ||
        fromSeasonId.length > 100
      )
        throw badRequest('Choose a season to copy from')
      // Optional, for callers from before it: sent, a retry copies nothing
      // twice.
      const raw: unknown = req.body?.idempotencyKey
      const idempotencyKey = raw == null ? undefined : clean(asRetryKey, raw)
      await atomic(db, async trx => {
        await lockKeys(trx, [
          'creation:parent-graph',
          ...(idempotencyKey == null
            ? []
            : [creationLock(actor.userId, idempotencyKey)])
        ])
        const leagueId = await requireSeasonAdmin(trx, actor, seasonId)
        await lockKeys(trx, [`umpires:${leagueId}`])
        await copyDivisions(
          trx,
          seasonId,
          fromSeasonId,
          idempotencyKey == null
            ? undefined
            : { userId: actor.userId, idempotencyKey }
        )
      })
      res.json(await seasonDetail(db, media.space, seasonId, actor))
    })
  )

  router.put(
    '/seasons/:seasonId/division-order',
    requireActor,
    withAsync(async (req, res) => {
      const actor = actorOf(req)
      const seasonId = String(req.params.seasonId)
      await atomic(db, async trx => {
        await lockKeys(trx, ['creation:parent-graph'])
        const leagueId = await requireSeasonAdmin(trx, actor, seasonId)
        await lockKeys(trx, [`umpires:${leagueId}`])
        await sortDivisions(trx, seasonId, leagueId, req.body?.divisionIds)
      })
      res.json(await seasonDetail(db, media.space, seasonId, actor))
    })
  )

  return router
}
