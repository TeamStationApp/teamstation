import {
  asArray,
  asBoolean,
  asEither,
  asNull,
  asNumber,
  asObject,
  asOptional,
  asString,
  asUnknown,
  type Cleaner
} from 'cleaners'

import { asLiteral } from './asLiteral'
import type {
  EngineInput,
  EngineResult,
  FairnessRow,
  PlannedGame,
  ScheduleOption,
  UnmetConstraint
} from './autoScheduler/types'
import {
  asCrossSchedule,
  type CrossGroup,
  MAX_RUN_LEAGUES,
  MAX_SETUP_DIVISIONS
} from './divisionScheduling'
import { isRecord } from './groupCreation'
import { compareIds } from './nameOrder'
import type { EngineDecision, EngineEvent, EngineLimit } from './scheduler/wire'
import { isSeasonId } from './seasons'
import { asFieldSize, type FieldSize } from './venues'

/** What happens to a division's upcoming games when a schedule is built. */
export type ExistingGames = 'replace' | 'workAround'

/** One league of a run: the season it is scheduled in, and its divisions. */
export interface PreviewRunLeague {
  leagueId: string
  seasonId: string
  divisionIds: string[]
}

/**
 * The leagues a build schedules together, the one it is built for first, and
 * the division groups whose teams play each other.
 */
export interface PreviewRun {
  leagues: PreviewRunLeague[]
  groups: CrossGroup[]
  /** Whether a game between divisions counts in both. */
  countInBoth: boolean
}

/** What a build asks for. */
export interface PreviewRequest {
  mode: 'full' | 'partial'
  existing?: ExistingGames
  /** A partial build's teams: only their games are placed again. */
  teamIds?: string[]
  /** Recalculating an open preview's option after rejecting or adding games. */
  fromPreviewId?: string
  option?: number
  /**
   * What it schedules; left out, the divisions its league has chosen, in any
   * season, or a recalculated preview's own run.
   */
  run?: PreviewRun
}

function asIds(raw: unknown, what: string, max = 200): string[] {
  if (
    !Array.isArray(raw) ||
    raw.length > max ||
    raw.some(id => typeof id !== 'string' || id === '')
  )
    throw new TypeError(`Choose the ${what}`)
  return [...new Set(raw as string[])]
}

function asOptionIndex(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0 || raw > 2)
    throw new TypeError('Choose an option')
  return raw
}

function asRunLeague(raw: unknown): PreviewRunLeague {
  if (!isRecord(raw) || typeof raw.leagueId !== 'string' || raw.leagueId === '')
    throw new TypeError('Choose the leagues to schedule')
  // Every league of a run is scheduled in one of its seasons.
  if (!isSeasonId(raw.seasonId))
    throw new TypeError('Every league in a schedule needs a season')
  return {
    leagueId: raw.leagueId,
    seasonId: raw.seasonId,
    divisionIds: asIds(raw.divisionIds, 'divisions', MAX_SETUP_DIVISIONS)
  }
}

/** A run as a build sends it, checked for its shape alone. */
export function asPreviewRun(raw: unknown): PreviewRun {
  if (
    !isRecord(raw) ||
    !Array.isArray(raw.leagues) ||
    raw.leagues.length === 0 ||
    raw.leagues.length > MAX_RUN_LEAGUES
  )
    throw new TypeError(`Schedule 1 to ${MAX_RUN_LEAGUES} leagues together`)
  const leagues = raw.leagues.map(asRunLeague)
  if (new Set(leagues.map(league => league.leagueId)).size !== leagues.length)
    throw new TypeError('Choose each league once')
  const { groups, countInBoth } = asCrossSchedule({
    groups: raw.groups,
    countInBoth: raw.countInBoth
  })
  return { leagues, groups, countInBoth }
}

export function asPreviewRequest(raw: unknown): PreviewRequest {
  if (!isRecord(raw)) throw new TypeError('Choose how to build the schedule')
  if (raw.mode !== 'full' && raw.mode !== 'partial')
    throw new TypeError('Choose a full or a partial build')
  if (
    raw.existing !== undefined &&
    raw.existing !== 'replace' &&
    raw.existing !== 'workAround'
  )
    throw new TypeError('Choose to replace or work around existing games')
  const request: PreviewRequest = { mode: raw.mode }
  if (raw.existing !== undefined) request.existing = raw.existing
  if (raw.teamIds !== undefined) {
    if (raw.mode !== 'partial')
      throw new TypeError('Only a partial build names its teams')
    request.teamIds = asIds(raw.teamIds, 'teams')
  }
  if (raw.fromPreviewId !== undefined) {
    if (typeof raw.fromPreviewId !== 'string' || raw.fromPreviewId === '')
      throw new TypeError('Choose the preview to recalculate')
    request.fromPreviewId = raw.fromPreviewId
    request.option = asOptionIndex(raw.option)
  }
  if (raw.run !== undefined) request.run = asPreviewRun(raw.run)
  if (
    request.mode === 'partial' &&
    request.teamIds == null &&
    request.fromPreviewId == null
  )
    throw new TypeError('Choose the teams to schedule again')
  return request
}

