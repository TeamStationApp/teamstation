import {
  type Kysely,
  type RawBuilder,
  type Selectable,
  sql,
  type Transaction
} from 'kysely'

import { asTimedBlackouts, type TimedBlackout } from '../../common/blackouts'
import {
  badRequest,
  conflict,
  notFound,
  unavailable,
  unsupportedMedia
} from '../../common/errors'
import { periodOn, weekWindows } from '../../common/fieldAvailability'
import { gameCalendarDay } from '../../common/gameTime'
import { calendarDateText } from '../../common/groupCreation'
import { makeId } from '../../common/ids'
import {
  asWeeklyHours,
  byLeagueName,
  type FieldChanges,
  type FieldSize,
  MAIN_FIELD,
  type PhotoUpload,
  type VenueChanges,
  type VenueDetail,
  type VenueField,
  type VenueSummary,
  type VenueUse,
  type WeekdayHours
} from '../../common/venues'
import {
  asWindowPeriods,
  LEGACY_WINDOW_START,
  type WindowPeriod
} from '../../common/windowPeriods'
import { adminScopes } from '../access'
import type { Actor } from '../auth/sessions'
import { lockKeys } from '../db/advisoryLocks'
import { atomic } from '../db/atomic'
import type { Database, VenueFieldsTable, VenuesTable } from '../db/database'
import { type Clock, realClock } from '../groups/requests'
import { currentActor } from '../groups/rights'
import { limitGoogleLookup } from '../location/googleLookupLimits'
import type { GooglePlaces, VenuePlace } from '../location/googlePlaces'
import { type ImageKind, storeImage, UnreadableImage } from '../media/images'
import { imageUrl } from '../media/imageUrls'
import type { MediaContext } from '../media/mediaContext'
import {
  namingUploaded,
  releaseReplacedPicture
} from '../media/republishImages'
import { spaceConfigured } from '../media/spacesHls'
import { saveVenueUse } from '../scheduler/setup'
import { notifyGameChange } from '../socket/gameChanges'
import { noteScopeChange } from '../socket/syncRevision'
import { asPictureBody } from '../teams/storeTeamPictures'
import { ensureMainField } from './mainFields'
import { occupancy } from './occupancy'
import {
  type ClaimRow,
  decideClaim,
  describeClaims,
  endClaim,
  fileClaim,
  hasMaturedClaim,
  leagueNames,
  liveClaims,
  ownershipOf,
  requireVenueEditor,
  settleClaims,
  venueOwnership,
  venueRights
} from './ownership'
import { noticeClaimDecided, noticeClaimFiled } from './venueNotices'

/** What the venue service needs from the server beyond the database. */
export interface VenueServices {
  places?: GooglePlaces
  media: MediaContext
  /**
   * Google's browser key, for the venue and field maps on the web, and the
   * tile address installed builds from before Google's maps still require.
   */
  map: { googleMapsApiKey?: string; tileUrl: string }
  clock?: Clock
}

const SEARCH_LIMIT = 50
/** Google's places for a venue search: enough to list ten after filtering. */
const GOOGLE_LIMIT = 20
const GROUPS = ['yours', 'claimed', 'unclaimed'] as const

type VenueRow = Selectable<VenuesTable>
type FieldRow = Selectable<VenueFieldsTable>

/**
 * Whether stored windows say more than one week of hours, which a legacy
 * hours write would lose.
 */
function dated(raw: unknown): boolean {
  if (raw == null) return false
  const windows = asWindowPeriods(raw)
  return !(
    windows.length === 0 ||
    (windows.length === 1 &&
      windows[0].from === LEGACY_WINDOW_START &&
      windows[0].until == null)
  )
}

/**
 * The weekly hours in effect on a date, for readers of the legacy hours
 * columns, which hold one week: none on a date no window covers.
 */
function hoursIn(windows: WindowPeriod[], today: string): WeekdayHours[] {
  return periodOn(windows, today)?.hours ?? []
}

/** The venue's date now, the day venueDetail reads its hours on. */
function venueToday(venue: { timezone: string }, clock: Clock): string {
  return gameCalendarDay(clock.now().toISOString(), venue.timezone)
}

function hoursOf(raw: unknown): WeekdayHours[] {
  return asWeeklyHours(raw)
}
/** Stored calendar dates as `YYYY-MM-DD`, in order. */
export function datesOf(raw: unknown): string[] {
  return Array.isArray(raw)
    ? raw.map(value => calendarDateText(value)!).sort()
    : []
}

