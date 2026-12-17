import { type Request, Router } from 'express'
import type { Kysely } from 'kysely'

import { badRequest, notFound, unauthorized } from '../../common/errors'
import { isRecord } from '../../common/groupCreation'
import {
  asScheduleSettings,
  asScheduleSetupChoice
} from '../../common/seasonScheduling'
import { asVenueUseChoice } from '../../common/venues'
import type { Actor } from '../auth/sessions'
import type { Database } from '../db/database'
import { type Clock, realClock } from '../groups/requests'
import { requireGroupAdmin } from '../groups/rights'
import { requireActor } from '../middleware/withAuth'
import { withAsync } from '../middleware/withErrors'
import {
  practiceSettingsOf,
  savePracticeSettings
} from '../scheduler/practiceSettings'
import {
  saveScheduleSetup,
  saveSeasonScheduleSettings,
  saveVenueUse,
  scheduleSetup,
  seasonLeagueId,
  seasonScheduleSettings,
  setExhibition,
  setupFields
} from '../scheduler/setup'
import { refreshFieldWarnings } from '../venues/fieldWarnings'
import {
  copyLeagueFieldWindows,
  leagueFieldWindowsOf,
  saveLeagueFieldWindows
} from '../venues/leagueFieldWindows'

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
 * What the Auto-Scheduler is set up with: a season's exhibition teams and
 * scheduling settings, and the seasons and fields of a league's next run.
 * A season's settings are its league admins' to read and change; the
 * exhibition flag is its season admins'.
 */
export function schedulingSetupRoutes(
  db: Kysely<Database>,
  options: { clock?: Clock } = {}
): Router {
  const router = Router()
  const clock = options.clock ?? realClock
  const requireLeagueAdminOf = async (
    req: Request,
    seasonId: string
  ): Promise<string> => {
    const leagueId = await seasonLeagueId(db, seasonId)
    await requireGroupAdmin(db, actor(req), { kind: 'league', id: leagueId })
    return leagueId
  }
  router.put(
    '/seasons/:seasonId/memberships/:teamId',
    requireActor,
    withAsync(async (req, res) => {
      const seasonId = param(req.params.seasonId)
      const teamId = param(req.params.teamId)
      await requireGroupAdmin(db, actor(req), { kind: 'season', id: seasonId })
      const body: unknown = req.body
      if (!isRecord(body) || typeof body.exhibition !== 'boolean')
        throw badRequest('Choose whether the team is an exhibition team')
      await setExhibition(db, seasonId, teamId, body.exhibition)
      res.json({ seasonId, teamId, exhibition: body.exhibition })
    })
  )
  router.get(
    '/seasons/:seasonId/schedule-settings',
    requireActor,
    withAsync(async (req, res) => {
      const seasonId = param(req.params.seasonId)
      await requireLeagueAdminOf(req, seasonId)
      res.json(await seasonScheduleSettings(db, seasonId))
    })
  )
  router.put(
    '/seasons/:seasonId/schedule-settings',
    requireActor,
    withAsync(async (req, res) => {
      const seasonId = param(req.params.seasonId)
      await requireLeagueAdminOf(req, seasonId)
      const settings = clean(asScheduleSettings, req.body)
      for (const key of [
        'maxGamesOnWeekdays',
        'maxGamesOnWeekend',
        'preferGameOn'
      ] as const)
        if (req.body[key] === undefined) settings[key] = undefined
      res.json(await saveSeasonScheduleSettings(db, seasonId, settings, clock))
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
  // A league uses a venue it does not own through its fields: a write of
  // the league's own list, so the league's route rather than the venue's.
  // It takes the fields turned on and off, never the venue's whole list.
  router.put(
    '/leagues/:leagueId/venues/:venueId/use',
    requireActor,
    withAsync(async (req, res) => {
      const leagueId = param(req.params.leagueId)
      const venueId = param(req.params.venueId)
      await requireGroupAdmin(db, actor(req), { kind: 'league', id: leagueId })
      const change = clean(asVenueUseChoice, req.body)
      res.json(await saveVenueUse(db, leagueId, venueId, change, clock))
    })
  )
  const practicePath = '/seasons/:seasonId/practice-settings'
  router.get(
    practicePath,
    requireActor,
    withAsync(async (req, res) => {
      const seasonId = param(req.params.seasonId)
      const leagueId = await requireLeagueAdminOf(req, seasonId)
      const settings = await practiceSettingsOf(db, seasonId)
      const selectedFields = await setupFields(
        db,
        leagueId,
        { venueIds: [], fieldIds: settings.fieldIds, addedFieldIds: [] },
        clock
      )
      res.json({ ...settings, selectedFields })
    })
  )
  router.put(
    practicePath,
    requireActor,
    withAsync(async (req, res) => {
      res.json(
        await savePracticeSettings(
          db,
          actor(req),
          param(req.params.seasonId),
          req.body,
          clock
        )
      )
    })
  )
  const leagueHoursPath = '/leagues/:leagueId/fields/:fieldId/league-hours'
  router.get(
    leagueHoursPath,
    requireActor,
    withAsync(async (req, res) => {
      const leagueId = param(req.params.leagueId)
      const fieldId = param(req.params.fieldId)
      await requireGroupAdmin(db, actor(req), { kind: 'league', id: leagueId })
      const field = await db
        .selectFrom('venue_fields')
        .select('id')
        .where('id', '=', fieldId)
        .where('deleted_at', 'is', null)
        .executeTakeFirst()
      if (field == null) throw notFound()
      const rows = await leagueFieldWindowsOf(db, leagueId, [fieldId])
      res.json(
        rows.get(fieldId) ?? {
          fieldId,
          windows: null,
          blackouts: [],
          timedBlackouts: []
        }
      )
    })
  )
  router.put(
    leagueHoursPath,
    requireActor,
    withAsync(async (req, res) => {
      const result = await saveLeagueFieldWindows(
        db,
        actor(req),
        param(req.params.leagueId),
        param(req.params.fieldId),
        req.body,
        clock,
        async (trx, fieldIds) => {
          await refreshFieldWarnings(trx, fieldIds, clock)
        }
      )
      res.json(result)
    })
  )
  // Opens the league's times: a league that does not keep the field's own
  // has the owners' copied in first.
  router.post(
    leagueHoursPath,
    requireActor,
    withAsync(async (req, res) => {
      const result = await copyLeagueFieldWindows(
        db,
        actor(req),
        param(req.params.leagueId),
        param(req.params.fieldId),
        clock,
        async (trx, fieldIds) => {
          await refreshFieldWarnings(trx, fieldIds, clock)
        }
      )
      res.json(result)
    })
  )
  return router
}