/** A game an admin adds to a preview by hand. */
export interface AddedGame {
  divisionId: string
  homeTeamId: string
  awayTeamId: string
  exhibition: boolean
  fieldId: string
  size: FieldSize
  startAt: string
  endAt: string
}

function asInstant(raw: unknown, what: string): string {
  if (typeof raw !== 'string' || !Number.isFinite(Date.parse(raw)))
    throw new TypeError(`Choose ${what}`)
  return new Date(raw).toISOString()
}

export function asAddedGame(raw: unknown): AddedGame {
  if (!isRecord(raw)) throw new TypeError('Choose the game to add')
  const text = (value: unknown, what: string): string => {
    if (typeof value !== 'string' || value === '')
      throw new TypeError(`Choose ${what}`)
    return value
  }
  const game: AddedGame = {
    divisionId: text(raw.divisionId, 'a division'),
    homeTeamId: text(raw.homeTeamId, 'the home team'),
    awayTeamId: text(raw.awayTeamId, 'the away team'),
    exhibition: raw.exhibition === true,
    fieldId: text(raw.fieldId, 'a field'),
    size: (() => {
      try {
        return asFieldSize(raw.size)
      } catch {
        throw new TypeError('Choose a field size')
      }
    })(),
    startAt: asInstant(raw.startAt, 'a start'),
    endAt: asInstant(raw.endAt, 'an end')
  }
  if (game.homeTeamId === game.awayTeamId)
    throw new TypeError('Choose two different teams')
  if (Date.parse(game.endAt) <= Date.parse(game.startAt))
    throw new TypeError('The game must end after it starts')
  if (new Date(game.startAt).getUTCMinutes() % 5 !== 0)
    throw new TypeError('Start games on a 5-minute step')
  return game
}

/** The edits made to one option of a preview. */
export interface PreviewEdits {
  option: number
  rejectedGameKeys: string[]
  addedGames: Array<AddedGame & { key: string }>
}

export function asPreviewEditsBody(raw: unknown): {
  option: number
  rejectedGameKeys: string[]
  addedGames: AddedGame[]
} {
  if (!isRecord(raw)) throw new TypeError('Choose the changes to the preview')
  if (raw.addedGames !== undefined && !Array.isArray(raw.addedGames))
    throw new TypeError('Choose the games to add')
  const added = (raw.addedGames ?? []) as unknown[]
  if (added.length > 50) throw new TypeError('Add at most 50 games at once')
  return {
    option: asOptionIndex(raw.option),
    rejectedGameKeys:
      raw.rejectedGameKeys === undefined
        ? []
        : asIds(raw.rejectedGameKeys, 'games to reject'),
    addedGames: added.map(asAddedGame)
  }
}

/** What was cleaned, without its optional keys that were not sent. */
function sent<T extends object>(cleaned: T): Sent<T> {
  // An answer has thousands of these, so none makes a list of its entries,
  // and one that lacks nothing is not copied.
  let whole = true
  for (const key in cleaned) if (cleaned[key] === undefined) whole = false
  if (whole) return cleaned
  const present: Record<string, unknown> = {}
  for (const key in cleaned)
    if (cleaned[key] !== undefined) present[key] = cleaned[key]
  return present as unknown as Sent<T>
}
/** Each key a cleaner may answer undefined for, left out instead. */
type Sent<T> = {
  [K in keyof T as undefined extends T[K] ? never : K]: T[K]
} & {
  [K in keyof T as undefined extends T[K] ? K : never]?: Exclude<
    T[K],
    undefined
  >
}

const asWireGame = asObject({
  key: asString,
  divisionId: asString,
  /** A crossover's division group. */
  groupId: asOptional(asString),
  homeTeamId: asString,
  awayTeamId: asString,
  exhibition: asBoolean,
  fieldId: asString,
  size: asFieldSize,
  startAt: asString,
  endAt: asString
})
const asWirePlannedGame = (raw: unknown): PlannedGame => sent(asWireGame(raw))

const asNullableNumber = asEither(asNull, asNumber)