/** A field as the API returns it. */
export function fieldOf(
  row: FieldRow,
  media: MediaContext,
  today?: string
): VenueField {
  const windows = row.windows == null ? null : asWindowPeriods(row.windows)
  return {
    id: row.id,
    name: row.name,
    sizes: row.sizes as FieldSize[],
    pin:
      row.pin_latitude == null || row.pin_longitude == null
        ? null
        : { latitude: row.pin_latitude, longitude: row.pin_longitude },
    startsOn: calendarDateText(row.starts_on),
    endsOn: calendarDateText(row.ends_on),
    // Legacy readers get the week in effect today, read from the windows.
    hours:
      windows != null && today != null
        ? hoursIn(windows, today)
        : row.hours == null
          ? null
          : hoursOf(row.hours),
    windows,
    blackouts: datesOf(row.blackouts),
    timedBlackouts: asTimedBlackouts(row.timed_blackouts ?? []),
    photoUrl: imageUrl(media.space, row.photo_path, 640),
    photoLargeUrl: imageUrl(media.space, row.photo_path, 1280)
  }
}

/** A venue's defaults, for availability and the API. */
export function venueDefaults(
  row: VenueRow,
  today?: string
): {
  defaultWindows: WindowPeriod[]
  defaultHours: WeekdayHours[]
  defaultBlackouts: string[]
  defaultTimedBlackouts: TimedBlackout[]
  timezone: string
} {
  const defaultWindows = asWindowPeriods(row.default_windows)
  return {
    defaultHours:
      today == null
        ? hoursOf(row.default_hours)
        : hoursIn(defaultWindows, today),
    defaultWindows,
    defaultBlackouts: datesOf(row.default_blackouts),
    defaultTimedBlackouts: asTimedBlackouts(row.default_timed_blackouts ?? []),
    timezone: row.timezone
  }
}

/**
 * Settles the venue's matured claims and tells their leagues, before
 * anything reads or changes the venue. Writing a claim down can end a
 * league's keeping of the fields' times, which `settleClaims` freezes, and
 * changes who owns the venue, which its fields' warnings follow, so it all
 * runs in one transaction under the venue's key. A plain read first, so a
 * venue with nothing to settle takes no lock.
 */
export async function settle(
  db: Kysely<Database>,
  venueId: string,
  clock: Clock
): Promise<void> {
  if (!(await hasMaturedClaim(db, venueId, clock))) return
  await atomic(db, async trx => {
    await lockKeys(trx, [`venue:${venueId}`])
    for (const claim of await settleClaims(trx, venueId, clock))
      await noticeClaimDecided(trx, claim, false)
  })
}

async function venueRow(
  db: Kysely<Database>,
  venueId: string
): Promise<VenueRow> {
  const venue = await db
    .selectFrom('venues')
    .selectAll()
    .where('id', '=', venueId)
    .executeTakeFirst()
  if (venue == null) throw notFound('Choose a venue')
  return venue
}

/** The full venue: fields, owners, claims, the person's rights and its map. */
export async function venueDetail(
  db: Kysely<Database>,
  actor: Actor,
  venueId: string,
  services: VenueServices
): Promise<VenueDetail> {
  const clock = services.clock ?? realClock
  await settle(db, venueId, clock)
  const venue = await venueRow(db, venueId)
  const today = venueToday(venue, clock)
  const fields = await db
    .selectFrom('venue_fields')
    .selectAll()
    .where('venue_id', '=', venueId)
    .where('deleted_at', 'is', null)
    .orderBy('name')
    .orderBy('id')
    .execute()
  const { owners, claims } = await describeClaims(
    db,
    await liveClaims(db, [venueId]),
    clock
  )
  let users: string[] = []
  const rights = await venueRights(db, actor, venueId, clock, leagueIds => {
    users = leagueIds
  })
  return {
    id: venue.id,
    placeId: venue.google_place_id,
    name: venue.name,
    address: venue.address,
    sizeSwitchMinutes: venue.size_switch_minutes,
    ...venueDefaults(venue, today),
    photoUrl: imageUrl(services.media.space, venue.photo_path, 640),
    photoLargeUrl: imageUrl(services.media.space, venue.photo_path, 1280),
    owners,
    claims,
    fields: fields.map(field => fieldOf(field, services.media, today)),
    rights,
    map: mapAt(venue, services),
    uses: await venueUses(
      db,
      users,
      fields.map(field => field.id)
    )
  }
}

/**
 * Each league's use of a venue it does not own, by the league's name: the
 * venue's live fields (`fieldIds`, in the venue's order) listed in its added
 * fields or its run's chosen fields, the two lists its setup takes a field
 * from besides the divisions' own choices.
 */
export async function venueUses(
  db: Kysely<Database>,
  leagueIds: string[],
  fieldIds: string[]
): Promise<VenueUse[]> {
  if (leagueIds.length === 0) return []
  const setups = await db
    .selectFrom('league_schedule_setups')
    .select(['league_id', 'added_field_ids', 'field_ids'])
    .where('league_id', 'in', leagueIds)
    .execute()
  return byLeagueName(
    (await leagueNames(db, leagueIds)).map(league => {
      const setup = setups.find(row => row.league_id === league.id)
      const listed = new Set([
        ...(setup?.added_field_ids ?? []),
        ...(setup?.field_ids ?? [])
      ])
      return {
        leagueId: league.id,
        leagueName: league.name,
        fieldIds: fieldIds.filter(id => listed.has(id))
      }
    })
  )
}

