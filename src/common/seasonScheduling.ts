import {
  asArray,
  asBoolean,
  asNumber,
  asObject,
  asOptional,
  asString,
  type Cleaner
} from 'cleaners'

import { asLiteral } from './asLiteral'
import { asTimedBlackouts, type TimedBlackout } from './blackouts'
import { daysBetween } from './calendarDates'
import { addDays, type WindowPeriod } from './fieldAvailability'
import { asCalendarDate, isRecord } from './groupCreation'
import { asBlackouts, asFieldSize, type FieldSize, sizesLabel } from './venues'
import { asWindowPeriods } from './windowPeriods'

/** Whether a team may play twice in a day. */
export const DOUBLEHEADERS = ['never', 'ifNecessary', 'allowed'] as const
export type Doubleheaders = (typeof DOUBLEHEADERS)[number]
export const asDoubleheaders = asLiteral(...DOUBLEHEADERS)

export function doubleheadersLabel(value: Doubleheaders): string {
  return value === 'never'
    ? 'Never'
    : value === 'ifNecessary'
      ? 'Only if necessary'
      : 'Allowed'
}

export const GAME_WEEK_PARTS = ['weekend', 'weekdays'] as const
export type GameWeekPart = (typeof GAME_WEEK_PARTS)[number]
export const asGameWeekPart = asLiteral(...GAME_WEEK_PARTS)

/** Games and the gaps between them start and run in 5-minute steps. */
export const MINUTE_STEP = 5
export const GAME_MINUTES = { min: 30, max: 600 } as const
export const BUFFER_MINUTES = { min: 0, max: 240 } as const
export const MAX_GAMES = 200
export { MAX_WINDOW_PERIODS, asWindowPeriods } from './windowPeriods'

/** What a season's schedule is built from. */
export interface ScheduleSettings {
  fieldIds?: string[]
  fieldSize: FieldSize
  gameMinutes: number
  /** The time kept free on a field between one game and the next. */
  bufferMinutes: number
  /** Regular-season games each participant plays. */
  regularGames: number
  /** Exhibition games each participant plays. */
  exhibitionGames: number
  doubleheaders: Doubleheaders
  /** Maximum games per team across each portion of a Monday–Sunday week. */
  maxGamesOnWeekdays?: number
  maxGamesOnWeekend?: number
  preferGameOn?: GameWeekPart
  startsOn: string
  endsOn: string
  blackouts: string[]
  timedBlackouts?: TimedBlackout[]
  /**
   * The weekly game windows, each period in force from its `from` date
   * through its `until`, or until the next period or the season's end.
   */
  windows: WindowPeriod[]
}

function asSteppedMinutes(
  what: string,
  range: { min: number; max: number }
): Cleaner<number> {
  return raw => {
    if (
      typeof raw !== 'number' ||
      !Number.isInteger(raw) ||
      raw < range.min ||
      raw > range.max ||
      raw % MINUTE_STEP !== 0
    )
      throw new TypeError(
        `Choose ${what} from ${range.min} to ${range.max} minutes, in ${MINUTE_STEP}-minute steps`
      )
    return raw
  }
}

function asGameCount(what: string): Cleaner<number> {
  return raw => {
    if (
      typeof raw !== 'number' ||
      !Number.isInteger(raw) ||
      raw < 0 ||
      raw > MAX_GAMES
    )
      throw new TypeError(`Choose ${what} from 0 to ${MAX_GAMES}`)
    return raw
  }
}

/**
 * The periods with one more starting on `date`, a copy of the weekly hours
 * of the period before it. A date inside a dated period splits it: that
 * period ends the day before, and the new one ends where it did. Otherwise
 * the new period has no end date. A date no period comes before starts
 * with no hours.
 */
export function addWindowPeriod(
  windows: readonly WindowPeriod[],
  date: string
): WindowPeriod[] {
  const before = [...windows].reverse().find(period => period.from < date)
  const hours = (before?.hours ?? []).map(day => ({ ...day }))
  const until = before?.until
  const splits = until != null && until >= date
  const added: WindowPeriod = splits
    ? { from: date, until, hours }
    : { from: date, hours }
  return [
    ...windows.map(period =>
      splits && period === before
        ? { ...period, until: addDays(date, -1) }
        : period
    ),
    added
  ].sort((a, b) => a.from.localeCompare(b.from))
}

/**
 * Another season's window periods, moved to this season: every date shifts
 * by the days between the two seasons' starts, so each period keeps its
 * place in the season, its length and its gaps. Periods that would start
 * after this season ends are dropped, and an end past it ends with it. The
 * weekly hours are kept as they are. Empty when no period is left.
 */