const asWireFairness = asObject({
  teamId: asString,
  divisionId: asString,
  regularGames: asNumber,
  mornings: asNumber,
  afternoons: asNumber,
  evenings: asNumber,
  weekdays: asArray(asNumber),
  shortestGapDays: asNullableNumber,
  longestGapDays: asNullableNumber,
  doubleheaders: asNumber,
  /** Its crossovers, at home and away; absent for a team in no group. */
  interleague: asOptional(asNumber),
  crossHome: asOptional(asNumber),
  crossAway: asOptional(asNumber)
})
const asWireUnmet = asObject({
  divisionId: asString,
  /** The division group of a line about a team's crossovers. */
  groupId: asOptional(asString),
  message: asString,
  cause: asString
})

/**
 * An option as a device sends it and the server answers it. A preview stored
 * before exhibition games left the Auto-Scheduler, or an answer that still
 * carries their keys for installed apps, reads too: the keys are dropped.
 */
const asWireOption: Cleaner<ScheduleOption> = asObject({
  games: asArray(asWirePlannedGame),
  fairness: asArray((raw): FairnessRow => sent(asWireFairness(raw))),
  reasons: asArray(asString),
  unmet: asArray((raw): UnmetConstraint => sent(asWireUnmet(raw))),
  score: asArray(asNumber)
})

/** Where one published game stands. */
export type PublishedState =
  'scheduled' | 'awaiting' | 'needsRescheduling' | 'rejected' | 'resolved'

const asWirePreviewDivision = asObject({
  id: asString,
  name: asString,
  timezone: asString,
  /** Its league, in a preview of several; left out otherwise. */
  leagueId: asOptional(asString),
  gameMinutes: asNumber,
  /**
   * The division's first day, `YYYY-MM-DD`. Optional, so an answer from a
   * server that does not send it yet still reads; the weeks then count
   * from the first game.
   */
  startsOn: asOptional(asString),
  /**
   * Every active team of the division. An answer also carries
   * `exhibitionTeams` for installed apps, read as participants below.
   */
  participants: asArray(asString),
  /**
   * The fields the division selected. Optional, so an answer from a server
   * that does not send it yet still reads; every field is offered then.
   */
  fieldIds: asOptional(asArray(asString))
})

/**
 * A preview's division. A preview stored before exhibition games left the
 * Auto-Scheduler kept its flagged teams in `exhibitionTeams`, apart from its
 * participants: they are read as participants, so they stay in its rows.
 */
function asPreviewDivision(
  raw: unknown
): ReturnType<typeof asWirePreviewDivision> {
  const division = asWirePreviewDivision(raw)
  const flagged =
    isRecord(raw) && raw.exhibitionTeams !== undefined
      ? asArray(asString)(raw.exhibitionTeams)
      : []
  return {
    ...division,
    participants: [...new Set([...division.participants, ...flagged])]
  }
}

const asWirePreviewTeam = asObject({
  id: asString,
  name: asString,
  /**
   * True for the placeholder a game scored against TBD has, while it is named
   * TBD: it names that game's side, and is in no list of teams.
   */
  tbd: asOptional(asBoolean)
})
type WirePreviewTeam = ReturnType<typeof asWirePreviewTeam>
const asPreviewTeam = (raw: unknown): Sent<WirePreviewTeam> =>
  sent(asWirePreviewTeam(raw))

const asWireSchedulePreview = asObject({
  id: asString,
  leagueId: asString,
  mode: asLiteral('full', 'partial'),
  existing: asEither(asNull, asLiteral('replace', 'workAround')),
  status: asLiteral('building', 'open', 'published', 'discarded'),
  createdAt: asString,
  options: asArray(asWireOption),
  blocking: asEither(asNull, asString),
  /** False when the admin took the best schedule found at the time limit. */
  provenOptimal: asOptional(asBoolean, true),
  edits: asObject({
    option: asNumber,
    rejectedGameKeys: asArray(asString),
    addedGames: asArray(asWirePlannedGame)
  }),
  /** Upcoming games this build replaces when it is published. */
  replacing: asNumber,
  publishedOption: asEither(asNull, asNumber),
  publishedAt: asEither(asNull, asString),
  /** Each published game's state, by its key. */
  published: asOptional(
    asArray(
      asObject({
        gameKey: asString,
        gameId: asEither(asNull, asString),
        state: asLiteral(
          'scheduled',
          'awaiting',
          'needsRescheduling',
          'rejected',
          'resolved'
        )
      })
    ),
    []
  ),
  teams: asArray(asPreviewTeam),
  /**
   * The leagues it schedules together, the one it was built for first, and
   * the divisions whose teams play each other. Left out of a preview with
   * none, and by a server that does not send them yet.
   */
  leagues: asOptional(asArray(asObject({ id: asString, name: asString }))),
  groups: asOptional(
    asArray(
      asObject({
        id: asString,
        name: asString,
        divisionIds: asArray(asString)
      })
    )
  ),
  divisions: asArray(asPreviewDivision),
  fields: asArray(
    asObject({
      id: asString,
      name: asString,
      venueName: asString,
      sizes: asArray(asFieldSize),
      /** The field's zone: its games are placed and read in its local time. */
      timezone: asString,
      /**
       * True while the field is its venue's only live field and still named
       * Main field, so the venue's name alone names it. False when absent.
       */
      byVenue: asOptional(asBoolean, false)
    })
  )
})
type WireSchedulePreview = ReturnType<typeof asWireSchedulePreview>
type WirePreviewDivision = WireSchedulePreview['divisions'][number]
export type SchedulePreview = Omit<
  WireSchedulePreview,
  'divisions' | 'leagues' | 'groups'
