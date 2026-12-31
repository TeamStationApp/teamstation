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
import { asFieldRanks, type FieldRanks } from './autoScheduler/fieldRanks'
import { asTimedBlackouts, type TimedBlackout } from './blackouts'
import { daysBetween } from './calendarDates'
import { addDays, type WindowPeriod } from './fieldAvailability'
import { asCalendarDate, isRecord } from './groupCreation'
import { isSeasonId } from './seasons'
import { TEAM_TINTS } from './teamTints'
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

/** What a division's schedule is built from. */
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
   * through its `until`, or until the next period or the division's end.
   */
  windows: WindowPeriod[]
  /**
   * The division's priority on each field for games, by field id; a field
   * left out has 1. A save without them keeps the stored ones.
   */
  fieldRanks?: FieldRanks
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
 * Another division's window periods, moved to this division: every date shifts
 * by the days between the two divisions' starts, so each period keeps its
 * place in the division, its length and its gaps. Periods that would start
 * after this division ends are dropped, and an end past it ends with it. The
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
 * A division's time windows, each with an end date. Every window a division
 * schedules in has one. Windows without, saved before that or sent by an
 * older client with the division's dates around them, mean what they always
 * did: each ends when the next starts, and all of them lie within the
 * dates, so they are cut to them.
 */