export function copyWindowPeriods(
  source: Pick<ScheduleSettings, 'startsOn' | 'windows'>,
  target: Pick<ScheduleSettings, 'startsOn' | 'endsOn'>
): WindowPeriod[] {
  const shift = daysBetween(source.startsOn, target.startsOn)
  return source.windows.flatMap((period): WindowPeriod[] => {
    const from = addDays(period.from, shift)
    if (from > target.endsOn) return []
    const hours = period.hours.map(day => ({ ...day }))
    if (period.until == null) return [{ from, hours }]
    const until = addDays(period.until, shift)
    return [
      { from, until: until > target.endsOn ? target.endsOn : until, hours }
    ]
  })
}

/**
 * A season's time windows, each with an end date. Every window a season
 * schedules in has one. Windows without, saved before that or sent by an
 * older client with the season's dates around them, mean what they always
 * did: each ends when the next starts, and all of them lie within the
 * dates, so they are cut to them.
 */
export function boundedSeasonWindows(
  windows: readonly WindowPeriod[],
  startsOn: string,
  endsOn: string
): WindowPeriod[] {
  if (windows.every(period => period.until != null)) return [...windows]
  const sorted = [...windows].sort((a, b) => a.from.localeCompare(b.from))
  return sorted.flatMap((period, index): WindowPeriod[] => {
    const next = sorted[index + 1]
    const end = period.until ?? (next == null ? endsOn : addDays(next.from, -1))
    const from = period.from < startsOn ? startsOn : period.from
    const until = end > endsOn ? endsOn : end
    return from > until ? [] : [{ ...period, from, until }]
  })
}

/**
 * The dates a season schedules in: its first window's start to its last
 * window's end; null with no windows.
 */
export function windowRange(
  windows: readonly WindowPeriod[]
): { startsOn: string; endsOn: string } | null {
  if (windows.length === 0) return null
  let startsOn = windows[0].from
  let endsOn = windows[0].until ?? windows[0].from
  for (const period of windows) {
    if (period.from < startsOn) startsOn = period.from
    const end = period.until ?? period.from
    if (end > endsOn) endsOn = end
  }
  return { startsOn, endsOn }
}

/** A whole set of settings, as a season admin saves it. */
export function asScheduleSettings(raw: unknown): ScheduleSettings {
  if (!isRecord(raw)) throw new TypeError('Choose the schedule settings')
  const startsOn = asCalendarDate(raw.startsOn)
  const endsOn = asCalendarDate(raw.endsOn)
  if (endsOn < startsOn)
    throw new TypeError('The last day must be on or after the first')
  return {
    ...(raw.fieldIds === undefined
      ? {}
      : { fieldIds: asIdList('fields', MAX_SETUP_FIELDS)(raw.fieldIds) }),
    fieldSize: asFieldSizeOf(raw.fieldSize),
    gameMinutes: asSteppedMinutes(
      'a game length',
      GAME_MINUTES
    )(raw.gameMinutes),
    bufferMinutes: asSteppedMinutes(
      'the time between games',
      BUFFER_MINUTES
    )(raw.bufferMinutes),
    regularGames: asGameCount('the regular-season games')(raw.regularGames),
    exhibitionGames: asGameCount('the exhibition games')(raw.exhibitionGames),
    doubleheaders: asDoubleheadersOf(raw.doubleheaders),
    maxGamesOnWeekdays: asGameCount('the weekday maximum')(
      raw.maxGamesOnWeekdays === undefined ? 1 : raw.maxGamesOnWeekdays
    ),
    maxGamesOnWeekend: asGameCount('the weekend maximum')(
      raw.maxGamesOnWeekend === undefined ? 1 : raw.maxGamesOnWeekend
    ),
    preferGameOn: asGameWeekPart(
      raw.preferGameOn === undefined ? 'weekend' : raw.preferGameOn
    ),
    startsOn,
    endsOn,
    blackouts: asBlackouts(raw.blackouts ?? []),
    ...(raw.timedBlackouts === undefined
      ? {}
      : { timedBlackouts: asTimedBlackouts(raw.timedBlackouts) }),
    windows: asWindowPeriods(raw.windows ?? [])
  }
}

function asFieldSizeOf(raw: unknown): FieldSize {
  try {
    return asFieldSize(raw)
  } catch {
    throw new TypeError('Choose a field size')
  }
}

function asDoubleheadersOf(raw: unknown): Doubleheaders {
  try {
    return asDoubleheaders(raw)
  } catch {
    throw new TypeError('Choose whether teams may play doubleheaders')
  }
}

/**
 * The settings of a season nobody has set up yet: its own dates, or its
 * year's when it has none, 120-minute games with 15 minutes between, no
 * games, doubleheaders only if necessary, and no windows.
 */
