import {
  type Cause,
  causeLine,
  requiredLine,
  TIME_LIMIT_CAUSE,
  totalsLine
} from '../autoScheduler/capacity'
import type {
  EngineInput,
  EngineResult,
  FairnessRow,
  GroupResult,
  PlannedGame,
  ScheduleOption,
  UnmetConstraint
} from '../autoScheduler/types'
import { type ZoneOffset, zoneOffsets } from '../zoneOffsets'

export { offsetAt, type ZoneOffset, zoneOffsets } from '../zoneOffsets'

/**
 * What every platform's wrapper of the Auto-Scheduler's C++ engine
 * (native/scheduler) shares: `engine.ts` (Node, the addon), `engine.web.ts`
 * (the web's worker) and `engine.native.ts` (the phones' `NativeScheduler`).
 * Every build is solved exactly; what the engine cannot build, and a device
 * that cannot run it, is a typed failure. JavaScript sends the run with each
 * zone's UTC offsets, so the engine needs no time-zone database, and words
 * what comes back: causes, unmet counts and reasons travel structured, and
 * every sentence is written here and in capacity.ts.
 */

/** A run to build: the engine input, the solver's time limit and the column limit. */
export interface EngineRequest {
  input: EngineInput
  /**
   * The session's time limit, from the first solve's start; 45 s by
   * default. At it the build pauses for the session's `onLimit`, wherever it
   * is, and goes on from there. Causes never pause: they get what was left of
   * it once the games were placed, whatever the passes after that took, and
   * at least 5 s each.
   */
  limitMs?: number
  /** The most columns a model may have; 400,000 by default. */
  maxColumns?: number
}

/** What the engine reads: the request with each zone's offsets. */
export interface WireRequest extends EngineRequest {
  offsets: Record<string, ZoneOffset[]>
}

/** What a division settled at. */
export interface DivisionTargets {
  divisionId: string
  regular: number
}

/**
 * Why a build gave no options: the run blocked, the engine broke, the build
 * was canceled, or this device cannot run the engine at all (`noSolver`).
 */
export type EngineFailure = 'blocked' | 'broken' | 'canceled' | 'noSolver'

/**
 * Why a team's crossovers fall short or are uneven, as the engine gives it:
 * its fixed games leaving no room for more within its total, no time open to
 * it and an opponent alike, more teams in its division than in the group's
 * others together, an odd total that leaves one team a game short, not enough
 * of the home teams' field time, no even split of home and away in the open
 * times, or the schedule taken at the time limit.
 */
export type GroupRule =
  | 'totalReached'
  | 'noSharedTimes'
  | 'tooFewOpponents'
  | 'oddTotal'
  | 'crossoverTime'
  | 'hosting'
  | 'timeLimit'

/** A group unmet line's cause, beside the divisions' `Cause`s. */
export interface GroupCause {
  divisionId: string
  groupId: string
  kind: 'interleague' | 'homeAway'
  rule: GroupRule
  teamId: string
}

export type EngineBuild =
  | {
      kind: 'options'
      options: ScheduleOption[]
      /** Each option's unmet causes, structured, beside its `unmet` lines. */
      causes: Array<Array<Cause | GroupCause>>
      blocking: string | null
      blockingCause: Cause | null
      targets: DivisionTargets[]
      /**
       * False when the admin took the best schedule found at the time limit
       * (`use`): it is not proven the best, and each short division's cause
       * says so.
       */
      provenOptimal: boolean
      /** Each division group's crossovers; absent without groups. */
      groups?: GroupResult[]
    }
  | {
      kind: 'failure'
      failure: EngineFailure
      message: string
      columns?: number
      limit?: number
    }

/** A reason a later option trails Option 1, as the engine reports it. */
type WireReason =
  | {
      term: 'unplaced' | 'doubleheaders' | 'scarcity' | 'crossSpread'
      more: number
    }
  | { term: 'fieldRank' | 'preference' | 'balanced' }
  | {
      term: 'timeOfDay' | 'weekday'
      teamId: string
      count: number
      games: number
      index: number
    }
  | { term: 'backToBack'; teamId: string; count: number }
  | { term: 'gap'; teamId: string; days: number | null }