> & {
  leagues?: Array<{ id: string; name: string }>
  groups?: Array<{ id: string; name: string; divisionIds: string[] }>
  divisions: Array<
    Omit<WirePreviewDivision, 'fieldIds' | 'leagueId'> & {
      fieldIds?: string[]
      leagueId?: string
    }
  >
}

/** A preview as the server answers it, without the optional keys it left out. */
export const asSchedulePreview = (raw: unknown): SchedulePreview =>
  sent(asWireSchedulePreview(raw))

/** The start order of games: ISO instants, and a key only to settle a tie. */
export const byStart = (a: PlannedGame, b: PlannedGame): number =>
  a.startAt === b.startAt
    ? compareIds(a.key, b.key)
    : compareIds(a.startAt, b.startAt)

/**
 * An option's games as they stand after its edits: its own games less the
 * rejected ones, and the added games, in start order.
 */
export function editedGames(
  option: Pick<ScheduleOption, 'games'>,
  edits: {
    option: number
    rejectedGameKeys: string[]
    addedGames: PlannedGame[]
  },
  index: number
): PlannedGame[] {
  if (edits.option !== index) return option.games
  return [
    ...option.games.filter(game => !edits.rejectedGameKeys.includes(game.key)),
    ...edits.addedGames
  ].sort(byStart)
}

/**
 * The league's most recent open or published preview
 * (`GET /leagues/:leagueId/schedule-previews/latest`), or null.
 */
export const asLatestPreview = asEither(
  asNull,
  asObject({
    id: asString,
    status: asLiteral('open', 'published'),
    createdAt: asString,
    divisionIds: asArray(asString),
    publishedAt: asEither(asNull, asString)
  })
)
export type LatestPreview = NonNullable<ReturnType<typeof asLatestPreview>>

/** A publication's outcome. */
export const asPublication = asObject({
  preview: asSchedulePreview,
  /** Games on the schedule at once. */
  scheduled: asNumber,
  /** Games waiting for a team's approval. */
  awaiting: asNumber,
  /** Upcoming games the build replaced. */
  removed: asNumber
})
export type Publication = Omit<ReturnType<typeof asPublication>, 'preview'> & {
  preview: SchedulePreview
}

/** Why a published game is listed for rescheduling. */
export type RescheduleReason =
  | 'declined'
  | 'withdrawn'
  | 'expired'
  | 'cancelled'
  | 'teamWithdrew'
  | 'rejected'

export const asGameToReschedule = asObject({
  previewId: asString,
  gameKey: asString,
  gameId: asEither(asNull, asString),
  divisionId: asString,
  homeTeamId: asString,
  awayTeamId: asString,
  homeTeamName: asString,
  awayTeamName: asString,
  startAt: asString,
  endAt: asEither(asNull, asString),
  timezone: asString,
  exhibition: asBoolean,
  /** The field it was on, if any. */
  fieldId: asEither(asNull, asString),
  reason: asLiteral(
    'declined',
    'withdrawn',
    'expired',
    'cancelled',
    'teamWithdrew',
    'rejected'
  )
})
export type GameToReschedule = ReturnType<typeof asGameToReschedule>

export function rescheduleReasonLabel(reason: RescheduleReason): string {
  return reason === 'declined'
    ? 'Declined'
    : reason === 'withdrawn'
      ? 'Withdrawn'
      : reason === 'expired'
        ? 'Not answered in time'
        : reason === 'cancelled'
          ? 'Canceled'
          : reason === 'teamWithdrew'
            ? 'A team withdrew'
            : 'Rejected'
}