export function defaultScheduleSettings(season: {
  startsOn: string | null
  endsOn: string | null
  year: number
}): ScheduleSettings {
  return {
    fieldIds: [],
    fieldSize: '60/90',
    gameMinutes: 120,
    bufferMinutes: 15,
    regularGames: 0,
    exhibitionGames: 0,
    doubleheaders: 'ifNecessary',
    maxGamesOnWeekdays: 1,
    maxGamesOnWeekend: 1,
    preferGameOn: 'weekend',
    startsOn: season.startsOn ?? `${season.year}-01-01`,
    endsOn: season.endsOn ?? `${season.year}-12-31`,
    blackouts: [],
    timedBlackouts: [],
    windows: []
  }
}

const asWirePeriodFields = asObject({
  from: asString,
  until: asOptional(asString),
  hours: asArray(
    asObject({ weekday: asNumber, start: asString, end: asString })
  )
})

/** A period as the server sends it, with its end date only when it has one. */
function asWirePeriod(raw: unknown): WindowPeriod {
  const { until, ...period } = asWirePeriodFields(raw)
  return until == null ? period : { ...period, until }
}

const asWireSettings: Cleaner<ScheduleSettings> = asObject({
  fieldIds: asOptional(asArray(asString), []),
  fieldSize: asFieldSize,
  gameMinutes: asNumber,
  bufferMinutes: asNumber,
  regularGames: asNumber,
  exhibitionGames: asNumber,
  doubleheaders: asDoubleheaders,
  maxGamesOnWeekdays: asOptional(asNumber, 1),
  maxGamesOnWeekend: asOptional(asNumber, 1),
  preferGameOn: asOptional(asGameWeekPart, 'weekend'),
  startsOn: asString,
  endsOn: asString,
  blackouts: asArray(asString),
  timedBlackouts: asOptional(asTimedBlackouts, []),
  windows: asArray(asWirePeriod)
})

/** A season's settings as the server sends them. */
export const asSeasonScheduleSettings = asObject({
  seasonId: asString,
  /** False while the season still reads as defaults. */
  saved: asBoolean,
  settings: asWireSettings
})
export type SeasonScheduleSettings = ReturnType<typeof asSeasonScheduleSettings>

/** Older setups omit a stamp; a season with no recorded change or send has null. */
function asScheduleStamp(raw: unknown): string | null | undefined {
  return raw === undefined ? undefined : asNullableString(raw)
}

/** One of the league's seasons, as the setup lists them. */
const asWireSetupSeason = asObject({
  changedAt: asScheduleStamp,
  sentAt: asScheduleStamp,
  id: asString,
  name: asString,
  year: asNumber,
  timezone: asString,
  /** The teams the scheduler gives games: the unflagged participants. */
  participants: asNumber,
  exhibitionTeams: asNumber,
  /** The season's teams the scheduler schedules, by name. */
  teams: asArray(
    asObject({ id: asString, name: asString, exhibition: asBoolean })
  ),
  saved: asBoolean,
  settings: asWireSettings,
  /**
   * The season's own first and last days, or its year's, which bound game
   * windows copied into it. Its settings' dates are the range its windows
   * cover.
   */
  seasonDates: asOptional(asObject({ startsOn: asString, endsOn: asString }))
})
export type SetupSeason = Omit<
  ReturnType<typeof asWireSetupSeason>,
  'seasonDates' | 'changedAt' | 'sentAt'
> & {
  changedAt?: string | null
  sentAt?: string | null
  seasonDates?: { startsOn: string; endsOn: string }
}

/** Keep missing fields absent on setup responses from older servers. */
export function asSetupSeason(raw: unknown): SetupSeason {
  const { seasonDates, changedAt, sentAt, ...season } = asWireSetupSeason(raw)
  return {
    ...season,
    ...(seasonDates == null ? {} : { seasonDates }),
    ...(changedAt === undefined ? {} : { changedAt }),
    ...(sentAt === undefined ? {} : { sentAt })
  }
}

/** A field in the registry the run may use, and whose venue it is. */
export const asSetupField = asObject({
  id: asString,
  name: asString,
  venueId: asString,
  venueName: asString,
  sizes: asArray(asFieldSize),
  /** The field's own dates; both or neither. */
  startsOn: asNullableString,
  endsOn: asNullableString,
  deleted: asBoolean,
  /** True when this league is among the venue's owners. */
  ours: asBoolean,
  /** The leagues whose claims on the venue count, by name; empty if none. */
  ownerNames: asArray(asString)
})
export type SetupField = ReturnType<typeof asSetupField>

function asNullableString(raw: unknown): string | null {
  if (raw === null) return null
  return asString(raw)
}