/** A line about a team's crossovers; `divisionId` is the team's own. */
type WireGroupUnmet = {
  groupId: string
  divisionId: string
  teamId: string
  rule: GroupRule
} & (
  | { kind: 'interleague'; wanted: number; placed: number }
  | { kind: 'homeAway'; home: number; away: number }
)

type WireUnmet =
  | WireGroupUnmet
  | {
      divisionId: string
      kind: 'regular'
      requested: number
      totals: Array<{ teamId: string; total: number }>
      cause: Cause
    }
  | {
      divisionId: string
      kind: 'required'
      required: number
      unplaced: number
      cause: Cause
    }

/** The engine's answer as it travels: options, or a failure. */
export type WireResult =
  | {
      kind: 'options'
      options: Array<{
        games: PlannedGame[]
        fairness: FairnessRow[]
        reasons: WireReason[]
        unmet: WireUnmet[]
        score: number[]
      }>
      blocking: Cause | null
      targets?: DivisionTargets[]
      provenOptimal?: boolean
      groups?: GroupResult[]
    }
  | {
      kind: 'failure'
      failure: EngineFailure
      message: string
      columns?: number
      limit?: number
    }

const DAY = 86_400_000

/** The instants the run reads, two days either side. */
function runWindow(input: EngineInput): { from: number; to: number } {
  let from = input.notBefore
  let to = input.notBefore
  for (const division of input.divisions) {
    from = Math.min(from, Date.parse(`${division.settings.startsOn}T00:00:00Z`))
    to = Math.max(to, Date.parse(`${division.settings.endsOn}T00:00:00Z`) + DAY)
  }
  for (const each of [...input.fixed, ...input.bookings]) {
    from = Math.min(from, each.start)
    to = Math.max(to, each.end)
  }
  for (const each of input.weeklyGames ?? []) {
    from = Math.min(from, each.start)
    to = Math.max(to, each.start)
  }
  return { from: from - 2 * DAY, to: to + 2 * DAY }
}

/** The request as the engine reads it, with every zone's offsets over the run. */
export function wireRequest(request: EngineRequest): WireRequest {
  const { from, to } = runWindow(request.input)
  const zones = new Set(
    request.input.fields.flatMap(field =>
      [field.availability, ...(field.availabilityByLeague ?? [])].flatMap(
        times => (times == null ? [] : [times.timezone])
      )
    )
  )
  const offsets: Record<string, ZoneOffset[]> = {}
  for (const zone of zones) offsets[zone] = zoneOffsets(zone, from, to)
  return { ...request, offsets }
}

const PARTS = ['in the morning', 'in the afternoon', 'in the evening']
const WEEKDAYS = [
  'Sundays',
  'Mondays',
  'Tuesdays',
  'Wednesdays',
  'Thursdays',
  'Fridays',
  'Saturdays'
]

const plural = (count: number, word: string): string =>
  `${count} ${word}${count === 1 ? '' : 's'}`

/** A reason in today's words (options.ts `optionReasons`). */
export function reasonLine(
  reason: WireReason,
  teamNames: Record<string, string>
): string {
  const name = (team: string): string => teamNames[team] ?? team
  switch (reason.term) {
    case 'unplaced':
      return `${plural(reason.more, 'more game')} left unplaced`
    case 'fieldRank':
      return 'uses lower-priority fields'
    case 'doubleheaders':
      return plural(reason.more, 'more doubleheader')
    case 'preference':
      return 'More games fall outside the preferred part of the week'
    case 'timeOfDay':
    case 'weekday': {
      const where =
        reason.term === 'timeOfDay'
          ? PARTS[reason.index]
          : `on ${WEEKDAYS[reason.index]}`
      return `${name(reason.teamId)} plays ${reason.count} of its ${plural(reason.games, 'game')} ${where}`
    }
    case 'backToBack':
      return `${name(reason.teamId)} has ${reason.count} games on back-to-back days`
    case 'gap':
      return `${name(reason.teamId)} goes ${reason.days ?? -Infinity} days without a game`
    case 'scarcity':
      return reason.more > 0
        ? `${plural(reason.more, 'more game')} on fields other divisions also need`
        : 'more use of fields other divisions also need'
    case 'crossSpread':
      return `${plural(reason.more, 'more interleague game')} in a week that already has one`
    default:
      return 'Just as balanced as Option 1, at other dates and times'
  }
}

