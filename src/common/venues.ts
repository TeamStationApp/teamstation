import {
  asArray,
  asBoolean,
  asEither,
  asNull,
  asNumber,
  asObject,
  asOptional,
  asString,
  type Cleaner
} from 'cleaners'

import { asLiteral } from './asLiteral'
import {
  asTimedBlackouts,
  MAX_BLACKOUT_DAYS,
  type TimedBlackout
} from './blackouts'
import { addDays } from './calendarDates'
import { asCalendarDate, isRecord } from './groupCreation'
import { asWeeklyHours, type WeekdayHours } from './weeklyHours'
import { asWindowPeriods, type WindowPeriod } from './windowPeriods'
export {
  asWeeklyHours,
  wallMinutes,
  wallTimeOf,
  type WeekdayHours
} from './weeklyHours'

/**
 * The field sizes, fixed and smallest first: T-ball, machine pitch on a
 * 46/60 field, then base path / pitching distance in feet.
 */
export const FIELD_SIZES = [
  'T-ball',
  '46/60 MP',
  '46/60',
  '50/70',
  '55/80',
  '60/90'
] as const
export type FieldSize = (typeof FIELD_SIZES)[number]
export const asFieldSize = asLiteral(...FIELD_SIZES)

/** A size a person chose, with a message that says what is wrong. */
export function asFieldSizeChoice(raw: unknown): FieldSize {
  if (!FIELD_SIZES.includes(raw as FieldSize))
    throw new TypeError(`Choose a field size: ${FIELD_SIZES.join(', ')}`)
  return raw as FieldSize
}

/** How a size reads in the app: the size itself. */
export function fieldSizeLabel(size: FieldSize): string {
  return size
}

/** A field's sizes, as one line. */
export function sizesLabel(sizes: readonly FieldSize[]): string {
  return sizes.length === 0
    ? 'Practice only'
    : sizes.map(fieldSizeLabel).join(' · ')
}

/**
 * The field a venue with no other field has, so every booking names a field:
 * made with the venue, it keeps this name until an owner renames it.
 */
export const MAIN_FIELD = 'Main field'

/** A field named with its venue, and whether the venue's name alone names it. */
export interface PlaceName {
  name: string
  venueName: string
  byVenue: boolean
}

/**
 * Whether the venue's name alone names `field`: it is the venue's only live
 * field (`fields`, the venue's live fields) and is still `Main field`.
 */
export function namedByVenue(
  field: { id: string; name: string },
  fields: ReadonlyArray<{ id: string }>
): boolean {
  return (
    field.name === MAIN_FIELD &&
    fields.length === 1 &&
    fields[0].id === field.id
  )
}

/** A field as a label: `<venue>/<field>`, or the venue alone. */
export function placeLabel(place: PlaceName): string {
  return place.byVenue ? place.venueName : `${place.venueName}/${place.name}`
}

/** A field in a sentence: `<field> at <venue>`, or the venue alone. */
export function placeWhere(place: PlaceName): string {
  return place.byVenue ? place.venueName : `${place.name} at ${place.venueName}`
}

/** The longest a size switch may take, in minutes. */
export const MAX_SIZE_SWITCH_MINUTES = 240
/** What the server says of any other size switch time, and the app before it. */
export const SIZE_SWITCH_RANGE = `Choose a size switch time from 0 to ${MAX_SIZE_SWITCH_MINUTES} minutes`

/** The most days the blackouts of a division, venue or field can cover. */
export { MAX_BLACKOUT_DAYS }

/** The blackout days: distinct calendar dates, earliest first. */
export function asBlackouts(raw: unknown): string[] {
  if (!Array.isArray(raw)) throw new TypeError('Choose the blackout days')
  if (raw.length > MAX_BLACKOUT_DAYS)
    throw new TypeError(`Choose at most ${MAX_BLACKOUT_DAYS} blackout days`)
  return [...new Set(raw.map(asCalendarDate))].sort()
}

/** A run of blackout days, both ends included. */
export interface DateRange {
  from: string
  to: string
}

/** Blackout days as runs of consecutive days, earliest first. */
export function blackoutRanges(dates: readonly string[]): DateRange[] {
  const ranges: DateRange[] = []
  for (const date of [...new Set(dates)].sort()) {
    const last = ranges[ranges.length - 1]
    if (last !== undefined && addDays(last.to, 1) === date) last.to = date
    else ranges.push({ from: date, to: date })
  }
  return ranges
}

/** Every day from `from` through `to`; none when `to` comes first. */
export function rangeDates(from: string, to: string): string[] {
  const dates: string[] = []
  for (let date = from; date <= to; date = addDays(date, 1)) dates.push(date)
  return dates
}