/**
 * The map the app draws a venue on: its point, and Google's key. The tile
 * address is for installed builds whose cleaner still requires one; this
 * build's cleaner ignores it.
 */
function mapAt(
  point: { latitude: number; longitude: number },
  services: VenueServices
): VenueDetail['map'] & { tileUrl: string } {
  const key = services.map.googleMapsApiKey
  return {
    latitude: point.latitude,
    longitude: point.longitude,
    tileUrl: services.map.tileUrl,
    googleMapsApiKey: key == null || key === '' ? undefined : key
  }
}

function placesOf(services: Pick<VenueServices, 'places'>): GooglePlaces {
  if (services.places == null)
    throw unavailable('Place lookup is not configured')
  return services.places
}

/** Strips the `google:` our place search puts in front of an id. */
function bareId(id: string): string {
  return id.startsWith('google:') ? id.slice('google:'.length) : id
}

/** The registry's venue for a Google place, by its bare id; none for one not in it. */
async function registeredVenue(
  db: Kysely<Database>,
  placeId: string
): Promise<string | undefined> {
  const venue = await db
    .selectFrom('venues')
    .select('id')
    .where('google_place_id', '=', placeId)
    .executeTakeFirst()
  return venue?.id
}

/** The venue for a Google place: the registry's, or the place itself. */
export async function placeDetail(
  db: Kysely<Database>,
  actor: Actor,
  placeId: string,
  services: VenueServices
): Promise<VenueDetail> {
  const id = bareId(placeId)
  const known = await registeredVenue(db, id)
  if (known != null) return await venueDetail(db, actor, known, services)
  const places = placesOf(services)
  const fresh = await currentActor(db, actor)
  await limitGoogleLookup(db, fresh.userId, true)
  const place = await places.venueDetails(id)
  let users: string[] = []
  const rights = await venueRights(
    db,
    fresh,
    null,
    services.clock,
    leagueIds => {
      users = leagueIds
    }
  )
  return {
    id: null,
    placeId: place.placeId,
    name: place.name,
    address: place.address,
    timezone: place.timezone,
    sizeSwitchMinutes: 0,
    defaultHours: [],
    defaultWindows: [],
    defaultBlackouts: [],
    defaultTimedBlackouts: [],
    photoUrl: null,
    photoLargeUrl: null,
    owners: [],
    claims: [],
    fields: [],
    rights,
    map: mapAt(place, services),
    // Each league the person runs may use it, and none has a field here yet.
    uses: await venueUses(db, users, [])
  }
}

/** Kilometres between two points, along the ground. */
export function distanceKm(
  a: { latitude: number; longitude: number },
  b: { latitude: number; longitude: number }
): number {
  const radians = (degrees: number): number => (degrees * Math.PI) / 180
  const dLat = radians(b.latitude - a.latitude)
  const dLon = radians(b.longitude - a.longitude)
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(radians(a.latitude)) *
      Math.cos(radians(b.latitude)) *
      Math.sin(dLon / 2) ** 2
  return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(h)))
}

export interface VenueSearch {
  query?: string
  near?: { latitude: number; longitude: number }
  leagueIds?: string[]
}

/**
 * Whether a venue is one of these leagues': claimed by one of them, or used
 * by one of `usedBy`, as `venueUses` tells it.
 */
function ofLeaguesSql(
  leagueIds: string[],
  usedBy: string[]
): RawBuilder<boolean> {
  return sql<boolean>`(venues.id in (
      select venue_id from venue_claims
       where league_id = any(${leagueIds}::text[])
         and status in ('pending', 'approved'))
    or venues.id in (
      select venue_id from venue_fields
       where deleted_at is null and id in (
         select unnest(added_field_ids || field_ids)
           from league_schedule_setups
          where league_id = any(${usedBy}::text[]))))`
}

/**
 * The Field Manager's list. Without a query: the person's leagues' venues,
 * then other claimed venues, nearest first. With a query: matches the
 * person's leagues own, then claimed ones, then unclaimed ones, Google's
 * places last. A place Google finds that is in the registry is one of its
 * matches, whatever the words say of it. A failed Google search leaves the
 * registry's matches.
 *
 * With leagues, the venues those leagues claim, and those they use that the
 * person administers them to see, come first, each marked `league`; without a
 * query they are the whole list.
 */
