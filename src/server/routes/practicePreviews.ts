import { Router } from 'express'
import type { Kysely } from 'kysely'

import { MAX_SETUP_DIVISIONS } from '../../common/divisionScheduling'
import { badRequest, notFound } from '../../common/errors'
import { isRecord } from '../../common/groupCreation'
import {
  completePracticePreview,
  discardPracticePreparation,
  discardPracticePreview,
  practicePreviewFor,
  preparePracticePreview,
  publishPracticePreview
} from '../autoScheduler/practices'
import { requireRunInputSupport } from '../autoScheduler/propose'
import type { Database } from '../db/database'
import { type Clock, realClock } from '../groups/requests'
import { requireGroupAdmin } from '../groups/rights'
import { scheduleResultBody } from '../jsonBody'
import { requireActor } from '../middleware/withAuth'
import { withAsync } from '../middleware/withErrors'

function divisionSelection(raw: unknown): string[] {
  if (
    !isRecord(raw) ||
    !Array.isArray(raw.divisionIds) ||
    raw.divisionIds.length === 0 ||
    raw.divisionIds.length > MAX_SETUP_DIVISIONS ||
    !raw.divisionIds.every(
      (id: unknown): id is string => typeof id === 'string' && id.length > 0
    )
  )
    throw badRequest('Choose the divisions whose practices you want to build')
  return [...new Set(raw.divisionIds)]
}

export function practicePreviewRoutes(
  db: Kysely<Database>,
  options: {
    clock?: Clock
    /** A test server: a league's own solver limit is honoured. */
    testSettings?: boolean
  } = {}
): Router {
  const { clock = realClock, testSettings } = options
  const router = Router()
  router.post(
    '/leagues/:leagueId/practice-previews/preparations',
    requireActor,
    withAsync(async (req, res) => {
      // An installed app builds with one practice length, same day and sharing
      // for the division, which each date window has now: it updates first.
      requireRunInputSupport(
        isRecord(req.body) && req.body.supportsRunInput === true
      )
      res
        .status(201)
        .json(
          await preparePracticePreview(
            db,
            req.actor!,
            String(req.params.leagueId),
            divisionSelection(req.body),
            clock,
            { testSettings }
          )
        )
    })
  )
  router.put(
    '/practice-previews/:id/result',
    requireActor,
    withAsync(async (req, _res, next) => {
      const row = await db
        .selectFrom('practice_previews')
        .select('league_id')
        .where('id', '=', String(req.params.id))
        .executeTakeFirst()
      if (row == null) throw notFound()
      await requireGroupAdmin(db, req.actor!, {
        kind: 'league',
        id: row.league_id
      })
      next()
    }),
    scheduleResultBody,
    withAsync(async (req, res) => {
      res.json(
        await completePracticePreview(
          db,
          req.actor!,
          String(req.params.id),
          req.body,
          clock
        )
      )
    })
  )
  router.get(
    '/practice-previews/:id',
    requireActor,
    withAsync(async (req, res) => {
      res
        .set('Cache-Control', 'no-store')
        .json(await practicePreviewFor(db, req.actor!, String(req.params.id)))
    })
  )
  router.post(
    '/practice-previews/:id/publications',
    requireActor,
    withAsync(async (req, res) => {
      res.json(
        await publishPracticePreview(
          db,
          req.actor!,
          String(req.params.id),
          clock
        )
      )
    })
  )
  router.delete(
    '/practice-previews/:id/preparation',
    requireActor,
    withAsync(async (req, res) => {
      await discardPracticePreparation(db, req.actor!, String(req.params.id))
      res.sendStatus(204)
    })
  )
  router.delete(
    '/practice-previews/:id',
    requireActor,
    withAsync(async (req, res) => {
      await discardPracticePreview(db, req.actor!, String(req.params.id))
      res.sendStatus(204)
    })
  )
  return router
}