/** A pin's coordinates, both or neither. */
export interface Pin {
  latitude: number
  longitude: number
}
export function asPin(raw: unknown): Pin {
  if (!isRecord(raw)) throw new TypeError('Drop the pin on the map')
  const { latitude, longitude } = raw
  if (
    typeof latitude !== 'number' ||
    typeof longitude !== 'number' ||
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    Math.abs(latitude) > 90 ||
    Math.abs(longitude) > 180
  )
    throw new TypeError('Drop the pin on the map')
  return { latitude, longitude }
}

function asName(label: string, max: number) {
  return (raw: unknown): string => {
    if (typeof raw !== 'string' || raw.trim() === '')
      throw new TypeError(`Enter the ${label}`)
    const name = raw.trim()
    if (name.length > max)
      throw new TypeError(`Keep the ${label} to ${max} characters`)
    return name
  }
}

/** A picture upload: the same body as a group picture's. */
export interface PhotoUpload {
  contentType: string
  base64: string
}

/** What `PUT /venues/:venueId` changes; a missing key keeps its value. */
export interface VenueChanges {
  name?: string
  sizeSwitchMinutes?: number
  defaultHours?: WeekdayHours[]
  defaultWindows?: WindowPeriod[]
  defaultTimedBlackouts?: TimedBlackout[]
  defaultBlackouts?: string[]
  photo?: PhotoUpload
}
export function asVenueChanges(raw: unknown): VenueChanges {
  if (!isRecord(raw)) throw new TypeError('Enter the venue details')
  const changes: VenueChanges = {}
  if (raw.name !== undefined) changes.name = asName('venue name', 200)(raw.name)
  if (raw.sizeSwitchMinutes !== undefined) {
    const minutes = raw.sizeSwitchMinutes
    if (
      typeof minutes !== 'number' ||
      !Number.isInteger(minutes) ||
      minutes < 0 ||
      minutes > MAX_SIZE_SWITCH_MINUTES
    )
      throw new TypeError(SIZE_SWITCH_RANGE)
    changes.sizeSwitchMinutes = minutes
  }
  if (raw.defaultHours !== undefined && raw.defaultWindows !== undefined)
    throw new TypeError('Choose hours or time windows, not both')
  if (raw.defaultWindows !== undefined)
    changes.defaultWindows = asWindowPeriods(raw.defaultWindows)
  if (raw.defaultHours !== undefined)
    changes.defaultHours = asWeeklyHours(raw.defaultHours)
  if (raw.defaultTimedBlackouts !== undefined)
    changes.defaultTimedBlackouts = asTimedBlackouts(raw.defaultTimedBlackouts)
  if (raw.defaultBlackouts !== undefined)
    changes.defaultBlackouts = asBlackouts(raw.defaultBlackouts)
  if (raw.photo !== undefined) changes.photo = asPhotoUpload(raw.photo)
  return changes
}

export function asPhotoUpload(raw: unknown): PhotoUpload {
  if (
    !isRecord(raw) ||
    typeof raw.contentType !== 'string' ||
    typeof raw.base64 !== 'string'
  )
    throw new TypeError('Choose a photo')
  return { contentType: raw.contentType, base64: raw.base64 }
}

/**
 * What creating or changing a field sets. On a change a missing key keeps its
 * value; `hours: null` returns the field to the venue's hours, and
 * `pin: null` or `dates: null` clears them.
 */
export interface FieldChanges {
  name?: string
  sizes?: FieldSize[]
  pin?: Pin | null
  dates?: { startsOn: string; endsOn: string } | null
  hours?: WeekdayHours[] | null
  windows?: WindowPeriod[] | null
  timedBlackouts?: TimedBlackout[]
  blackouts?: string[]
  photo?: PhotoUpload
}
export function asFieldChanges(raw: unknown, creating: boolean): FieldChanges {
  if (!isRecord(raw)) throw new TypeError('Enter the field details')
  const changes: FieldChanges = {}
  if (raw.name !== undefined || creating)
    changes.name = asName('field name', 100)(raw.name)
  if (raw.sizes !== undefined || creating) {
    if (!Array.isArray(raw.sizes))
      throw new TypeError('Provide the list of game sizes for this field')
    const sizes = new Set(raw.sizes.map(asFieldSizeChoice))
    changes.sizes = FIELD_SIZES.filter(size => sizes.has(size))
  }
  if (raw.pin !== undefined)
    changes.pin = raw.pin === null ? null : asPin(raw.pin)
  if (raw.startsOn !== undefined || raw.endsOn !== undefined) {
    if (raw.startsOn === null && raw.endsOn === null) changes.dates = null
    else {
      const startsOn = asCalendarDate(raw.startsOn)
      const endsOn = asCalendarDate(raw.endsOn)
      if (endsOn < startsOn)
        throw new TypeError('The end date must be on or after the start date')
      changes.dates = { startsOn, endsOn }
    }
  }
  if (raw.hours !== undefined && raw.windows !== undefined)
    throw new TypeError('Choose hours or time windows, not both')
  if (raw.windows !== undefined)
    changes.windows = raw.windows === null ? null : asWindowPeriods(raw.windows)
  if (raw.hours !== undefined)
    changes.hours = raw.hours === null ? null : asWeeklyHours(raw.hours)
  if (raw.timedBlackouts !== undefined)
    changes.timedBlackouts = asTimedBlackouts(raw.timedBlackouts)
  if (raw.blackouts !== undefined)
    changes.blackouts = asBlackouts(raw.blackouts)
  if (raw.photo !== undefined) changes.photo = asPhotoUpload(raw.photo)
  return changes
}