const GROUP_CAUSES: Record<GroupRule, string> = {
  totalReached:
    'the games already scheduled leave no room for more in its total',
  noSharedTimes:
    'its open dates and the other divisions’ field times never overlap',
  tooFewOpponents: 'the group’s other divisions ask for too few games',
  oddTotal: 'the group’s teams and games add up to an odd number',
  crossoverTime:
    'not enough open field time that suits both teams of each game',
  hosting: 'the open field times allow no even split of home and away games',
  timeLimit: TIME_LIMIT_CAUSE
}

/** "Majors: Westside Hawks got 2 of 3 interleague games" */
function groupLine(line: WireGroupUnmet, input: EngineInput): string {
  const group = input.groups?.find(each => each.id === line.groupId)
  const divisions = input.divisions
    .filter(division => group?.divisionIds.includes(division.id) === true)
    .map(division => division.name)
  const name = group?.name ?? [...new Set(divisions)].join(' / ')
  const team = input.teamNames[line.teamId] ?? line.teamId
  return line.kind === 'interleague'
    ? `${name}: ${team} got ${line.placed} of ${plural(line.wanted, 'interleague game')}`
    : `${name}: ${team} has ${line.home} home and ${line.away} away interleague games`
}

function unmetLine(line: WireUnmet, input: EngineInput): UnmetConstraint {
  const { teamNames } = input
  if (line.kind === 'interleague' || line.kind === 'homeAway')
    return {
      divisionId: line.divisionId,
      groupId: line.groupId,
      message: groupLine(line, input),
      cause: GROUP_CAUSES[line.rule]
    }
  return {
    divisionId: line.divisionId,
    message:
      line.kind === 'required'
        ? requiredLine(line.unplaced, line.required)
        : totalsLine(
            line.kind,
            line.totals.map(({ teamId, total }) => ({
              name: teamNames[teamId] ?? teamId,
              total
            })),
            line.requested
          ),
    cause: causeLine(line.cause, { teamNames })
  }
}

function unmetCause(line: WireUnmet): Cause | GroupCause {
  if (line.kind !== 'interleague' && line.kind !== 'homeAway') return line.cause
  const { divisionId, groupId, kind, rule, teamId } = line
  return { divisionId, groupId, kind, rule, teamId }
}

/** The engine's answer, worded. */
export function readResult(text: string, input: EngineInput): EngineBuild {
  const result = JSON.parse(text) as WireResult
  if (result.kind === 'failure') return result
  const names = input.teamNames
  const context = { teamNames: names }
  return {
    kind: 'options',
    options: result.options.map(option => ({
      // Games at one start in their keys' order, as plannedGames sorts them.
      games: [...option.games].sort((a, b) => {
        const apart = Date.parse(a.startAt) - Date.parse(b.startAt)
        return apart !== 0 ? apart : a.key.localeCompare(b.key)
      }),
      fairness: option.fairness,
      reasons: option.reasons.map(reason => reasonLine(reason, names)),
      unmet: option.unmet.map(line => unmetLine(line, input)),
      score: option.score
    })),
    causes: result.options.map(option => option.unmet.map(unmetCause)),
    blocking:
      result.blocking == null ? null : causeLine(result.blocking, context),
    blockingCause: result.blocking,
    targets: result.targets ?? [],
    provenOptimal: result.provenOptimal ?? true,
    ...(result.groups == null ? {} : { groups: result.groups })
  }
}

/**
 * A step of a build, in the order they run. `bookedOver` takes games off
 * other leagues' time where it can, only when some are on it; `fieldPriority`
 * gives fields to the divisions with the higher numbers for them, once for
 * each priority level, and only when some numbers differ.
 */
export type EnginePhaseName =
  | 'context'
  | 'model'
  | 'targets'
  | 'placement'
  | 'bookedOver'
  | 'fieldPriority'
  | 'cause'
  | 'polish'
  | 'options'

