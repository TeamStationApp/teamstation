import type {
  BuildLimit,
  BuildSession,
  OptionPractices,
  PreparedPractices,
  PreparedPreview
} from '../schedulePreviews'
import { type EngineDecision, EngineFailureError } from '../scheduler/wire'
import { practiceConflictSteps } from './buildPractices'
import { type Planned, withPlannedSteps } from './planned'
import type {
  PlannedPractice,
  PracticeInput,
  PracticeResult,
  PracticeShortfall
} from './types'

/** What the practices of one build share when their server names no limit. */
const DEFAULT_LIMIT_MS = 120_000

/** How long the device works on the calendars before the page has a turn. */
const TURN_MS = 8

const canceled = (): EngineFailureError =>
  new EngineFailureError('canceled', 'The build was canceled')

const isCanceled = (error: unknown, signal?: AbortSignal): boolean =>
  signal?.aborted === true ||
  (error instanceof EngineFailureError && error.failure === 'canceled')

/** What a browser has of these; a phone's app has no document. */
const page = globalThis as unknown as {
  document?: { visibilityState?: string }
  MessageChannel?: new () => {
    port1: { onmessage: (() => void) | null; close: () => void }
    port2: { postMessage: (message: null) => void }
  }
}

/**
 * Gives the page a turn. A browser holds a hidden page's timers back, to one a
 * second and later one a minute, so there a message to itself is the turn.
 */
async function pageTurn(): Promise<void> {
  const { document, MessageChannel } = page
  await new Promise<void>(resolve => {
    if (
      document?.visibilityState !== 'hidden' ||
      MessageChannel === undefined
    ) {
      setTimeout(resolve, 0)
      return
    }
    const { port1, port2 } = new MessageChannel()
    port1.onmessage = () => {
      port1.close()
      resolve()
    }
    port2.postMessage(null)
  })
}

/** Runs steps in short turns, so the page stays free, until the abort. */
async function inTurns<T>(
  steps: Generator<void, T>,
  signal?: AbortSignal
): Promise<T> {
  for (;;) {
    if (signal?.aborted === true) throw canceled()
    const until = performance.now() + TURN_MS
    do {
      const step = steps.next()
      if (step.done === true) return step.value
    } while (performance.now() < until)
    await pageTurn()
  }
}

/**
 * The one time limit all the practice runs of a build draw on. A run's time
 * comes off it, less what a question stood for; Continue gives the whole of
 * it again, and once the admin uses what is placed nothing is left for good.
 */
class SharedLimit {
  private left: number
  private used = false
  /** When the run's clock last went on. */
  private since = 0

  constructor(private readonly limitMs: number) {
    this.left = limitMs
  }

  /** What the next run starts with; at 1 ms it asks at once, at 0 never. */
  start(): Pick<PracticeInput, 'solverLimitMs' | 'solverLeftMs'> {
    this.since = Date.now()
    return {
      solverLimitMs: this.limitMs,
      solverLeftMs: this.used ? 0 : Math.max(1, this.left)
    }
  }

  /** The time the run has worked since its clock last went on. */
  stop(): number {
    const worked = Date.now() - this.since
    this.left = Math.max(0, this.left - worked)
    return worked
  }

  answer(decision: EngineDecision): void {
    this.since = Date.now()
    if (decision === 'continue') this.left = this.limitMs
    if (decision === 'use') this.used = true
  }
}

/** A division's practices of a list, as its league's input holds them. */
const ofLeague = (
  { input }: PreparedPractices,
  practices: readonly PlannedPractice[]
): PlannedPractice[] => {
  const ids = new Set(input.divisions.map(division => division.id))
  return practices.filter(practice => ids.has(practice.divisionId))
}

/** Those of a league's practices that still fit beside what is planned. */
async function fitting(
  { input }: PreparedPractices,
  own: readonly PlannedPractice[],
  planned: Planned,
  signal?: AbortSignal
): Promise<PlannedPractice[]> {
  const around = await inTurns(withPlannedSteps(input, planned), signal)
  const stale = new Set(
    await inTurns(practiceConflictSteps(around, own), signal)
  )
  return own.filter(practice => !stale.has(practice.key))
}

/**
 * The practices of a recalculated preview that still stand beside the
 * option's games: league by league, those that meet neither a game nor a
 * practice kept for a league before it.
 */
