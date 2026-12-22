import {
  asArray,
  asBoolean,
  asEither,
  asNull,
  asNumber,
  asObject,
  asOptional,
  asString,
  asUnknown
} from 'cleaners'

import { asLiteral } from './asLiteral'
import type {
  EngineInput,
  EngineResult,
  PlannedGame,
  ScheduleOption
} from './autoScheduler/types'
import { isRecord } from './groupCreation'
import type { EngineDecision, EngineEvent, EngineLimit } from './scheduler/wire'
import { asFieldSize, type FieldSize } from './venues'

/** What happens to a division's upcoming games when a schedule is built. */
export type ExistingGames = 'replace' | 'workAround'

/** What a build asks for. */
export interface PreviewRequest {
  mode: 'full' | 'partial'
  existing?: ExistingGames
  /** A partial build's teams: only their games are placed again. */
  teamIds?: string[]
  /** Recalculating an open preview's option after rejecting or adding games. */
  fromPreviewId?: string
  option?: number
}

function asIds(raw: unknown, what: string): string[] {
  if (
    !Array.isArray(raw) ||
    raw.length > 200 ||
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

const asWirePlannedGame = asObject({
  key: asString,
  divisionId: asString,
  homeTeamId: asString,
  awayTeamId: asString,
  exhibition: asBoolean,
  fieldId: asString,
  size: asFieldSize,
  startAt: asString,
  endAt: asString
})

const asNullableNumber = asEither(asNull, asNumber)

/**
 * An option as a device sends it and the server answers it. A preview stored
 * before exhibition games left the Auto-Scheduler, or an answer that still
 * carries their keys for installed apps, reads too: the keys are dropped.
 */
const asWireOption = asObject({
  games: asArray(asWirePlannedGame),
  fairness: asArray(
    asObject({
      teamId: asString,
      divisionId: asString,
      regularGames: asNumber,
      mornings: asNumber,
      afternoons: asNumber,
      evenings: asNumber,
      weekdays: asArray(asNumber),
      shortestGapDays: asNullableNumber,
      longestGapDays: asNullableNumber,
      doubleheaders: asNumber
    })
  ),
  reasons: asArray(asString),
  unmet: asArray(
    asObject({ divisionId: asString, message: asString, cause: asString })
  ),
  score: asArray(asNumber)
})

/** Where one published game stands. */
export type PublishedState =
  'scheduled' | 'awaiting' | 'needsRescheduling' | 'rejected' | 'resolved'

const asWirePreviewDivision = asObject({
  id: asString,
  name: asString,
  timezone: asString,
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

export const asSchedulePreview = asObject({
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
  teams: asArray(asObject({ id: asString, name: asString })),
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
type WireSchedulePreview = ReturnType<typeof asSchedulePreview>
type WirePreviewDivision = WireSchedulePreview['divisions'][number]
export type SchedulePreview = Omit<WireSchedulePreview, 'divisions'> & {
  divisions: Array<
    Omit<WirePreviewDivision, 'fieldIds'> & { fieldIds?: string[] }
  >
}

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
  ].sort((a, b) =>
    a.startAt === b.startAt
      ? a.key.localeCompare(b.key)
      : a.startAt.localeCompare(b.startAt)
  )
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