export async function searchVenues(
  db: Kysely<Database>,
  actor: Actor,
  search: VenueSearch,
  services: VenueServices
): Promise<VenueSummary[]> {
  const clock = services.clock ?? realClock
  const fresh = await currentActor(db, actor)
  const scopes = await adminScopes(db, fresh.userId, fresh.isAdmin)
  const mine = scopes.leagueIds
  const query = search.query?.trim() ?? ''
  const leagueIds = search.leagueIds ?? []
  const ofLeagues =
    leagueIds.length === 0
      ? null
      : ofLeaguesSql(
          leagueIds,
          leagueIds.filter(id => scopes.isAdmin || mine.has(id))
        )
  let rows: Array<VenueRow & { of_leagues?: boolean }>
  if (query !== '') {
    const pattern = `%${query.replace(/[\\%_]/g, match => `\\${match}`)}%`
    const matches = db
      .selectFrom('venues')
      .selectAll()
      .where(eb =>
        eb.or([eb('name', 'ilike', pattern), eb('address', 'ilike', pattern)])
      )
      .limit(SEARCH_LIMIT)
    // The leagues' own matches are among those read, however many match.
    rows = await (
      ofLeagues == null
        ? matches
        : matches
            .select(ofLeagues.as('of_leagues'))
            .orderBy('of_leagues', 'desc')
    ).execute()
  } else if (ofLeagues != null) {
    rows = (
      await db.selectFrom('venues').selectAll().where(ofLeagues).execute()
    ).map(row => ({ ...row, of_leagues: true }))
  } else
    rows = await db
      .selectFrom('venues')
      .selectAll()
      .where(
        'id',
        'in',
        db
          .selectFrom('venue_claims')
          .select('venue_id')
          .where('status', 'in', ['pending', 'approved'])
      )
      .execute()
  let google: VenueSummary[] = []
  if (query !== '' && services.places != null) {
    const listed = new Set(rows.map(row => row.google_place_id))
    try {
      await limitGoogleLookup(db, fresh.userId, false)
      google = (
        await services.places.eventPlaces(query, 'venue', {
          limit: GOOGLE_LIMIT,
          near: search.near
        })
      )
        .map(place => ({
          id: null,
          placeId: bareId(place.id),
          name: place.name ?? place.address,
          address: place.address,
          owners: [],
          pendingClaim: false,
          claimed: false,
          group: 'unclaimed' as const,
          league: false,
          distanceKm: null
        }))
        .filter(place => !listed.has(place.placeId))
    } catch (error) {
      // A Google outage leaves the registry's answer; a refused rate limit too.
      if (!(error instanceof Error)) throw error
    }
  }
  if (google.length > 0) {
    // A Google place already in the registry is listed once, as the registry's.
    const known = db
      .selectFrom('venues')
      .selectAll()
      .where(
        'google_place_id',
        'in',
        google.map(place => place.placeId)
      )
    const found: typeof rows = await (
      ofLeagues == null ? known : known.select(ofLeagues.as('of_leagues'))
    ).execute()
    const registered = new Set(found.map(row => row.google_place_id))
    google = google.filter(place => !registered.has(place.placeId))
    // A search of some leagues' venues takes only theirs of these.
    rows = [
      ...rows,
      ...(ofLeagues == null
        ? found
        : found.filter(row => row.of_leagues === true))
    ]
  }
  const claims = await liveClaims(
    db,
    rows.map(row => row.id)
  )
  const described = await describeClaims(db, claims, clock)
  const byVenue = new Map<string, ClaimRow[]>()
  for (const claim of claims)
    byVenue.set(claim.venue_id, [...(byVenue.get(claim.venue_id) ?? []), claim])
  const summaries = rows.map(row => {
    const own = byVenue.get(row.id) ?? []
    const ownership = ownershipOf(own, clock)
    const owned = ownership.owners.map(claim =>
      described.owners.find(owner => owner.claimId === claim.id)!
    )
    const group = own.some(claim => mine.has(claim.league_id))
      ? 0
      : ownership.claimed
        ? 1
        : 2
    return {
      group,
      summary: {
        id: row.id,
        placeId: row.google_place_id,
        name: row.name,
        address: row.address,
        owners: owned,
        pendingClaim: ownership.pending.length > 0,
        claimed: ownership.claimed,
        group: GROUPS[group],
        league: row.of_leagues === true,
        distanceKm:
          search.near == null
            ? null
            : Math.round(distanceKm(search.near, row) * 10) / 10
      }
    }
  })
  const wanted =
    ofLeagues == null && query === ''
      ? summaries.filter(item => item.group < 2)
      : summaries
  const ordered = wanted
    .sort((a, b) => {
      if (a.summary.league !== b.summary.league)
        return a.summary.league ? -1 : 1
      if (a.group !== b.group) return a.group - b.group
      const distance = (a.summary.distanceKm ?? 0) - (b.summary.distanceKm ?? 0)
      return distance !== 0
        ? distance
        : a.summary.name.localeCompare(b.summary.name)
    })
    .slice(0, SEARCH_LIMIT)
    .map(item => item.summary)
  return [...ordered, ...google]
}