/** A league's Auto-Scheduler setup: the seasons and fields of its next run. */
export const asScheduleSetup = asObject({
  avoidHeadCoachConflicts: asOptional(asBoolean, true),
  leagueId: asString,
  seasonIds: asArray(asString),
  fieldIds: asArray(asString),
  /**
   * The fields added from other venues, which stay listed, chosen or not,
   * until they are removed; none deleted.
   */
  addedFieldIds: asOptional(asArray(asString), []),
  /** Every season of the league, chosen or not. */
  seasons: asArray(asSetupSeason),
  /**
   * The fields of the league's venues, every added field and any other
   * field chosen.
   */
  fields: asArray(asSetupField)
})
export type ScheduleSetup = Omit<
  ReturnType<typeof asScheduleSetup>,
  'avoidHeadCoachConflicts' | 'seasons'
> & { avoidHeadCoachConflicts?: boolean; seasons: SetupSeason[] }

function asIdList(what: string, max: number): Cleaner<string[]> {
  return raw => {
    if (
      !Array.isArray(raw) ||
      raw.length > max ||
      raw.some(id => typeof id !== 'string' || id === '')
    )
      throw new TypeError(`Choose at most ${max} ${what}`)
    return [...new Set(raw as string[])]
  }
}

export const MAX_SETUP_SEASONS = 20
export const MAX_SETUP_FIELDS = 100

/** The seasons and fields a league admin chooses for the next run. */
/**
 * The seasons and fields chosen for a run, and, when it is sent, the whole
 * list of fields added from other venues; left out, that list is kept.
 */
export type ScheduleSetupChoice =
  | {
      avoidHeadCoachConflicts?: boolean
      seasonIds: string[]
      fieldIds: string[]
      addedFieldIds?: string[]
      /**
       * Added fields to take off the list. Given, `addedFieldIds` only adds
       * to the list; left out, it replaces the list, as older clients send it.
       */
      removedFieldIds?: string[]
    }
  | {
      avoidHeadCoachConflicts: boolean
      seasonIds?: never
      fieldIds?: never
      addedFieldIds?: never
      removedFieldIds?: never
    }

export function asScheduleSetupChoice(raw: unknown): ScheduleSetupChoice {
  if (!isRecord(raw)) throw new TypeError('Choose seasons and fields')
  if (
    raw.seasonIds === undefined &&
    raw.fieldIds === undefined &&
    raw.addedFieldIds === undefined &&
    raw.removedFieldIds === undefined &&
    raw.avoidHeadCoachConflicts !== undefined
  )
    return { avoidHeadCoachConflicts: asBoolean(raw.avoidHeadCoachConflicts) }
  const choice: ScheduleSetupChoice = {
    seasonIds: asIdList('seasons', MAX_SETUP_SEASONS)(raw.seasonIds),
    fieldIds: asIdList('fields', MAX_SETUP_FIELDS)(raw.fieldIds)
  }
  if (raw.avoidHeadCoachConflicts !== undefined)
    choice.avoidHeadCoachConflicts = asBoolean(raw.avoidHeadCoachConflicts)
  if (raw.addedFieldIds != null)
    choice.addedFieldIds = asIdList(
      'added fields',
      MAX_SETUP_FIELDS
    )(raw.addedFieldIds)
  if (raw.removedFieldIds != null)
    choice.removedFieldIds = asIdList(
      'removed fields',
      MAX_SETUP_FIELDS
    )(raw.removedFieldIds)
  return choice
}

/** The fields any of the seasons selected, in the setup's order. */
export function selectedFields<F extends { id: string }>(
  fields: readonly F[],
  seasons: ReadonlyArray<{ settings: { fieldIds?: string[] } }>
): F[] {
  return fields.filter(field =>
    seasons.some(
      season => season.settings.fieldIds?.includes(field.id) === true
    )
  )
}

/** The setup's chosen fields that still exist, as the server accepts them. */
export function liveFieldIds(setup: ScheduleSetup): string[] {
  return setup.fieldIds.filter(id =>
    setup.fields.some(field => field.id === id && !field.deleted)
  )
}

/**
 * A run field's detail: its sizes, and, for a field of a venue the league
 * doesn't own, the venue and who owns it.
 */
export function setupFieldDetail(field: SetupField): string {
  if (field.deleted) return 'Deleted. Uncheck it to leave it out.'
  const sizes = sizesLabel(field.sizes)
  if (field.ours) return sizes
  const owners =
    field.ownerNames.length === 0
      ? 'unclaimed'
      : `claimed by ${field.ownerNames.join(', ')}`
  return `${sizes} · ${field.venueName} · ${owners}`
}
