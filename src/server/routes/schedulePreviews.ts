import { type Request, Router } from 'express'
import type { Kysely } from 'kysely'

import { MAX_SETUP_DIVISIONS } from '../../common/divisionScheduling'
import { badRequest, gone, notFound, unauthorized } from '../../common/errors'
import { isRecord } from '../../common/groupCreation'
import { asClearSelection } from '../../common/scheduleClearing'
import {
  asPreviewEditsBody,
  asPreviewRequest,
  asPreviewResult
} from '../../common/schedulePreviews'
import type { Actor } from '../auth/sessions'
import { clearSchedule } from '../autoScheduler/clear'
import {
  completePreview,
  discardPreparation,
  editPreview,
  latestPreview,
  preparePreview,
  previewFor,
  previewView
} from '../autoScheduler/previews'
import { requireScheduleSendSupport } from '../autoScheduler/propose'
import { publishPreview } from '../autoScheduler/publish'
import { gamesToReschedule } from '../autoScheduler/reschedule'
import { sendSchedules } from '../autoScheduler/send'
import type { Database } from '../db/database'
import { type Clock, realClock } from '../groups/requests'
import { requireGroupAdmin } from '../groups/rights'
import { scheduleResultBody } from '../jsonBody'
import { requireActor } from '../middleware/withAuth'
import { withAsync } from '../middleware/withErrors'

function actor(req: Request): Actor {
  if (req.actor == null) throw unauthorized()
  return req.actor
}
function clean<T>(fn: (value: unknown) => T, value: unknown): T {
  try {
    return fn(value)
  } catch (error) {
    if (error instanceof TypeError) throw badRequest(error.message)
    throw error
  }
}
const param = (value: unknown): string => {
  if (typeof value !== 'string' || value === '') throw notFound()
  return value
}

/**
 * The Auto-Scheduler's previews of a league's schedule: building one,
 * reading and editing it, publishing one of its options, and the league's
 * published games that need rescheduling. Every route is for an admin of
 * the league.
 */
export function schedulePreviewRoutes(
  db: Kysely<Database>,
  options: {
    clock?: Clock
    /** A test server: a league's own solver limit is honoured. */
    testSettings?: boolean
  } = {}
): Router {
  const router = Router()
  router.post(
    '/leagues/:leagueId/schedule-clearings',
    requireActor,
    withAsync(async (req, res) => {
      if (req.query.dryRun !== undefined && req.query.dryRun !== '1')
        throw badRequest('Use dryRun=1 to count a clearing')
      const choice = clean(asClearSelection, req.body)
      const dryRun = req.query.dryRun === '1'
      const token =
        isRecord(req.body) && typeof req.body.reviewToken === 'string'
          ? req.body.reviewToken
          : undefined
      if (!dryRun && (token == null || token === ''))
        throw badRequest(
          'Review the clearing in the updated app or on the web before confirming.'
        )
      res.json(
        await clearSchedule(
          db,
          actor(req),
          param(req.params.leagueId),
          choice,
          dryRun ? undefined : token,
          clock
        )
      )
    })
  )
  const clock = options.clock ?? realClock
  const testSettings = options.testSettings === true
  router.post(
    '/leagues/:leagueId/schedule-sends',
    requireActor,
    withAsync(async (req, res) => {
      if (
        !isRecord(req.body) ||
        !Array.isArray(req.body.divisionIds) ||
        req.body.divisionIds.length === 0 ||
        req.body.divisionIds.length > MAX_SETUP_DIVISIONS ||
        !req.body.divisionIds.every(
          (id: unknown) => typeof id === 'string' && id.length > 0
        )
      )
        throw badRequest('Choose the divisions to send')
      res.json(
        await sendSchedules(
          db,
          actor(req),
          param(req.params.leagueId),
          req.body.divisionIds,
          clock
        )
      )
    })
  )
  // Builds were once made here, on the server; the device makes them now,
  // from a preparation. An app from before that is told to update instead
  // of being sent a reply it cannot read.
  router.post(
    '/leagues/:leagueId/schedule-previews',
    withAsync(async () => {
      throw gone('Update the app to build schedules.')
    })
  )
  router.post(
    '/leagues/:leagueId/schedule-previews/preparations',
    requireActor,
    withAsync(async (req, res) => {
      const leagueId = param(req.params.leagueId)
      const request = clean(asPreviewRequest, req.body)
      res.status(201).json(
        await preparePreview(db, actor(req), leagueId, request, clock, {
          testSettings
        })
      )
    })
  )
  router.delete(
    '/schedule-previews/:previewId/preparation',
    requireActor,
    withAsync(async (req, res) => {
      await discardPreparation(db, actor(req), param(req.params.previewId))
      res.json({ discarded: true })
    })
  )
  router.put(
    '/schedule-previews/:previewId/result',
    requireActor,
    // Only an admin of the preview's league gets the large body read.
    withAsync(async (req, _res, next) => {
      const preview = await db
        .selectFrom('schedule_previews')
        .select('league_id')
        .where('id', '=', param(req.params.previewId))
        .executeTakeFirst()
      if (preview == null) throw notFound()
      await requireGroupAdmin(db, actor(req), {
        kind: 'league',
        id: preview.league_id
      })
      next()
    }),
    scheduleResultBody,
    withAsync(async (req, res) => {
      const result = clean(asPreviewResult, req.body)
      res.json(
        await completePreview(
          db,
          actor(req),
          param(req.params.previewId),
          result,
          clock
        )
      )
    })
  )
  router.get(
    '/leagues/:leagueId/games-to-reschedule',
    requireActor,
    withAsync(async (req, res) => {
      const leagueId = param(req.params.leagueId)
      await requireGroupAdmin(db, actor(req), { kind: 'league', id: leagueId })
      res.json({ items: await gamesToReschedule(db, leagueId, clock) })
    })
  )
  router.get(
    '/leagues/:leagueId/schedule-previews/latest',
    requireActor,
    withAsync(async (req, res) => {
      res.json(await latestPreview(db, actor(req), param(req.params.leagueId)))
    })
  )
  router.get(
    '/schedule-previews/:previewId',
    requireActor,
    withAsync(async (req, res) => {
      const row = await previewFor(db, actor(req), param(req.params.previewId))
      res.json(await previewView(db, row, clock))
    })
  )
  router.put(
    '/schedule-previews/:previewId',
    requireActor,
    withAsync(async (req, res) => {
      const body = clean(asPreviewEditsBody, req.body)
      res.json(
        await editPreview(
          db,
          actor(req),
          param(req.params.previewId),
          body,
          clock,
          isRecord(req.body) && req.body.supportsScheduleSend === true
        )
      )
    })
  )
  router.post(
    '/schedule-previews/:previewId/publications',
    requireActor,
    withAsync(async (req, res) => {
      const body: unknown = req.body
      const option =
        isRecord(body) &&
        typeof body.option === 'number' &&
        Number.isInteger(body.option)
          ? body.option
          : undefined
      if (option == null) throw badRequest('Choose the option to publish')
      requireScheduleSendSupport(
        isRecord(body) && body.supportsScheduleSend === true
      )
      res.json(
        await publishPreview(
          db,
          actor(req),
          param(req.params.previewId),
          option,
          clock
        )
      )
    })
  )
  return router
}