export function boundedDivisionWindows(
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
 * The dates a division schedules in: its first window's start to its last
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

/** A whole set of settings, as a division admin saves it. */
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
    windows: asWindowPeriods(raw.windows ?? []),
    ...(raw.fieldRanks === undefined
      ? {}
      : { fieldRanks: asFieldRanks(raw.fieldRanks) })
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
 * The settings of a division nobody has set up yet: its own dates, or its
 * year's when it has none, 46/60 fields, 120-minute games with 15 minutes
 * between, no games, doubleheaders only if necessary, and no windows.
 */
export function defaultScheduleSettings(division: {
  startsOn: string | null
  endsOn: string | null
  year: number
}): ScheduleSettings {
  return {
    fieldIds: [],
    fieldSize: '46/60',
    gameMinutes: 120,
    bufferMinutes: 15,
    regularGames: 0,
    exhibitionGames: 0,
    doubleheaders: 'ifNecessary',
    maxGamesOnWeekdays: 1,
    maxGamesOnWeekend: 1,
    preferGameOn: 'weekend',
    startsOn: division.startsOn ?? `${division.year}-01-01`,
    endsOn: division.endsOn ?? `${division.year}-12-31`,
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
  windows: asArray(asWirePeriod),
  fieldRanks: asOptional(asFieldRanks, () => ({}))
})

/** A division's settings as the server sends them. */
export const asDivisionScheduleSettings = asObject({
  divisionId: asString,
  /** False while the division still reads as defaults. */
  saved: asBoolean,
  settings: asWireSettings
})
export type DivisionScheduleSettings = ReturnType<
  typeof asDivisionScheduleSettings
>

/** Older setups omit a stamp; a division with no recorded change or send has null. */
function asScheduleStamp(raw: unknown): string | null | undefined {
  return raw === undefined ? undefined : asNullableString(raw)
}

function asSeasonStamp(raw: unknown): string | null | undefined {
  return raw === undefined ? undefined : asNullableString(raw)
}

/** One of the league's divisions, as the setup lists them. */
const asWireSetupDivision = asObject({
  changedAt: asScheduleStamp,
  sentAt: asScheduleStamp,
  id: asString,
  name: asString,
  /** The league's season it is in; null for none. Absent from older servers. */
  seasonId: asSeasonStamp,
  year: asNumber,
  timezone: asString,
  /** The teams the scheduler gives games: every active team, flagged or not. */
  participants: asNumber,
  /** The division's teams the scheduler schedules, by name. */
  teams: asArray(asObject({ id: asString, name: asString })),
  saved: asBoolean,
  settings: asWireSettings,
  /**
   * The fields it practises on, its priority on each, and whether it has
   * practices to schedule (`hasPracticeDates`), which an older server leaves
   * out.
   */
  practices: asOptional(
    asObject({
      fieldIds: asArray(asString),
      fieldRanks: asFieldRanks,
      scheduled: asOptional(asBoolean)
    }),
    () => ({ fieldIds: [], fieldRanks: {}, scheduled: undefined })
  ),
  /**
   * The division's own first and last days, or its year's, which bound game
   * windows copied into it. Its settings' dates are the range its windows
   * cover.
   */
  divisionDates: asOptional(asObject({ startsOn: asString, endsOn: asString }))
})
export type SetupDivision = Omit<
  ReturnType<typeof asWireSetupDivision>,
  'divisionDates' | 'changedAt' | 'sentAt' | 'practices' | 'seasonId'
> & {
  seasonId?: string | null
  practices?: {
    fieldIds: string[]
    fieldRanks: FieldRanks
    scheduled?: boolean
  }
  changedAt?: string | null
  sentAt?: string | null
  divisionDates?: { startsOn: string; endsOn: string }
}

/** Keep missing fields absent on setup responses from older servers. */
export function asSetupDivision(raw: unknown): SetupDivision {
  const { divisionDates, changedAt, sentAt, seasonId, practices, ...division } =
    asWireSetupDivision(raw)
  const { scheduled, ...practice } = practices
  return {
    ...division,
    practices: {
      ...practice,
      ...(scheduled === undefined ? {} : { scheduled })
    },
    ...(seasonId === undefined ? {} : { seasonId }),
    ...(divisionDates == null ? {} : { divisionDates }),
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
  ownerNames: asArray(asString),
  /**
   * True while the field is its venue's only live field and still named
   * Main field, so the venue's name alone names it. False when absent.
   */
  byVenue: asOptional(asBoolean, false)
})
export type SetupField = ReturnType<typeof asSetupField>

function asNullableString(raw: unknown): string | null {
  if (raw === null) return null
  return asString(raw)
}

export const MAX_SETUP_DIVISIONS = 20

/** The most leagues one run schedules, the league that opened it included. */
export const MAX_RUN_LEAGUES = 8
/** The most division groups one run has. */
export const MAX_CROSS_GROUPS = 32
export const INTERLEAGUE_GAMES = { min: 0, max: 40 } as const
const GROUP_NAME_MAX = 60

/** Divisions scheduled against one another, of one league or of several. */
export interface CrossGroup {
  id: string
  name: string
  /** One of `TEAM_TINTS`. */
  tint: string
  divisionIds: string[]
  /**
   * How many of each team's games are against the group's other divisions, for
   * each of `divisionIds` by its id.
   */
  interleagueGames: Record<string, number>
  /** Whether those games are exhibitions. */
  exhibition: boolean
}

/** One number of interleague games for each of these divisions. */
export function evenInterleagueGames(
  divisionIds: readonly string[],
  games: number
): Record<string, number> {
  return Object.fromEntries(divisionIds.map(id => [id, games]))
}

/** A group with those of its divisions `keeps` names, and their numbers. */
export function keepGroupDivisions<
  T extends Pick<CrossGroup, 'divisionIds' | 'interleagueGames'>
>(group: T, keeps: (divisionId: string) => boolean): T {
  const divisionIds = group.divisionIds.filter(keeps)
  return {
    ...group,
    divisionIds,
    interleagueGames: Object.fromEntries(
      divisionIds.map(id => [id, group.interleagueGames[id]])
    )
  }
}

/**
 * What a league's next schedule takes in beside its own season: the leagues
 * added to it, each with its season (a league with none has no place in a
 * run), its division groups, and whether a game between divisions counts in both. It
 * never holds the season of the league itself, which the Auto-Scheduler was
 * opened on.
 */
export interface CrossSchedule {
  leagues: Array<{ leagueId: string; seasonId: string }>
  groups: CrossGroup[]
  countInBoth: boolean
}

function asRunId(raw: unknown, what: string): string {
  if (typeof raw !== 'string' || raw === '' || raw.length > 100)
    throw new TypeError(`Choose a ${what}`)
  return raw
}

/** A season to read or schedule: its id, or null for no season. */
export function asRunSeason(raw: unknown): string | null {
  if (raw === null || isSeasonId(raw)) return raw
  throw new TypeError('Choose a season of this league.')
}

function asRunList<T>(
  raw: unknown,
  max: number,
  refusal: string,
  clean: (item: unknown) => T,
  keyOf: (item: T) => string
): T[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw) || raw.length > max) throw new TypeError(refusal)
  const items = raw.map(item => clean(item))
  if (new Set(items.map(keyOf)).size !== items.length)
    throw new TypeError(refusal)
  return items
}

