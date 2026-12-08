import {
  asArray,
  asBoolean,
  asEither,
  asNull,
  asNumber,
  asObject,
  asString,
  type Cleaner
} from 'cleaners'

import { asAccountName } from './accountSettings'
import { asDivisionPairs, type DivisionPair } from './gameRules/pairs'
import { asStoredGameRules, type StoredGameRules } from './gameRules/stored'
import { asCalendarDate, isRecord } from './groupCreation'
import {
  asServedGameRules,
  checkDivisionPairs,
  checkStoredGameRules
} from './servedGameRules'

/**
 * A season (`szn_`) belongs to a league and groups the league's divisions
 * (`135thinSeasons`). It holds the dates its divisions take unless one
 * overrides them. These read the season routes' bodies and answers, on the
 * server and in the app alike.
 */

const asNullable = <T>(cleaner: Cleaner<T>): Cleaner<T | null> =>
  asEither(asNull, cleaner)

/** The season a division is in, as every division payload names it. */
export const asSeasonRef = asObject({ id: asString, name: asString })
export type SeasonRef = ReturnType<typeof asSeasonRef>

/** One division of a season, in the season's order. */
export const asSeasonDivision = asObject({
  id: asString,
  name: asString,
  /** Its own picture, signed; null for none. */
  logoUrl: asNullable(asString),
  /** Its league's picture, signed, which it is drawn with when it has none. */
  leaguePictureUrl: asNullable(asString),
  /** The teams active in it. */
  teams: asNumber
})
export type SeasonDivision = ReturnType<typeof asSeasonDivision>

/** A season as the league's list shows it: its dates and its divisions. */
export const asSeasonSummary = asObject({
  id: asString,
  name: asString,
  startsOn: asString,
  endsOn: asString,
  timezone: asString,
  leagueId: asString,
  divisions: asArray(asSeasonDivision)
})
export type SeasonSummary = ReturnType<typeof asSeasonSummary>

/**
 * A page of a league's seasons (`GET /seasons?league=`), newest-ending first;
 * `more` when seasons remain after it.
 */
export const asSeasonPage = asObject({
  seasons: asArray(asSeasonSummary),
  more: asBoolean
})
export type SeasonPage = ReturnType<typeof asSeasonPage>

/**
 * One season (`GET /seasons/:seasonId`, and every season write's answer), with
 * its league and whether the reader may manage it.
 */
const cleanSeasonDetail = asObject({
  ...asSeasonSummary.shape,
  league: asObject({
    id: asString,
    name: asString,
    logoUrl: asNullable(asString)
  }),
  canManage: asBoolean,
  /**
   * The Game Rules the season stores itself, for its administrators only:
   * null is none set here, so it follows its league's.
   */
  gameRules: (raw: unknown): StoredGameRules | null | undefined =>
    raw === undefined
      ? undefined
      : raw === null
        ? null
        : asStoredGameRules(raw),
  /**
   * The rules for games between two of its divisions, for its administrators
   * only: a pair is kept and served only while both its divisions are in
   * the season. Null is none.
   */
  divisionPairs: (raw: unknown): DivisionPair[] | null | undefined =>
    raw === undefined ? undefined : raw === null ? null : asDivisionPairs(raw),
  /**
   * The Game Rules the season resolves to (its league's, then its own), with
   * where each switch came from. Left out when the answer carries none, or
   * none this app can read.
   */
  resolvedGameRules: asServedGameRules
})
export type SeasonDetail = ReturnType<typeof cleanSeasonDetail>

/** A season's detail; a rules field the answer does not carry is left out. */
export function asSeasonDetail(raw: unknown): SeasonDetail {
  const detail = cleanSeasonDetail(raw)
  if (detail.gameRules === undefined) delete detail.gameRules
  if (detail.divisionPairs === undefined) delete detail.divisionPairs
  if (detail.resolvedGameRules === undefined) delete detail.resolvedGameRules
  return detail
}

/** The body of `POST /seasons`. */
export interface CreateSeason {
  leagueId: string
  name: string
  startsOn: string
  endsOn: string
  timezone: string
}

/** The body of `PUT /seasons/:seasonId`: only what changes. */
export interface UpdateSeason {
  name?: string
  startsOn?: string
  endsOn?: string
  timezone?: string
  /** The season's own preset and overrides; null clears them. */
  gameRules?: StoredGameRules | null
  /** Every division pair the season keeps, replacing the stored ones; null clears them. */
  divisionPairs?: DivisionPair[] | null
}

function asTimezone(raw: unknown): string {
  if (typeof raw !== 'string') throw new TypeError('Choose a timezone')
  try {
    new Intl.DateTimeFormat('en', { timeZone: raw }).format()
  } catch {
    throw new TypeError('Choose a valid timezone')
  }
  return raw
}

function asSeasonDate(raw: unknown): string {
  if (raw == null) throw new TypeError('A season needs a start and an end')
  return asCalendarDate(raw)
}

function checkDateOrder(startsOn?: string, endsOn?: string): void {
  if (startsOn != null && endsOn != null && endsOn < startsOn)
    throw new TypeError('End date must not precede start date')
}

export function asCreateSeason(raw: unknown): CreateSeason {
  if (!isRecord(raw)) throw new TypeError('Enter the season details')
  const { leagueId } = raw
  if (typeof leagueId !== 'string' || leagueId === '' || leagueId.length > 100)
    throw new TypeError('Choose a league')
  const season: CreateSeason = {
    leagueId,
    name: asAccountName(raw.name),
    startsOn: asSeasonDate(raw.startsOn),
    endsOn: asSeasonDate(raw.endsOn),
    timezone: asTimezone(raw.timezone)
  }
  checkDateOrder(season.startsOn, season.endsOn)
  return season
}

/**
 * The fields of a season edit that are present. A date sent alone is checked
 * against the stored other one by the route.
 */
export function asUpdateSeason(raw: unknown): UpdateSeason {
  if (!isRecord(raw)) throw new TypeError('Enter the season details')
  const fields: UpdateSeason = {}
  if (raw.name !== undefined) fields.name = asAccountName(raw.name)
  if (raw.startsOn !== undefined) fields.startsOn = asSeasonDate(raw.startsOn)
  if (raw.endsOn !== undefined) fields.endsOn = asSeasonDate(raw.endsOn)
  checkDateOrder(fields.startsOn, fields.endsOn)
  if (raw.timezone !== undefined) fields.timezone = asTimezone(raw.timezone)
  if (raw.gameRules !== undefined) {
    // A season's preset and overrides, strictly: a bad preset, switch or
    // value, or a game's choices, is refused. Null, or neither, clears them.
    const stored =
      raw.gameRules === null ? null : checkStoredGameRules(raw.gameRules)
    fields.gameRules =
      stored == null || Object.keys(stored).length === 0 ? null : stored
  }
  // Strictly too; a pair naming a division outside the season is the
  // route's to drop (`seasonPairs`), not a bad value.
  if (raw.divisionPairs !== undefined)
    fields.divisionPairs =
      raw.divisionPairs === null ? null : checkDivisionPairs(raw.divisionPairs)
  return fields
}