/**
 * A step of the build has finished, taking `ms` of the engine's time (time
 * paused at the limit is not counted). `model` gives the first model's
 * size; each short division's `cause` names the division. A `bookedOver` or
 * `fieldPriority` that ended before its solve did, as when the admin used the
 * schedule at the limit, is `unfinished`.
 */
export interface EnginePhase {
  kind: 'phase'
  phase: EnginePhaseName
  ms: number
  detail?: {
    columns?: number
    rows?: number
    divisionName?: string
    unfinished?: boolean
  }
}

/**
 * A step of the build has started; its `phase` event follows when it ends,
 * before the next step starts. Each short division's `cause` names the
 * division, as its end does.
 */
export interface EnginePhaseStart {
  kind: 'phase-start'
  phase: EnginePhaseName
  detail?: { divisionName?: string }
}

/**
 * The solver found a better schedule: `incumbentGames` new games, at most
 * `boundGames` possible, `gap` the share of those not reached (0.024 for
 * 2.4%).
 */
export interface EngineProgress {
  kind: 'progress'
  incumbentGames: number
  boundGames: number
  gap: number
}

/**
 * The build reached its time limit without a proof, and waits for the
 * session's answer. `bestGames` is the best schedule's new games, or null
 * while none with games has been found; `solvedMs` is the solve time so
 * far, not counting time spent paused. At `bookedOver` and `fieldPriority`
 * every game is placed, the most there can be, and using the schedule skips
 * what is left of that pass and those after it: `prioritiesWait` when the
 * field priorities are still to come.
 */
export interface EngineLimit {
  kind: 'limit'
  stage: 'targets' | 'placement' | 'bookedOver' | 'fieldPriority'
  bestGames: number | null
  boundGames: number
  solvedMs: number
  prioritiesWait?: boolean
}

/** One event the engine reports during a build. */
export type EngineEvent =
  EnginePhaseStart | EnginePhase | EngineProgress | EngineLimit

/**
 * The answer at the time limit. `continue`: the same solve carries on, with
 * a new limit from now. `use`: the build takes the best schedule found (or,
 * with none yet, the first it finds), and the placement after it gets its
 * own limit; once every game is placed, nothing more is asked. `cancel`: the
 * build ends with the `canceled` failure.
 */
export type EngineDecision = 'continue' | 'use' | 'cancel'

/** What a caller hears while a build runs, and how it stops one. */
export interface EngineSession {
  /** Each event the engine reports while it builds, the limit's too. */
  onProgress?: (event: EngineEvent) => void
  /**
   * The answer at the time limit; without one, or when it fails, the build
   * takes its best schedule (`use`) or, after a failure, is canceled.
   */
  onLimit?: (limit: EngineLimit) => EngineDecision | Promise<EngineDecision>
  /**
   * Aborted: the build answers the `canceled` failure at once and reports
   * nothing more; the engine stops behind that answer.
   */
  signal?: AbortSignal
}

/**
 * A build the engine is running, as the Node addon and `NativeScheduler`
 * hand it back: the result JSON, a way to stop it, and the answer to a
 * pause at the time limit (`decide`).
 */
export interface EngineHandle {
  promise: Promise<string>
  cancel: () => void
  decide: (choice: EngineDecision) => void
}

/** An engine that starts a build from the request JSON. */
export type StartBuild = (
  request: string,
  onProgress: (event: string) => void
) => EngineHandle

/** A failure of the engine's kinds, with its message. */
export function failure(
  kind: EngineFailure,
  message: string
): Extract<EngineBuild, { kind: 'failure' }> {
  return { kind: 'failure', failure: kind, message }
}

/** The answer for a build asked to stop, before it ran or while it runs. */
export const CANCELED = failure('canceled', 'The build was canceled')

const EVENT_KINDS = new Set(['phase-start', 'phase', 'progress', 'limit'])

/** An event's JSON as the session hears it; anything else is dropped. */
export function readEvent(text: string): EngineEvent | null {
  try {
    const event: unknown = JSON.parse(text)
    return typeof event === 'object' &&
      event != null &&
      EVENT_KINDS.has((event as { kind?: unknown }).kind as string)
      ? (event as EngineEvent)
      : null
  } catch {
    return null
  }
}