function isInterleagueGames(raw: unknown): raw is number {
  return (
    typeof raw === 'number' &&
    Number.isInteger(raw) &&
    raw >= INTERLEAGUE_GAMES.min &&
    raw <= INTERLEAGUE_GAMES.max
  )
}

/**
 * A group's interleague games by division. One number, as groups were stored
 * before their divisions had their own and as an API caller may send, is that
 * number for every division.
 */
function asInterleagueGames(
  raw: unknown,
  groupName: string,
  divisionIds: readonly string[]
): Record<string, number> {
  const range = `${INTERLEAGUE_GAMES.min} to ${INTERLEAGUE_GAMES.max} interleague games`
  if (isInterleagueGames(raw)) return evenInterleagueGames(divisionIds, raw)
  if (!isRecord(raw)) throw new TypeError(`Choose ${range}`)
  return Object.fromEntries(
    divisionIds.map(id => {
      const games = raw[id]
      if (!isInterleagueGames(games))
        throw new TypeError(`${groupName}: choose ${range} for division ${id}`)
      return [id, games]
    })
  )
}

function asCrossGroup(raw: unknown): CrossGroup {
  if (!isRecord(raw)) throw new TypeError('Choose division groups')
  const name = typeof raw.name === 'string' ? raw.name.trim() : ''
  if (name === '' || name.length > GROUP_NAME_MAX)
    throw new TypeError(
      `Name each division group in 1 to ${GROUP_NAME_MAX} characters`
    )
  const tint = TEAM_TINTS.find(item => item === raw.tint)
  if (tint == null) throw new TypeError('Choose a division group’s color')
  const divisionIds = asRunList(
    raw.divisionIds,
    MAX_RUN_LEAGUES * MAX_SETUP_DIVISIONS,
    'Choose each division of a group once',
    item => asRunId(item, 'division'),
    id => id
  )
  if (divisionIds.length < 2)
    throw new TypeError('A division group needs two divisions')
  return {
    id: asRunId(raw.id, 'division group'),
    name,
    tint,
    divisionIds,
    interleagueGames: asInterleagueGames(
      raw.interleagueGames,
      name,
      divisionIds
    ),
    exhibition: asBoolean(raw.exhibition)
  }
}

/** What a run takes in, checked; one never saved (`{}`) takes in nothing. */
export function asCrossSchedule(raw: unknown): CrossSchedule {
  if (!isRecord(raw)) throw new TypeError('Choose leagues and division groups')
  const groups = asRunList(
    raw.groups,
    MAX_CROSS_GROUPS,
    `Choose at most ${MAX_CROSS_GROUPS} division groups`,
    asCrossGroup,
    group => group.id
  )
  const grouped = groups.flatMap(group => group.divisionIds)
  if (new Set(grouped).size !== grouped.length)
    throw new TypeError('A division can be in one group')
  return {
    leagues: asRunList(
      raw.leagues,
      MAX_RUN_LEAGUES - 1,
      `Choose at most ${MAX_RUN_LEAGUES - 1} other leagues, each once`,
      item => {
        if (!isRecord(item)) throw new TypeError('Choose a league')
        const { seasonId } = item
        if (!isSeasonId(seasonId))
          throw new TypeError('Choose a season of each league')
        return { leagueId: asRunId(item.leagueId, 'league'), seasonId }
      },
      league => league.leagueId
    ),
    groups,
    countInBoth:
      raw.countInBoth === undefined ? true : asBoolean(raw.countInBoth)
  }
}

/** A league's Auto-Scheduler setup: the divisions and fields of its next run. */
const asWireScheduleSetup = asObject({
  avoidHeadCoachConflicts: asOptional(asBoolean, true),
  leagueId: asString,
  divisionIds: asArray(asString),
  fieldIds: asArray(asString),
  /**
   * The fields added from other venues, which stay listed, chosen or not,
   * until they are removed; none deleted.
   */
  addedFieldIds: asOptional(asArray(asString), []),
  /** Every division of the league, chosen or not. */
  divisions: asArray(asSetupDivision),
  /**
   * The fields of the league's venues, every added field and any other
   * field chosen.
   */
  fields: asArray(asSetupField),
  /** What its run takes in beside its own season; a read of it carries it. */
  crossSchedule: asOptional(asCrossSchedule),
  /** The leagues of that run left out because its reader administers them no more. */
  leftLeagueIds: asOptional(asArray(asString))
})
export type ScheduleSetup = Omit<
  ReturnType<typeof asWireScheduleSetup>,
  'avoidHeadCoachConflicts' | 'divisions' | 'crossSchedule' | 'leftLeagueIds'