/**
 * Puts a Google place in the registry with its Main field, or answers the
 * venue already made of it, under the place's own lock.
 */
async function insertPlaceVenue(
  trx: Transaction<Database>,
  place: VenuePlace
): Promise<string> {
  await lockKeys(trx, [`venue-place:${place.placeId}`])
  let venueId = await registeredVenue(trx, place.placeId)
  if (venueId == null) {
    venueId = makeId('venue')
    await trx
      .insertInto('venues')
      .values({
        id: venueId,
        google_place_id: place.placeId,
        name: place.name,
        address: place.address,
        latitude: place.latitude,
        longitude: place.longitude,
        timezone: place.timezone
      })
      .execute()
  }
  await ensureMainField(trx, venueId)
  return venueId
}

/**
 * Adds a Google place to the registry if it is not there, with its Main
 * field, then files the league's claim on it.
 */
export async function claimPlace(
  db: Kysely<Database>,
  actor: Actor,
  placeId: string,
  leagueId: string,
  services: VenueServices
): Promise<VenueDetail> {
  const id = bareId(placeId)
  const fresh = await currentActor(db, actor)
  let venueId = await registeredVenue(db, id)
  if (venueId == null) {
    const places = placesOf(services)
    await limitGoogleLookup(db, fresh.userId, true)
    const place = await places.venueDetails(id)
    venueId = await atomic(db, async trx => await insertPlaceVenue(trx, place))
  }
  return await claimVenue(db, fresh, venueId, leagueId, services)
}

/**
 * A league uses a Google place for scheduling without claiming it: the place
 * joins the registry if it is not there, and its Main field joins the
 * league's added fields, together or not at all. A registered venue gets its
 * Main field when it has no field, and one with several lists its `Main
 * field`, or its first by name. The caller has checked that the person
 * administers the league. Google is asked before the transaction, which takes
 * the place's lock, then the venue's, then the league's setup's, the order
 * `listChosenVenueFields` states.
 */
export async function usePlace(
  db: Kysely<Database>,
  actor: Actor,
  placeId: string,
  leagueId: string,
  services: Pick<VenueServices, 'places' | 'clock'>
): Promise<{ venueId: string; fieldId: string }> {
  const id = bareId(placeId)
  const known = await registeredVenue(db, id)
  let place: VenuePlace | undefined
  if (known == null) {
    const places = placesOf(services)
    const fresh = await currentActor(db, actor)
    await limitGoogleLookup(db, fresh.userId, true)
    place = await places.venueDetails(id)
  }
  return await atomic(db, async trx => {
    const venueId = known ?? (await insertPlaceVenue(trx, place!))
    if (known != null) await ensureMainField(trx, known)
    const { id: fieldId } = await trx
      .selectFrom('venue_fields')
      .select('id')
      .where('venue_id', '=', venueId)
      .where('deleted_at', 'is', null)
      .orderBy(eb => eb('name', '=', MAIN_FIELD), 'desc')
      .orderBy('name')
      .orderBy('id')
      .limit(1)
      .executeTakeFirstOrThrow()
    await saveVenueUse(
      trx,
      leagueId,
      venueId,
      { addedFieldIds: [fieldId], removedFieldIds: [] },
      services.clock
    )
    return { venueId, fieldId }
  })
}

/**
 * Files a league's claim, or its request to co-own, and announces it. A
 * venue still without a field gets its Main field here.
 */
export async function claimVenue(
  db: Kysely<Database>,
  actor: Actor,
  venueId: string,
  leagueId: string,
  services: VenueServices
): Promise<VenueDetail> {
  const clock = services.clock ?? realClock
  await atomic(db, async trx => {
    await settle(trx, venueId, clock)
    const claim = await fileClaim(trx, actor, venueId, leagueId, clock)
    await ensureMainField(trx, venueId)
    const owners = ownershipOf(await liveClaims(trx, [venueId]), clock).owners
    await noticeClaimFiled(
      trx,
      claim,
      owners.map(owner => owner.league_id)
    )
  })
  return await venueDetail(db, actor, venueId, services)
}

/** Approves or rejects a claim, and tells its league. */
export async function decideVenueClaim(
  db: Kysely<Database>,
  actor: Actor,
  venueId: string,
  claimId: string,
  decision: 'approve' | 'reject',
  services: VenueServices
): Promise<VenueDetail> {
  const clock = services.clock ?? realClock
  await atomic(db, async trx => {
    await settle(trx, venueId, clock)
    const claim = await decideClaim(
      trx,
      actor,
      venueId,
      claimId,
      decision,
      clock
    )
    await noticeClaimDecided(trx, claim, true)
  })
  return await venueDetail(db, actor, venueId, services)
}