const asNullable = <T>(cleaner: Cleaner<T>): Cleaner<T | null> =>
  asEither(asNull, cleaner)
const asWeekdayHours = asObject({
  weekday: asNumber,
  start: asString,
  end: asString
})

export const asVenueOwner = asObject({
  claimId: asString,
  leagueId: asString,
  name: asString
})
export type VenueOwner = ReturnType<typeof asVenueOwner>

export const asVenueClaim = asObject({
  id: asString,
  leagueId: asString,
  leagueName: asString,
  kind: asLiteral('claim', 'coOwner'),
  status: asLiteral('pending', 'approved', 'rejected', 'left', 'removed'),
  requestedAt: asString,
  approvesAt: asString
})
export type VenueClaim = ReturnType<typeof asVenueClaim>

export const asVenueField = asObject({
  id: asString,
  name: asString,
  sizes: asArray(asFieldSize),
  pin: asNullable(asObject({ latitude: asNumber, longitude: asNumber })),
  startsOn: asNullable(asString),
  endsOn: asNullable(asString),
  /** Null takes the venue's default hours. */
  hours: asNullable(asArray(asWeekdayHours)),
  windows: asEither(asNull, asOptional(asWindowPeriods)),
  blackouts: asArray(asString),
  timedBlackouts: asOptional(asTimedBlackouts, []),
  photoUrl: asNullable(asString),
  photoLargeUrl: asNullable(asString)
})
export type VenueField = ReturnType<typeof asVenueField>

/** One venue in the Field Manager's list; `id` is null for a Google place. */
export const asVenueSummary = asObject({
  id: asNullable(asString),
  placeId: asString,
  name: asString,
  address: asString,
  owners: asArray(asVenueOwner),
  pendingClaim: asBoolean,
  claimed: asBoolean,
  /**
   * Where it sorts: one of the person's leagues owns or is claiming it,
   * another league owns it, or nobody does.
   */
  group: asLiteral('yours', 'claimed', 'unclaimed'),
  /** Claimed or used by one of the leagues the list was asked for. */
  league: asOptional(asBoolean, false),
  /** Kilometres from `near`, when the list was asked for one. */
  distanceKm: asOptional(asNullable(asNumber), null)
})
export type VenueSummary = ReturnType<typeof asVenueSummary>

export const asVenueMap = asObject({
  latitude: asNumber,
  longitude: asNumber,
  googleMapsApiKey: asOptional(asString)
})
export type VenueMap = ReturnType<typeof asVenueMap>

export const asVenueRights = asObject({
  canEdit: asBoolean,
  /**
   * Whether the caller runs the venue: a site administrator, or an admin of
   * a league whose claim counts. A first claimant still waiting may edit it
   * and does not own it. An answer cached before this was sent reads false.
   */
  owns: asOptional(asBoolean, false),
  /** The caller's leagues that may claim it, or ask to co-own it. */
  claimLeagues: asArray(asObject({ id: asString, name: asString })),
  canClaim: asBoolean,
  canRequest: asBoolean,
  /** Why neither is offered, when the caller administers a league. */
  claimBlocked: asOptional(asNullable(asString), null),
  leaveClaimIds: asArray(asString),
  canRemoveOwners: asBoolean,
  decidableClaimIds: asArray(asString)
})
export type VenueRights = ReturnType<typeof asVenueRights>

/**
 * A league's use of a venue it does not own: the venue's live fields it
 * lists for scheduling, in its added fields or its run's chosen fields.
 */
export const asVenueUse = asObject({
  leagueId: asString,
  leagueName: asString,
  fieldIds: asArray(asString)
})
export type VenueUse = ReturnType<typeof asVenueUse>

/** What a league's use of a Google place answers: its venue, and the field used. */
export const asPlaceUse = asObject({ venueId: asString, fieldId: asString })
export type PlaceUse = ReturnType<typeof asPlaceUse>