> & {
  avoidHeadCoachConflicts?: boolean
  divisions: SetupDivision[]
  crossSchedule?: CrossSchedule
  leftLeagueIds?: string[]
}

/** A setup, checked; one from an older server or a save has no run. */
export function asScheduleSetup(raw: unknown): ScheduleSetup {
  const { crossSchedule, leftLeagueIds, ...setup } = asWireScheduleSetup(raw)
  return {
    ...setup,
    ...(crossSchedule == null ? {} : { crossSchedule }),
    ...(leftLeagueIds == null ? {} : { leftLeagueIds })
  }
}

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

export const MAX_SETUP_FIELDS = 100

/**
 * The divisions and fields chosen for a run, and, when it is sent, the whole
 * list of fields added from other venues; left out, that list is kept. With
 * `seasonId`, the divisions chosen are that season's (null: those in none),
 * the other seasons' choices stay, and the setup answered is that season's.
 */
export type ScheduleSetupChoice =
  | {
      seasonId?: string | null
      avoidHeadCoachConflicts?: boolean
      divisionIds: string[]
      fieldIds: string[]
      addedFieldIds?: string[]
      /**
       * Added fields to take off the list. Given, `addedFieldIds` only adds
       * to the list; left out, it replaces the list, as older clients send it.
       */
      removedFieldIds?: string[]
    }
  | {
      seasonId?: string | null
      avoidHeadCoachConflicts: boolean
      divisionIds?: never
      fieldIds?: never
      addedFieldIds?: never
      removedFieldIds?: never
    }

/** What a run takes in, saved alone. */
export interface CrossScheduleChoice {
  crossSchedule: CrossSchedule
  /**
   * The season of the league's own it was read for, null for no season; left
   * out, any. What that read did not show is kept.
   */
  seasonId?: string | null
}

export function asScheduleSetupChoice(
  raw: unknown
): ScheduleSetupChoice | CrossScheduleChoice {
  if (!isRecord(raw)) throw new TypeError('Choose divisions and fields')
  const season =
    raw.seasonId === undefined ? {} : { seasonId: asRunSeason(raw.seasonId) }
  if (raw.crossSchedule !== undefined) {
    if (
      Object.keys(raw).some(
        key => key !== 'crossSchedule' && key !== 'seasonId'
      )
    )
      throw new TypeError('Save the leagues and groups of a run on their own')
    return { crossSchedule: asCrossSchedule(raw.crossSchedule), ...season }
  }
  if (
    raw.divisionIds === undefined &&
    raw.fieldIds === undefined &&
    raw.addedFieldIds === undefined &&
    raw.removedFieldIds === undefined &&
    raw.avoidHeadCoachConflicts !== undefined
  )
    return {
      ...season,
      avoidHeadCoachConflicts: asBoolean(raw.avoidHeadCoachConflicts)
    }
  const choice: ScheduleSetupChoice = {
    ...season,
    divisionIds: asIdList('divisions', MAX_SETUP_DIVISIONS)(raw.divisionIds),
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

/** The fields any of the divisions selected, in the setup's order. */
export function selectedFields<F extends { id: string }>(
  fields: readonly F[],
  divisions: ReadonlyArray<{ settings: { fieldIds?: string[] } }>
): F[] {
  return fields.filter(field =>
    divisions.some(
      division => division.settings.fieldIds?.includes(field.id) === true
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
 * doesn't own, who owns it. The venue is in the row's label.
 */
export function setupFieldDetail(field: SetupField): string {
  if (field.deleted) return 'Deleted. Uncheck it to leave it out.'
  const sizes = sizesLabel(field.sizes)
  if (field.ours) return sizes
  const owners =
    field.ownerNames.length === 0
      ? 'unclaimed'
      : `claimed by ${field.ownerNames.join(', ')}`
  return `${sizes} · ${owners}`
}
