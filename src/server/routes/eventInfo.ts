import { Router } from 'express'
import type { Kysely } from 'kysely'

import {
  badRequest,
  HttpError,
  notFound,
  unauthorized
} from '../../common/errors'
import { asRsvp, asTeamEventInput } from '../../common/eventInfo'
import { isRecord } from '../../common/groupCreation'
import { asUserId } from '../../common/userId'
import type { Database } from '../db/database'
import {
  createTeamEvent,
  readEventInfo,
  resolveEvent,
  saveEventRsvp,
  updateEventInfo
} from '../events/eventInfo'
import { cleanBody } from '../jsonBody'
import {
  type EventGeocoder,
  eventGeocoder,
  isMapBusy
} from '../location/eventGeocoder'
import { limitGoogleLookup } from '../location/googleLookupLimits'
import {
  type GoogleOutageReport,
  reportGoogleUnavailable
} from '../location/googleOutage'
import type { MediaContext } from '../media/mediaContext'
import { setAudit } from '../middleware/withAudit'
import { requireActor } from '../middleware/withAuth'
import { withAsync } from '../middleware/withErrors'
import { serverConfig } from '../serverConfig'
import { gameFieldWarnings } from '../venues/fieldWarnings'

const param = (value: unknown): string => {
  if (typeof value !== 'string' || value === '') throw notFound()
  return value
}

