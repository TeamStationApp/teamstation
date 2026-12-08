import { type Request, Router } from 'express'
import type { Kysely } from 'kysely'

import {
  asScheduleSettings,
  asScheduleSetupChoice
} from '../../common/divisionScheduling'
import { badRequest, notFound, unauthorized } from '../../common/errors'
import { isRecord } from '../../common/groupCreation'
import type { Actor } from '../auth/sessions'
import type { Database } from '../db/database'
import { type Clock, realClock } from '../groups/requests'
import { requireGroupAdmin } from '../groups/rights'
import { requireActor } from '../middleware/withAuth'
import { withAsync } from '../middleware/withErrors'
import {
  divisionLeagueId,
  divisionScheduleSettings,
  saveDivisionScheduleSettings,
  saveScheduleSetup,
  scheduleSetup,
  setExhibition
} from '../scheduler/setup'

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
 * What the Auto-Scheduler is set up with: a division's exhibition teams and
 * scheduling settings, and the divisions and fields of a league's next run.
 * A division's settings are its league admins' to read and change; the
 * exhibition flag is its division admins'.
 */
export function schedulingSetupRoutes(
  db: Kysely<Database>,
  options: { clock?: Clock } = {}
): Router {
  const router = Router()
  const clock = options.clock ?? realClock
  const requireLeagueAdminOf = async (
    req: Request,
    divisionId: string
  ): Promise<void> => {
    const leagueId = await divisionLeagueId(db, divisionId)
    await requireGroupAdmin(db, actor(req), { kind: 'league', id: leagueId })
  }
  router.put(
    '/divisions/:divisionId/memberships/:teamId',
    requireActor,
    withAsync(async (req, res) => {
      const divisionId = param(req.params.divisionId)
      const teamId = param(req.params.teamId)
      await requireGroupAdmin(db, actor(req), {
        kind: 'division',
        id: divisionId
      })
      const body: unknown = req.body
      if (!isRecord(body) || typeof body.exhibition !== 'boolean')
        throw badRequest('Choose whether the team is an exhibition team')
      await setExhibition(db, divisionId, teamId, body.exhibition)
      res.json({ divisionId, teamId, exhibition: body.exhibition })
    })
  )
  router.get(
    '/divisions/:divisionId/schedule-settings',
    requireActor,
    withAsync(async (req, res) => {
      const divisionId = param(req.params.divisionId)
      await requireLeagueAdminOf(req, divisionId)
      res.json(await divisionScheduleSettings(db, divisionId))
    })
  )
  router.put(
    '/divisions/:divisionId/schedule-settings',
    requireActor,
    withAsync(async (req, res) => {
      const divisionId = param(req.params.divisionId)
      await requireLeagueAdminOf(req, divisionId)
      const settings = clean(asScheduleSettings, req.body)
      for (const key of [
        'maxGamesOnWeekdays',
        'maxGamesOnWeekend',
        'preferGameOn'
      ] as const)
        if (req.body[key] === undefined) settings[key] = undefined
      res.json(
        await saveDivisionScheduleSettings(db, divisionId, settings, clock)
      )
    })
  )
  router.get(
    '/leagues/:leagueId/schedule-setup',
    requireActor,
    withAsync(async (req, res) => {
      const leagueId = param(req.params.leagueId)
      await requireGroupAdmin(db, actor(req), { kind: 'league', id: leagueId })
      res.json(await scheduleSetup(db, leagueId, clock))
    })
  )
  router.put(
    '/leagues/:leagueId/schedule-setup',
    requireActor,
    withAsync(async (req, res) => {
      const leagueId = param(req.params.leagueId)
      await requireGroupAdmin(db, actor(req), { kind: 'league', id: leagueId })
      const choice = clean(asScheduleSetupChoice, req.body)
      res.json(await saveScheduleSetup(db, leagueId, choice, clock))
    })
  )
  return router
}