/** Leagues' uses of a venue, by the league's name. */
export function byLeagueName(uses: readonly VenueUse[]): VenueUse[] {
  return [...uses].sort((a, b) => {
    const byName = a.leagueName.localeCompare(b.leagueName)
    return byName !== 0 ? byName : a.leagueId.localeCompare(b.leagueId)
  })
}

/**
 * The league whose use of a venue a screen shows and writes: the one it was
 * opened from, or, opened from no league, the one chosen among the person's,
 * the first by name until they choose. None for a league that owns the
 * venue, or a person who runs no league that does not.
 */
export function actingUse(
  uses: readonly VenueUse[],
  routeLeagueId: string | undefined,
  chosenLeagueId: string | undefined
): VenueUse | undefined {
  if (routeLeagueId != null)
    return uses.find(use => use.leagueId === routeLeagueId)
  return (
    uses.find(use => use.leagueId === chosenLeagueId) ?? byLeagueName(uses)[0]
  )
}

/** A venue with one league's use of it as answered. */
export function withUse<Venue extends { uses: VenueUse[] }>(
  venue: Venue,
  use: VenueUse
): Venue {
  return {
    ...venue,
    uses: venue.uses.map(item => (item.leagueId === use.leagueId ? use : item))
  }
}

/**
 * Each league's last use answer, kept apart from a screen's record of the
 * venue, which a request read before the use was saved can answer with the
 * old use. Every request that answers the venue is stamped as it goes, and
 * the record it answers takes each use answer that came after it went; a
 * request that went after an answer came read after that use was saved.
 */
export interface KeptUses {
  /** A request that answers the venue goes: its stamp. */
  stamp: () => number
  /** A league's use as a use write answered it. */
  keep: (use: VenueUse) => void
  /** The venue a request stamped `went` answered, every later use laid over. */
  over: <Venue extends { uses: VenueUse[] }>(
    venue: Venue,
    went: number
  ) => Venue
}

/** A screen's kept use answers, none yet. */
export function keptUses(): KeptUses {
  let gone = 0
  const kept = new Map<string, { use: VenueUse; came: number }>()
  return {
    stamp: () => ++gone,
    keep: use => {
      kept.set(use.leagueId, { use, came: gone })
    },
    over: (venue, went) => {
      let next = venue
      for (const { use, came } of kept.values())
        if (went <= came) next = withUse(next, use)
      return next
    }
  }
}

/** The most fields one venue use names, on and off each. */
export const MAX_VENUE_USE_FIELDS = 100

/**
 * What `PUT /leagues/:leagueId/venues/:venueId/use` takes: the venue's
 * fields the league turns on and those it turns off, each at most once and
 * none in both. Every other field of the venue stays as the league has it;
 * neither answers the use as it stands.
 */
export function asVenueUseChoice(raw: unknown): {
  addedFieldIds: string[]
  removedFieldIds: string[]
} {
  if (!isRecord(raw)) throw new TypeError('Choose the venue’s fields to use')
  const list = (value: unknown): string[] => {
    if (value === undefined) return []
    if (
      !Array.isArray(value) ||
      value.some(id => typeof id !== 'string' || id === '')
    )
      throw new TypeError('Choose the venue’s fields to use')
    if (value.length > MAX_VENUE_USE_FIELDS)
      throw new TypeError(
        `Choose at most ${MAX_VENUE_USE_FIELDS} fields of the venue`
      )
    return [...new Set(value as string[])]
  }
  const addedFieldIds = list(raw.addedFieldIds)
  const removedFieldIds = list(raw.removedFieldIds)
  if (addedFieldIds.some(id => removedFieldIds.includes(id)))
    throw new TypeError('Turn each field on or off, not both')
  return { addedFieldIds, removedFieldIds }
}

export const asVenueDetail = asObject({
  id: asNullable(asString),
  placeId: asString,
  name: asString,
  address: asString,
  timezone: asNullable(asString),
  sizeSwitchMinutes: asNumber,
  defaultHours: asArray(asWeekdayHours),
  defaultWindows: asOptional(asWindowPeriods),
  defaultBlackouts: asArray(asString),
  defaultTimedBlackouts: asOptional(asTimedBlackouts, []),
  photoUrl: asNullable(asString),
  photoLargeUrl: asNullable(asString),
  owners: asArray(asVenueOwner),
  claims: asArray(asVenueClaim),
  fields: asArray(asVenueField),
  rights: asVenueRights,
  map: asVenueMap,
  /**
   * For each league the caller administers that does not own the venue, by
   * name, its use of the venue's fields. An answer from before it was sent
   * reads none.
   */
  uses: asOptional(asArray(asVenueUse), [])
})
export type VenueDetail = ReturnType<typeof asVenueDetail>