/** The session's answer to a limit: `use` without `onLimit`, `cancel` when it fails. */
export async function answerLimit(
  limit: EngineLimit,
  session: EngineSession
): Promise<EngineDecision> {
  if (session.onLimit == null) return 'use'
  try {
    return await session.onLimit(limit)
  } catch {
    return 'cancel'
  }
}

/** Read afresh each time: a session's callback may abort it. */
const isAborted = (signal?: AbortSignal): boolean => signal?.aborted === true

/**
 * How many canceled builds have been answered while their engine still winds
 * down. An engine runs one build at a time, so the next one waits for them.
 */
let windingDown = 0

/** The engine's first event: it reads the run. */
const FIRST_STEP: EnginePhaseStart = { kind: 'phase-start', phase: 'context' }

/**
 * Runs one build through an engine that hands back a handle (the Node
 * addon, `NativeScheduler`): the request with its offsets in, each event to
 * the session, each limit answered through `decide` (a `cancel` answer
 * through `cancel`), the session's abort to `cancel`, and the answer worded.
 *
 * The abort is answered at once. The engine may take seconds to reach its
 * next interrupt check, and nothing it reports by then reaches the session.
 * The next build waits for it there, and its session hears the first step
 * start at once, so that its log runs through the wait.
 */
export async function runBuild(
  start: StartBuild,
  request: EngineRequest,
  session: EngineSession = {}
): Promise<EngineBuild> {
  const { signal, onProgress } = session
  if (isAborted(signal)) return CANCELED
  let stopped = false
  // Read afresh each time: a callback of the session's may abort it.
  const isStopped = (): boolean => stopped
  // The first step's start was told here, so the engine's own is not.
  let told = false
  if (windingDown > 0 && onProgress != null) {
    told = true
    onProgress(FIRST_STEP)
    if (isAborted(signal)) return CANCELED
  }
  const handle: EngineHandle = start(
    JSON.stringify(wireRequest(request)),
    text => {
      if (isStopped()) return
      const event = readEvent(text)
      if (event == null) return
      if (told && event.kind === 'phase-start' && event.phase === 'context')
        return
      onProgress?.(event)
      if (event.kind === 'limit' && !isStopped())
        answerLimit(event, session)
          .then(decision => {
            // An aborted build's pause is already over.
            if (isStopped()) return
            if (decision === 'cancel') handle.cancel()
            else handle.decide(decision)
          })
          .catch(() => undefined)
    }
  )
  let stop = (): void => undefined
  const aborted = new Promise<null>(resolve => {
    stop = () => {
      stopped = true
      windingDown++
      const wound = (): void => {
        windingDown--
      }
      handle.promise.then(wound, wound)
      handle.cancel()
      resolve(null)
    }
  })
  signal?.addEventListener('abort', stop, { once: true })
  try {
    // The race also hears the engine's promise once it has been passed over,
    // so a late rejection is not an unhandled one.
    const text = await Promise.race([handle.promise, aborted])
    return text == null ? CANCELED : readResult(text, request.input)
  } finally {
    signal?.removeEventListener('abort', stop)
  }
}

/**
 * A build that failed, thrown by the client: its kind (`noSolver`,
 * `blocked`, `broken`, `canceled`) beside the engine's message.
 */
export class EngineFailureError extends Error {
  readonly failure: EngineFailure
  constructor(failure: EngineFailure, message: string) {
    super(message)
    this.name = 'EngineFailureError'
    this.failure = failure
  }
}

/**
 * What the server stores for a build, its options and blocking cause as
 * built, and whether the solver proved it the best; a failure is thrown as
 * an `EngineFailureError`.
 */
export function engineResult(build: EngineBuild): EngineResult {
  if (build.kind === 'failure')
    throw new EngineFailureError(build.failure, build.message)
  return {
    options: build.options,
    blocking: build.blocking,
    provenOptimal: build.provenOptimal,
    ...(build.groups == null ? {} : { groups: build.groups })
  }
}