/** Leaves, withdraws or removes a claim. */
export async function endVenueClaim(
  db: Kysely<Database>,
  actor: Actor,
  venueId: string,
  claimId: string,
  services: VenueServices
): Promise<VenueDetail> {
  const clock = services.clock ?? realClock
  await atomic(db, async trx => {
    await settle(trx, venueId, clock)
    await endClaim(trx, actor, venueId, claimId, clock)
  })
  return await venueDetail(db, actor, venueId, services)
}

/** Stores a place's photo, wide, and returns the path to keep. */
async function storePhoto(
  services: VenueServices,
  kind: ImageKind,
  photo: PhotoUpload
): Promise<{ path: string; sha256: string }> {
  if (!spaceConfigured(services.media.space))
    throw unavailable('No picture store is configured')
  const picture = asPictureBody({ image: photo, source: 'upload' })
  try {
    const stored = await storeImage({
      ffmpegPath: services.media.ffmpegPath,
      space: services.media.space,
      kind,
      source: picture.bytes
    })
    if (stored == null) throw unavailable('The photo could not be saved')
    return { path: stored.pathPrefix, sha256: stored.sha256 }
  } catch (error) {
    if (error instanceof UnreadableImage)
      throw unsupportedMedia('That is not a picture TeamStation can read')
    throw unavailable('The picture store did not answer')
  }
}

/** Hook for writes that can change a field's games' warnings. */
export type FieldsChanged = (
  db: Kysely<Database>,
  fieldIds: string[]
) => Promise<void>

/**
 * Gives the upcoming scheduled games on these fields the place they take
 * from the registry: the venue's name and address, and the field's pin (or
 * the venue's), as linking a game to its field does.
 */
async function placeFieldGames(
  trx: Kysely<Database>,
  fieldIds: string[],
  clock: Clock
): Promise<void> {
  if (fieldIds.length === 0) return
  const now = clock.now()
  const moved = await sql<{ id: string }>`update games g set
      venue = v.name,
      address = v.address,
      latitude = coalesce(f.pin_latitude, v.latitude),
      longitude = coalesce(f.pin_longitude, v.longitude),
      updated_at = ${now}
    from venue_fields f join venues v on v.id = f.venue_id
    where g.field_id = f.id
      and f.id in (${sql.join(fieldIds)})
      and g.status = 'scheduled'
      and g.start_at > ${now}
      and (g.venue is distinct from v.name
        or g.address is distinct from v.address
        or g.latitude is distinct from coalesce(f.pin_latitude, v.latitude)
        or g.longitude is distinct from coalesce(f.pin_longitude, v.longitude))
    returning g.id`.execute(trx)
  for (const game of moved.rows) {
    await notifyGameChange(trx, { game: game.id, kind: 'game' })
    noteScopeChange(trx, { gameId: game.id })
  }
}

/** Changes the venue's details, defaults, switch time or photo. */
export async function updateVenue(
  db: Kysely<Database>,
  actor: Actor,
  venueId: string,
  changes: VenueChanges,
  services: VenueServices,
  fieldsChanged?: FieldsChanged
): Promise<VenueDetail> {
  const clock = services.clock ?? realClock
  await requireVenueEditor(db, actor, venueId, clock)
  const photo =
    changes.photo == null
      ? null
      : await storePhoto(services, 'venue', changes.photo)
  await namingUploaded(db, services.media.space, photo?.path, async trx => {
    await lockKeys(trx, [`venue:${venueId}`])
    await requireVenueEditor(trx, actor, venueId, clock)
    const current = await venueRow(trx, venueId)
    if (
      changes.defaultHours != null &&
      changes.defaultWindows === undefined &&
      dated(current.default_windows)
    )
      throw conflict(
        'This venue has dated time windows. Update the app to change them.'
      )
    await trx
      .updateTable('venues')
      .set({
        ...(changes.name == null ? {} : { name: changes.name }),
        ...(changes.sizeSwitchMinutes == null
          ? {}
          : { size_switch_minutes: changes.sizeSwitchMinutes }),
        ...(changes.defaultWindows == null
          ? {}
          : {
              default_windows: JSON.stringify(changes.defaultWindows),
              default_hours: JSON.stringify(
                hoursIn(changes.defaultWindows, venueToday(current, clock))
              )
            }),
        ...(changes.defaultHours == null
          ? {}
          : {
              default_hours: JSON.stringify(changes.defaultHours),
              // An empty week, from an older client too, means open.
              default_windows: JSON.stringify(weekWindows(changes.defaultHours))
            }),
        ...(changes.defaultTimedBlackouts === undefined
          ? {}
          : {
              default_timed_blackouts: JSON.stringify(
                changes.defaultTimedBlackouts
              )
            }),
        ...(changes.defaultBlackouts == null
          ? {}
          : { default_blackouts: changes.defaultBlackouts }),
        ...(photo == null
          ? {}
          : {
              photo_path: photo.path,
              photo_sha256: photo.sha256,
              photo_updated_at: clock.now()
            }),
        updated_at: clock.now()
      })
      .where('id', '=', venueId)
      .execute()
    if (photo != null)
      await releaseReplacedPicture(
        trx,
        services.media.space,
        current.photo_path
      )
    // Renamed, its upcoming games show the new name.
    if (changes.name != null)
      await placeFieldGames(
        trx,
        (
          await trx
            .selectFrom('venue_fields')
            .select('id')
            .where('venue_id', '=', venueId)
            .execute()
        ).map(row => row.id),
        clock
      )
    if (
      fieldsChanged != null &&
      (changes.sizeSwitchMinutes != null ||
        changes.defaultWindows !== undefined ||
        changes.defaultHours != null ||
        changes.defaultTimedBlackouts !== undefined ||
        changes.defaultBlackouts != null)
    )
      await fieldsChanged(
        trx,
        (
          await trx
            .selectFrom('venue_fields')
            .select('id')
            .where('venue_id', '=', venueId)
            .execute()
        ).map(row => row.id)
      )
  })
  return await venueDetail(db, actor, venueId, services)
}

