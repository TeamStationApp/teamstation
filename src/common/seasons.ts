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

import { asAccountName } from './accountSettings'
import { asDivisionPairs, type DivisionPair } from './gameRules/pairs'
import { asStoredGameRules, type StoredGameRules } from './gameRules/stored'
import {
  asCalendarDate,
  asRetryKey,
  asTimezone,
  isRecord
} from './groupCreation'
import {
  asServedGameRules,
  checkDivisionPairs,
  checkStoredGameRules
} from './servedGameRules'
import { asUserId } from './userId'

/**
 * A season (`szn_`) belongs to a league and groups the league's divisions
 * (`157thinSeasons`). It holds the dates its divisions take unless one
 * overrides them. These read the season routes' bodies and answers, on the
 * server and in the app alike.
 */

const asNullable = <T>(cleaner: Cleaner<T>): Cleaner<T | null> =>
  asEither(asNull, cleaner)

/** The season a division is in, as every division payload names it. */
export const asSeasonRef = asObject({ id: asString, name: asString })
export type SeasonRef = ReturnType<typeof asSeasonRef>

/**
 * A division's season, as the labels that put the two together name it:
 * Home's second line, the League page's team chips, search's associations
 * line. A season named as its division, as every season the migration and a
 * league's own default make is, adds nothing to the division's name, so it is
 * left out.
 */
export function seasonBeside(
  divisionName: string,
  season: SeasonRef | null | undefined
): string | undefined {
  return season == null || season.name === divisionName
    ? undefined
    : season.name
}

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

/** The most seasons one page of `GET /seasons` holds. */
export const MOST_SEASONS = 50

/** What reads a page of a league's seasons: the client's `seasons`. */
export interface SeasonReader {
  seasons: (
    leagueId: string,
    page: { limit: number; offset: number }
  ) => Promise<SeasonPage>
}

/** Every season of the league, newest-ending first, a full page at a time. */
export async function readEverySeason(
  reader: SeasonReader,
  leagueId: string
): Promise<SeasonSummary[]> {
  const seasons: SeasonSummary[] = []
  for (;;) {
    const page = await reader.seasons(leagueId, {
      limit: MOST_SEASONS,
      offset: seasons.length
    })
    seasons.push(...page.seasons)
    if (!page.more || page.seasons.length === 0) return seasons
  }
}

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
  /** Whether the reader may open its assessments, and its drafts. */
  canOpenAssessments: asOptional(asBoolean),
  canOpenDrafts: asOptional(asBoolean),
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

/** A season's player, as its administrators' list shows them. */
export const asSeasonPlayer = asObject({
  userId: asString,
  /** As the reader may read it. */
  name: asString,
  avatarUrl: asNullable(asString),
  /** The season's teams they play on, by name; empty for none. */
  teams: asArray(
    asObject({ id: asString, name: asString, division: asString })
  ),
  /** Whether they were added straight to the season, on a team or not. */
  added: asBoolean
})
export type SeasonPlayer = ReturnType<typeof asSeasonPlayer>

/** The line under a season player's name: their teams in it, or that they have none. */
export function seasonTeamsLine(teams: SeasonPlayer['teams']): string {
  return teams.length === 0
    ? 'Not on a team'
    : teams.map(team => `${team.name} · ${team.division}`).join(', ')
}

/**
 * A page of a season's players by name (`GET /seasons/:seasonId/players`).
 * It has the shape of every page, and reads forward alone. A page of a search
 * may hold nobody and still have a `nextCursor`: the search goes on there.
 */
export const asSeasonPlayerPage = asObject({
  items: asArray(asSeasonPlayer),
  nextCursor: asNullable(asString),
  prevCursor: asNull,
  anchorId: asNull,
  counts: asNull,
  /** Everybody in the season: on the first page of the whole list only. */
  total: asOptional(asNumber)
})
export type SeasonPlayerPage = ReturnType<typeof asSeasonPlayerPage>

/**
 * Whom to add from a season to one of its assessments or drafts: these
 * players, or everybody it offers at that moment but these.
 */
export type SeasonPlayerChoice =
  { playerIds: string[] } | { all: true; exceptIds: string[] }

/** The body of `POST /seasons/:seasonId/players`: the person's user id. */
export function asAddSeasonPlayer(raw: unknown): { userId: string } {
  if (!isRecord(raw)) throw new TypeError('Choose a player')
  return { userId: asUserId(raw.userId) }
}

/** The body of `POST /seasons`. */
export interface CreateSeason {
  leagueId: string
  name: string
  startsOn: string
  endsOn: string
  timezone: string
  /** Sent again with the same details, the create answers as it first did. */
  idempotencyKey: string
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
    timezone: asTimezone(raw.timezone),
    idempotencyKey: asRetryKey(raw.idempotencyKey)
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
