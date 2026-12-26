import { type Request, Router } from 'express'
import type { Kysely } from 'kysely'

import {
  asRunSeason,
  asScheduleSettings,
  asScheduleSetupChoice
} from '../../common/divisionScheduling'
import { badRequest, notFound, unauthorized } from '../../common/errors'
import { isRecord } from '../../common/groupCreation'
import {
  divisionWidePractice,
  type PracticeSettings,
  type WindowPractice
} from '../../common/practiceSettings'
import { asVenueUseChoice } from '../../common/venues'
import type { Actor } from '../auth/sessions'
import type { Database } from '../db/database'
import { type Clock, realClock } from '../groups/requests'
import { requireGroupAdmin } from '../groups/rights'
import type { GooglePlaces } from '../location/googlePlaces'
import { requireActor } from '../middleware/withAuth'
import { withAsync } from '../middleware/withErrors'
import {
  practiceSettingsOf,
  savePracticeSettings
} from '../scheduler/practiceSettings'
import {
  divisionLeagueId,
  divisionScheduleSettings,
  readableCrossSchedule,
  saveCrossSchedule,
  saveDivisionScheduleSettings,
  saveScheduleSetup,
  saveVenueUse,
  scheduleSetup,
  setExhibition,
  setupFields
} from '../scheduler/setup'
import { refreshFieldWarnings } from '../venues/fieldWarnings'
import {
  copyLeagueFieldWindows,
  leagueFieldWindowsOf,
  saveLeagueFieldWindows
} from '../venues/leagueFieldWindows'
import { usePlace } from '../venues/venues'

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
/** The season a read names: its id, `none` for no season, or every one. */
export const seasonOf = (value: unknown): string | null | undefined =>
  value === undefined
    ? undefined
    : clean(asRunSeason, value === 'none' ? null : (value ?? ''))
const param = (value: unknown): string => {
  if (typeof value !== 'string' || value === '') throw notFound()
  return value
}

/**
 * Practice settings as an app from before each window had its own length,
 * same day and sharing also reads them: with its first window's beside the
 * rest. The current app's cleaner ignores those.
 */
function forInstalledApps(
  settings: PracticeSettings
): PracticeSettings & WindowPractice {
  return { ...settings, ...divisionWidePractice(settings) }
}

/**
 * What the Auto-Scheduler is set up with: a division's exhibition teams and
 * scheduling settings, and the divisions and fields of a league's next run.
 * A division's settings are its league admins' to read and change; the
 * exhibition flag is its division admins'.
 */
export function schedulingSetupRoutes(
  db: Kysely<Database>,
  options: { clock?: Clock; places?: GooglePlaces } = {}
): Router {
  const router = Router()
  const clock = options.clock ?? realClock
  const requireLeagueAdminOf = async (
    req: Request,
    divisionId: string
  ): Promise<string> => {
    const leagueId = await divisionLeagueId(db, divisionId)
    await requireGroupAdmin(db, actor(req), { kind: 'league', id: leagueId })
    return leagueId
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
      const seasonId = seasonOf(req.query.seasonId)
      const setup = await scheduleSetup(db, leagueId, { seasonId }, clock)
      const crossSchedule = await readableCrossSchedule(
        db,
        actor(req),
        leagueId,
        setup.crossSchedule,
        seasonId
      )
      // The leagues its reader administers no more, for the screen to say so.
      const leftLeagueIds = setup.crossSchedule.leagues
        .map(league => league.leagueId)
        .filter(id => !crossSchedule.leagues.some(kept => kept.leagueId === id))
      res.json({
        ...setup,
        crossSchedule,
        ...(leftLeagueIds.length === 0 ? {} : { leftLeagueIds })
      })
    })
  )
  router.put(
    '/leagues/:leagueId/schedule-setup',
    requireActor,
    withAsync(async (req, res) => {
      const leagueId = param(req.params.leagueId)
      await requireGroupAdmin(db, actor(req), { kind: 'league', id: leagueId })
      const choice = clean(asScheduleSetupChoice, req.body)
      if ('crossSchedule' in choice) {
        res.json({
          crossSchedule: await saveCrossSchedule(
            db,
            actor(req),
            leagueId,
            choice.crossSchedule,
            choice.seasonId
          )
        })
        return
      }
      // What the run takes in is only a read's to answer, for its reader.
      const { crossSchedule: _run, ...setup } = await saveScheduleSetup(
        db,
        leagueId,
        choice,
        clock
      )
      res.json(setup)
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
  // A Google place nobody has registered has no venue id to use it by: this
  // registers it, with no claim, and turns its Main field on for the league.
  router.put(
    '/leagues/:leagueId/places/:placeId/use',
    requireActor,
    withAsync(async (req, res) => {
      const leagueId = param(req.params.leagueId)
      const placeId = param(req.params.placeId)
      await requireGroupAdmin(db, actor(req), { kind: 'league', id: leagueId })
      res.json(
        await usePlace(db, actor(req), placeId, leagueId, {
          places: options.places,
          clock
        })
      )
    })
  )
  const practicePath = '/divisions/:divisionId/practice-settings'
  router.get(
    practicePath,
    requireActor,
    withAsync(async (req, res) => {
      const divisionId = param(req.params.divisionId)
      const leagueId = await requireLeagueAdminOf(req, divisionId)
      const settings = await practiceSettingsOf(db, divisionId)
      const selectedFields = await setupFields(
        db,
        leagueId,
        { venueIds: [], fieldIds: settings.fieldIds, addedFieldIds: [] },
        clock
      )
      res.json({ ...forInstalledApps(settings), selectedFields })
    })
  )
  router.put(
    practicePath,
    requireActor,
    withAsync(async (req, res) => {
      res.json(
        forInstalledApps(
          await savePracticeSettings(
            db,
            actor(req),
            param(req.params.divisionId),
            req.body,
            clock
          )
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