function fieldValues(
  changes: FieldChanges,
  today: string
): Partial<{
  name: string
  sizes: string[]
  pin_latitude: number | null
  pin_longitude: number | null
  starts_on: string | null
  ends_on: string | null
  windows: string | null
  hours: string | null
  timed_blackouts: string
  blackouts: string[]
}> {
  return {
    ...(changes.name == null ? {} : { name: changes.name }),
    ...(changes.sizes == null ? {} : { sizes: [...changes.sizes] }),
    ...(changes.pin === undefined
      ? {}
      : {
          pin_latitude: changes.pin?.latitude ?? null,
          pin_longitude: changes.pin?.longitude ?? null
        }),
    ...(changes.dates === undefined
      ? {}
      : {
          starts_on: changes.dates?.startsOn ?? null,
          ends_on: changes.dates?.endsOn ?? null
        }),
    ...(changes.windows === undefined
      ? {}
      : changes.windows === null
        ? { windows: null, hours: null }
        : {
            windows: JSON.stringify(changes.windows),
            hours: JSON.stringify(hoursIn(changes.windows, today))
          }),
    ...(changes.hours === undefined
      ? {}
      : {
          hours: changes.hours == null ? null : JSON.stringify(changes.hours),
          windows:
            changes.hours == null
              ? null
              : JSON.stringify(weekWindows(changes.hours))
        }),
    ...(changes.timedBlackouts === undefined
      ? {}
      : { timed_blackouts: JSON.stringify(changes.timedBlackouts) }),
    ...(changes.blackouts == null ? {} : { blackouts: changes.blackouts })
  }
}

/** Adds a field to the venue. */
export async function createField(
  db: Kysely<Database>,
  actor: Actor,
  venueId: string,
  changes: FieldChanges,
  services: VenueServices
): Promise<VenueDetail> {
  const clock = services.clock ?? realClock
  await requireVenueEditor(db, actor, venueId, clock)
  const fieldId = makeId('venueField')
  const photo =
    changes.photo == null
      ? null
      : await storePhoto(services, 'field', changes.photo)
  await namingUploaded(db, services.media.space, photo?.path, async trx => {
    await lockKeys(trx, [`venue:${venueId}`])
    await requireVenueEditor(trx, actor, venueId, clock)
    await trx
      .insertInto('venue_fields')
      .values({
        id: fieldId,
        venue_id: venueId,
        name: changes.name!,
        sizes: [...changes.sizes!],
        ...fieldValues(
          changes,
          venueToday(await venueRow(trx, venueId), clock)
        ),
        ...(photo == null
          ? {}
          : {
              photo_path: photo.path,
              photo_sha256: photo.sha256,
              photo_updated_at: clock.now()
            })
      })
      .execute()
  })
  return await venueDetail(db, actor, venueId, services)
}

async function liveField(
  db: Kysely<Database>,
  venueId: string,
  fieldId: string,
  lock = false
): Promise<FieldRow> {
  const field = await db
    .selectFrom('venue_fields')
    .selectAll()
    .where('id', '=', fieldId)
    .where('venue_id', '=', venueId)
    .where('deleted_at', 'is', null)
    .$if(lock, qb => qb.forUpdate())
    .executeTakeFirst()
  if (field == null) throw notFound('Choose a field')
  return field
}