/** Authorized input prepared by the server for this device. */
export const asPreparedPreview = asObject({
  id: asString,
  input: (raw: unknown): EngineInput => asUnknown(raw) as EngineInput,
  /**
   * How long the device's solver may run before it asks whether to go on,
   * sized to the games it has to place, or a test server's limit for the
   * league. A server that sends none means two minutes.
   */
  solverLimitMs: asOptional(asNumber, 120_000)
})
export type PreparedPreview = ReturnType<typeof asPreparedPreview>

/**
 * A step of a build the client times: the server's preparation before the
 * engine, a practice build's placing, and the upload of the result after.
 */
export interface ClientPhase {
  kind: 'phase'
  phase: 'preparing' | 'practices' | 'upload'
  ms: number
}

/**
 * One of the client's steps has started; its `phase` event follows.
 * `practices` starts again with each week it comes to, the `week`th of
 * `weeks`.
 */
export type ClientPhaseStart =
  | { kind: 'phase-start'; phase: 'preparing' | 'upload' }
  | {
      kind: 'phase-start'
      phase: 'practices'
      detail?: { week: number; weeks: number }
    }

/**
 * A practice build reached its time limit in the `week`th of its `weeks`,
 * with `placed` practices so far, and waits for the session's answer.
 */
export interface PracticeLimit {
  kind: 'limit'
  stage: 'practices'
  placed: number
  week: number
  weeks: number
  solvedMs: number
}

/** A build paused at its time limit: a game build's or a practice build's. */
export type BuildLimit = EngineLimit | PracticeLimit

/** What a build reports while it runs: the client's steps and the engine's events. */
export type BuildEvent =
  ClientPhaseStart | ClientPhase | EngineEvent | PracticeLimit

/**
 * How the device's build of a preview is followed and steered: each event
 * as it happens, the answer at each time limit, and the abort that cancels
 * it, discarding the preparation.
 */
export interface BuildSession {
  onProgress?: (event: BuildEvent) => void
  onLimit?: (limit: BuildLimit) => Promise<EngineDecision>
  signal?: AbortSignal
}

/** ISO 8601 date-times that name their offset, so they mean one instant. */
const ZONED_INSTANT =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/

/**
 * A device's game time as the server stores it, the form it generates
 * itself: `toISOString()`. A time with no offset could be read in either
 * zone, so it is refused.
 */
function asZonedInstant(raw: string): string {
  const ms = ZONED_INSTANT.test(raw) ? Date.parse(raw) : NaN
  if (!Number.isFinite(ms))
    throw new TypeError('Give each game’s times as instants with their zone')
  return new Date(ms).toISOString()
}

/** Bound untrusted result arrays before interpreting individual games. */
export function asPreviewResult(raw: unknown): EngineResult {
  if (!isRecord(raw) || !Array.isArray(raw.options) || raw.options.length > 3)
    throw new TypeError('Submit at most three schedule options')
  if (
    raw.options.some(
      option =>
        !isRecord(option) ||
        !Array.isArray(option.games) ||
        option.games.length > 20000
    )
  )
    throw new TypeError('Submit a bounded list of scheduled games')
  // The device's summaries are kept as it sent them, bounded: they describe
  // its own league's schedule, which the league reads.
  const options = raw.options.map(option => {
    const cleaned = asWireOption(option)
    if (
      cleaned.fairness.length > 20000 ||
      cleaned.reasons.length > 20 ||
      cleaned.unmet.length > 1000 ||
      cleaned.score.length > 20 ||
      [
        ...cleaned.reasons,
        ...cleaned.unmet.flatMap(line => [line.message, line.cause])
      ].some(text => text.length > 2000)
    )
      throw new TypeError('Submit bounded schedule summaries')
    return {
      ...cleaned,
      games: cleaned.games.map(game => ({
        ...game,
        startAt: asZonedInstant(game.startAt),
        endAt: asZonedInstant(game.endAt)
      }))
    }
  })
  const blocking = raw.blocking === null ? null : asString(raw.blocking)
  if (blocking !== null && (blocking.length > 1000 || options.length !== 0))
    throw new TypeError('A blocked schedule cannot contain options')
  if (options.length === 0 && (blocking == null || blocking === ''))
    throw new TypeError('Explain why the schedule has no options')
  if (raw.provenOptimal !== undefined && typeof raw.provenOptimal !== 'boolean')
    throw new TypeError('Say whether the schedule was proven the best')
  return raw.provenOptimal === false
    ? { options, blocking, provenOptimal: false }
    : { options, blocking }
}