export function eventInfoRoutes(
  db: Kysely<Database>,
  media: MediaContext,
  options: {
    geocoder?: EventGeocoder
    tileUrl?: string
    googleMapsApiKey?: string
    reportGoogleOutage?: GoogleOutageReport
  } = {}
): Router {
  const router = Router()
  const geocoder = options.geocoder ?? eventGeocoder(db)
  const reportOutage = options.reportGoogleOutage ?? reportGoogleUnavailable
  const tileUrl =
    options.tileUrl ??
    process.env.TS_EVENT_MAP_TILES ??
    'https://tile.openstreetmap.org/{z}/{x}/{y}.png'
  router.post(
    '/events',
    requireActor,
    withAsync(async (req, res) => {
      if (req.actor == null) throw unauthorized()
      const body = cleanBody(asTeamEventInput, req.body)
      const answer = await createTeamEvent(db, req.actor, body)
      setAudit(res.locals, {
        entityType: 'teamEvent',
        entityId: answer.id,
        after: body
      })
      res.status(201).json(answer)
    })
  )
  router.get(
    '/events/:id/info',
    requireActor,
    withAsync(async (req, res) => {
      if (req.actor == null) throw unauthorized()
      const teamId = req.query.teamId
      if (teamId !== undefined && (typeof teamId !== 'string' || teamId === ''))
        throw badRequest('Choose one attendance team')
      const info = await readEventInfo(
        db,
        req.actor,
        param(req.params.id),
        media,
        teamId
      )
      if (info.eventKind !== 'game') {
        res.set('Cache-Control', 'no-store').json(info)
        return
      }
      const warnings = await gameFieldWarnings(db, info.id)
      res.set('Cache-Control', 'no-store').json({
        ...info,
        // An installed app reads the four kinds it knows: the two newer
        // ones go as the kind they refine, each with its own message.
        fieldWarnings: warnings
          .filter(w => w.kind !== 'practiceConflict')
          .map(({ kind, message }) => ({
            kind:
              kind === 'bookedOver'
                ? 'conflict'
                : kind === 'outsideOwnerTimes'
                  ? 'outsideAvailability'
                  : kind,
            message
          })),
        practiceWarnings: warnings
          .filter(w => w.kind === 'practiceConflict')
          .map(({ otherRef: eventId, message }) => ({ eventId, message }))
      })
    })
  )
  router.get(
    '/events/:id/location',
    requireActor,
    withAsync(async (req, res) => {
      if (req.actor == null) throw unauthorized()
      const info = await resolveEvent(db, req.actor, param(req.params.id), {
        withField: true
      })
      const googleMapsApiKey =
        options.googleMapsApiKey ?? serverConfig.googleMaps?.webApiKey
      const keyed =
        googleMapsApiKey != null && googleMapsApiKey !== ''
          ? { googleMapsApiKey }
          : {}
      // A game on a registry field is at the field's own point: no lookup.
      if (info.field != null) {
        res.set('Cache-Control', 'no-store').json({
          latitude: info.field.latitude,
          longitude: info.field.longitude,
          tileUrl,
          ...keyed
        })
        return
      }
      const address = info.address?.trim() ?? ''
      const location = address !== '' ? address : (info.venue?.trim() ?? '')
      // The home team's, or the away team's while home is TBD (`teamIds` is
      // the named teams, home first); with both sides open nobody's.
      const localTeamId = info.teamIds[0]
      const team =
        localTeamId == null
          ? undefined
          : await db
              .selectFrom('teams')
              .select('locality')
              .where('id', '=', localTeamId)
              .executeTakeFirst()
      const locality = isRecord(team?.locality) ? team.locality : {}
      const locationParts = location
        .split(',')
        .map(part => part.trim().toLowerCase())
      const query =
        address !== ''
          ? address
          : [
              location,
              ...['city', 'region', 'country']
                .map(key => locality[key])
                .filter(
                  value =>
                    typeof value === 'string' &&
                    value.trim() !== '' &&
                    !locationParts.includes(value.trim().toLowerCase())
                )
            ]
              .filter(Boolean)
              .join(', ')
      const hasSavedCoordinates =
        address !== '' && info.latitude != null && info.longitude != null
      if (
        location !== '' &&
        !hasSavedCoordinates &&
        geocoder.usesGoogle === true
      )
        await limitGoogleLookup(db, req.actor.userId, true)
      const coordinates =
        location === ''
          ? { latitude: null, longitude: null }
          : {
              ...(hasSavedCoordinates
                ? { latitude: info.latitude, longitude: info.longitude }
                : await geocoder.lookup(query).catch((error: unknown) => {
                    // With Google down the event simply has no map: no
                    // other provider is asked, and the Info tab shows none.
                    // The geocoder's own busy refusal is not Google being
                    // down: it stays a 503, and the Info tab offers Retry
                    // map.
                    if (
                      geocoder.usesGoogle !== true ||
                      !(error instanceof HttpError) ||
                      error.code !== 'unavailable' ||
                      isMapBusy(error)
                    )
                      throw error
                    reportOutage('event map', error)
                    return {
                      latitude: null,
                      longitude: null,
                      mapUnavailable: true
                    }
                  })),
              // The text the point is resolved from, the outage's too: a
              // phone keeps a stored point through an outage only for the
              // same text, so a moved event never shows its old place.
              resolvedFrom: query
            }
      res.set('Cache-Control', 'no-store').json({
        ...coordinates,
        tileUrl,
        ...keyed
      })
    })
  )
  router.put(
    '/events/:id/info',
    requireActor,
    withAsync(async (req, res) => {
      if (req.actor == null) throw unauthorized()
      const id = param(req.params.id)
      try {
        await updateEventInfo(db, req.actor, id, req.body)
      } catch (error) {
        if (error instanceof TypeError) throw badRequest(error.message)
        throw error
      }
      setAudit(res.locals, {
        entityType: 'eventInfo',
        entityId: id,
        after: req.body
      })
      res.json(await readEventInfo(db, req.actor, id, media))
    })
  )
  router.put(
    '/events/:id/rsvps/:userId',
    requireActor,
    withAsync(async (req, res) => {
      if (req.actor == null) throw unauthorized()
      const id = param(req.params.id)
      const userId = cleanBody(asUserId, req.params.userId)
      if (!isRecord(req.body)) throw badRequest('Choose Yes, Maybe or No')
      const response = cleanBody(asRsvp, req.body.response)
      await saveEventRsvp(db, req.actor, id, userId, response)
      setAudit(res.locals, {
        entityType: 'eventRsvp',
        entityId: id,
        after: { userId, response }
      })
      res.json({ userId, response })
    })
  )
  return router
}