/** Changes a field: its name, sizes, pin, availability or photo. */
export async function updateField(
  db: Kysely<Database>,
  actor: Actor,
  venueId: string,
  fieldId: string,
  changes: FieldChanges,
  services: VenueServices,
  fieldsChanged?: FieldsChanged
): Promise<VenueDetail> {
  const clock = services.clock ?? realClock
  await requireVenueEditor(db, actor, venueId, clock)
  await liveField(db, venueId, fieldId)
  const photo =
    changes.photo == null
      ? null
      : await storePhoto(services, 'field', changes.photo)
  await namingUploaded(db, services.media.space, photo?.path, async trx => {
    await lockKeys(trx, [`venue:${venueId}`])
    await requireVenueEditor(trx, actor, venueId, clock)
    const practiceOnly = changes.sizes?.length === 0
    const current = await liveField(trx, venueId, fieldId, practiceOnly)
    // Nobody renames a venue's Main field until a claim on the venue counts,
    // a site administrator and the league whose first claim is pending
    // included: the name is the owners' to choose.
    if (
      changes.name != null &&
      changes.name !== current.name &&
      current.name === MAIN_FIELD &&
      !(await venueOwnership(trx, venueId, clock)).claimed
    )
      throw conflict('Main field can be renamed once this venue is claimed.')
    if (practiceOnly && current.sizes.length > 0) {
      const booked = await trx
        .selectFrom('games')
        .select('id')
        .where('field_id', '=', fieldId)
        .where('status', '=', 'scheduled')
        .where('start_at', '>', clock.now())
        .limit(1)
        .executeTakeFirst()
      const now = clock.now()
      if (
        booked != null ||
        (await occupancy(trx, { fieldIds: [fieldId], from: now }, clock)).some(
          hold => hold.pending && hold.start > now.getTime()
        )
      )
        throw conflict(
          'Move the upcoming games to another field before making this field practice only.'
        )
    }
    if (
      changes.hours != null &&
      changes.windows === undefined &&
      dated(current.windows)
    )
      throw conflict(
        'This field has dated time windows. Update the app to change them.'
      )
    const values = fieldValues(
      changes,
      venueToday(await venueRow(trx, venueId), clock)
    )
    if (Object.keys(values).length === 0 && photo == null) return
    await trx
      .updateTable('venue_fields')
      .set({
        ...values,
        ...(photo == null
          ? {}
          : {
              photo_path: photo.path,
              photo_sha256: photo.sha256,
              photo_updated_at: clock.now()
            }),
        updated_at: clock.now()
      })
      .where('id', '=', fieldId)
      .execute()
    if (photo != null)
      await releaseReplacedPicture(
        trx,
        services.media.space,
        current.photo_path
      )
    // A pin moved moves its upcoming games' place on the map.
    if (changes.pin !== undefined) await placeFieldGames(trx, [fieldId], clock)
    if (
      fieldsChanged != null &&
      (changes.sizes != null ||
        changes.dates !== undefined ||
        changes.hours !== undefined ||
        changes.windows !== undefined ||
        changes.timedBlackouts !== undefined ||
        changes.blackouts != null)
    )
      await fieldsChanged(trx, [fieldId])
  })
  return await venueDetail(db, actor, venueId, services)
}

/**
 * Deletes a field. Games on it stay, and upcoming ones are warned. A venue's
 * last live field stays, so every venue has one to book.
 */
export async function deleteField(
  db: Kysely<Database>,
  actor: Actor,
  venueId: string,
  fieldId: string,
  services: VenueServices,
  fieldsChanged?: FieldsChanged
): Promise<VenueDetail> {
  const clock = services.clock ?? realClock
  await atomic(db, async trx => {
    await lockKeys(trx, [`venue:${venueId}`])
    await requireVenueEditor(trx, actor, venueId, clock)
    await liveField(trx, venueId, fieldId)
    const sibling = await trx
      .selectFrom('venue_fields')
      .select('id')
      .where('venue_id', '=', venueId)
      .where('id', '<>', fieldId)
      .where('deleted_at', 'is', null)
      .limit(1)
      .executeTakeFirst()
    if (sibling == null)
      throw conflict(
        'A venue needs at least one field. Add another field before deleting this one.'
      )
    await trx
      .updateTable('venue_fields')
      .set({ deleted_at: clock.now(), updated_at: clock.now() })
      .where('id', '=', fieldId)
      .execute()
    if (fieldsChanged != null) await fieldsChanged(trx, [fieldId])
  })
  return await venueDetail(db, actor, venueId, services)
}

/** `lat,lng` from a query, or a 400 that says what is wrong. */
export function asNear(
  raw: unknown
): { latitude: number; longitude: number } | undefined {
  if (raw == null || raw === '') return undefined
  if (typeof raw !== 'string')
    throw badRequest('near is one latitude,longitude pair')
  const parts = raw.split(',')
  const [latitude, longitude] = parts.map(Number)
  if (
    parts.length !== 2 ||
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    Math.abs(latitude) > 90 ||
    Math.abs(longitude) > 180
  )
    throw badRequest('near is one latitude,longitude pair')
  return { latitude, longitude }
}