async function standing(
  leagues: readonly PreparedPractices[],
  practices: readonly PlannedPractice[],
  planned: Omit<Planned, 'practices'>,
  signal?: AbortSignal
): Promise<PlannedPractice[]> {
  const kept: PlannedPractice[] = []
  for (const league of leagues) {
    const own = ofLeague(league, practices)
    if (own.length === 0) continue
    kept.push(
      ...(await fitting(league, own, { ...planned, practices: kept }, signal))
    )
  }
  return kept
}

/**
 * Places the practices of each option of a build on this device: option by
 * option and league by league, each run around the option's games and what the
 * runs before it placed. A recalculation's kept practices that still stand
 * hold their places in every run. An earlier league's run does not know a
 * later league's coach rule, so before a league's own run its kept practices
 * are checked again beside what the leagues before it have, as the server
 * checks them, and those that no longer fit are placed anew. When a run
 * breaks, every option answers that its practices failed, so options never
 * differ by where it broke; with no game in any option there is nothing left
 * to show, and the failure is thrown.
 */
export async function buildOptionPractices(
  {
    input,
    practices: leagues = [],
    practiceLimitMs = DEFAULT_LIMIT_MS,
    keep = { games: [], practices: [] }
  }: Pick<PreparedPreview, 'practices' | 'practiceLimitMs'> & {
    input: {
      divisions: Array<{ id: string; settings: { bufferMinutes: number } }>
    }
    keep?: Pick<Planned, 'games' | 'practices'>
  },
  options: ReadonlyArray<Pick<Planned, 'games'>>,
  /** Places one league's practices, as this platform does. */
  build: (
    input: PracticeInput,
    session: BuildSession
  ) => Promise<PracticeResult>,
  session: BuildSession = {}
): Promise<OptionPractices[]> {
  const { onProgress, onLimit, signal } = session
  const buffers = Object.fromEntries(
    input.divisions.map(({ id, settings }) => [id, settings.bufferMinutes])
  )
  const zones = Object.fromEntries(
    leagues.flatMap(league =>
      league.input.divisions.map(({ id, timezone }) => [id, timezone])
    )
  )
  const limit = new SharedLimit(practiceLimitMs)
  const built: OptionPractices[] = []
  /** The option being built, said of where there are several. */
  let named: { option?: number } = {}
  let workedMs = 0
  try {
    for (const [index, { games }] of options.entries()) {
      named = options.length > 1 ? { option: index + 1 } : {}
      workedMs = 0
      const planned = { games: [...keep.games, ...games], buffers, zones }
      let placed = await standing(leagues, keep.practices, planned, signal)
      const shortfalls: PracticeShortfall[] = []
      /** What the leagues built so far have, kept and new. */
      const before: PlannedPractice[] = []
      let placedAnew = false
      for (const league of leagues) {
        const about = {
          kind: 'phase-start' as const,
          phase: 'practices' as const,
          ...named,
          ...(leagues.length > 1 && { league: league.name })
        }
        onProgress?.(about)
        let own = ofLeague(league, placed)
        if (placedAnew && own.length > 0) {
          const unfit = new Set(own)
          const beside = { ...planned, practices: before }
          own = await fitting(league, own, beside, signal)
          for (const practice of own) unfit.delete(practice)
          placed = placed.filter(practice => !unfit.has(practice))
        }
        const around = await inTurns(
          withPlannedSteps(league.input, { ...planned, practices: placed }),
          signal
        )
        const result = await build(
          { ...around, ...limit.start() },
          {
            signal,
            onProgress: event => {
              onProgress?.(
                event.kind === 'phase-start' && event.phase === 'practices'
                  ? { ...event, ...about }
                  : event
              )
            },
            onLimit: async (reached: BuildLimit) => {
              workedMs += limit.stop()
              const decision = onLimit == null ? 'use' : await onLimit(reached)
              limit.answer(decision)
              return decision
            }
          }
        )
        workedMs += limit.stop()
        if (signal?.aborted === true) throw canceled()
        placed.push(...result.practices)
        before.push(...own, ...result.practices)
        placedAnew ||= result.practices.length > 0
        shortfalls.push(...result.shortfalls)
      }
      built.push({ practices: placed, shortfalls })
      onProgress?.({
        kind: 'phase',
        phase: 'practices',
        ms: workedMs,
        ...named
      })
    }
    return built
  } catch (error) {
    if (isCanceled(error, signal)) throw canceled()
    if (
      keep.games.length === 0 &&
      options.every(({ games }) => games.length === 0)
    )
      throw error
    onProgress?.({
      kind: 'phase',
      phase: 'practices',
      ms: workedMs,
      failed: true,
      ...named
    })
    return options.map(() => ({ failed: true }))
  }
}
