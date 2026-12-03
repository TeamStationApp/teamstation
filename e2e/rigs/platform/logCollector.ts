import { eventually } from '../../core/readback'
import { BlockedError } from '../../core/result'
import type { StackControl } from '../../core/spec'

/**
 * The stack's log collector (service `log-collector`), which the web build's
 * and the apps' error reporting send to, read through the stack's control
 * routes as every other stand-in is:
 *
 *   GET  /__e2e/logs/collector                → { origin, project }
 *        where the build sends: `<origin>/ingest/<project>` (JSON lines)
 *        and `<origin>/api/<project>/envelope` (the SDK's envelopes)
 *   POST /__e2e/logs/search { from, to, app, event, level }
 *                                            → { rows: [stored row, …] }
 *
 * A stored row is the collector's own: `D` its time (always its first key),
 * `A` the app, `I` its id, `N` the environment, `V` the app's version, `E`
 * the event, `L` the level, `P` the sanitized payload (`c`, the native
 * crash's class).
 */

/** One stored row, as far as these checks read it. */
export interface CollectorRow {
  D: string
  A: string
  I: string
  N: string
  V?: unknown
  E?: string
  L?: string
  P?: { c?: string } & Record<string, unknown>
}

export interface CollectorEndpoint {
  origin: string
  project: string
}

/** The text the web build's test error throws, which must never be stored. */
export const TEST_ERROR_TEXT = 'Sentry test error'

/**
 * Why a stored app error is not what the app should have sent: another
 * app, another environment, no version, `D` not first, or the test error's
 * own words stored. Empty when it is right.
 */
export function appErrorProblems(row: CollectorRow, app: string): string[] {
  const problems: string[] = []
  if (row.A !== app) problems.push(`app is ${String(row.A)}, not ${app}`)
  if (row.N !== 'development') {
    problems.push(`environment is ${String(row.N)}, not development`)
  }
  if (typeof row.V !== 'string' || row.V === '') {
    problems.push('no app version')
  }
  if (Object.keys(row)[0] !== 'D') problems.push('D is not the first key')
  if (JSON.stringify(row).includes(TEST_ERROR_TEXT)) {
    problems.push('the test error’s text was stored')
  }
  return problems
}

/** A control call's refusal because the route is not there: no collector. */
function noCollector(error: unknown): boolean {
  return / with (404|501)\b/.test(
    error instanceof Error ? error.message : String(error)
  )
}

const NO_COLLECTOR = 'lane 0: no log-collector on pool stacks'

/** Where the stack's collector takes rows, or blocked when it has none. */
export async function collectorEndpoint(
  control: Pick<StackControl, 'call'>
): Promise<CollectorEndpoint> {
  try {
    return (await control.call('GET', 'logs/collector')) as CollectorEndpoint
  } catch (error) {
    if (noCollector(error)) throw new BlockedError(NO_COLLECTOR)
    throw error
  }
}

/** The collector's app errors at `level` from `from` on, as stored. */
export async function storedAppErrors(
  control: Pick<StackControl, 'call'>,
  query: { from: string; app: string; level: string }
): Promise<CollectorRow[]> {
  try {
    const answer = (await control.call('POST', 'logs/search', {
      environment: 'development',
      from: query.from,
      to: new Date().toISOString(),
      app: query.app,
      event: 'app_error',
      level: query.level
    })) as { rows: CollectorRow[] }
    return answer.rows
  } catch (error) {
    if (noCollector(error)) throw new BlockedError(NO_COLLECTOR)
    throw error
  }
}

/**
 * Waits for a new app error at `level` (one whose id is not in `seen`, and
 * of `classification` when given), checks it, adds it to `seen` and answers
 * it. `from` is a few seconds early: a phone's clock can be behind.
 */
export async function newAppError(
  control: Pick<StackControl, 'call'>,
  query: {
    from: string
    app: string
    level: string
    seen: Set<string>
    classification?: string
  },
  timeoutMs = 30_000
): Promise<CollectorRow> {
  let found: CollectorRow | undefined
  let blocked: BlockedError | undefined
  await eventually(
    async () => {
      let rows: CollectorRow[]
      try {
        rows = await storedAppErrors(control, query)
      } catch (error) {
        if (!(error instanceof BlockedError)) throw error
        blocked = error
        return
      }
      found = rows.find(
        row =>
          !query.seen.has(row.I) &&
          (query.classification == null || row.P?.c === query.classification)
      )
      if (found == null) {
        const { app, level } = query
        throw new Error(`No indexed ${level} event from ${app}`)
      }
    },
    timeoutMs,
    1500
  )
  if (blocked != null) throw blocked
  const row = found!
  query.seen.add(row.I)
  const problems = appErrorProblems(row, query.app)
  if (problems.length > 0) {
    throw new Error(`The stored ${query.level} error: ${problems.join('; ')}`)
  }
  return row
}

/** A few seconds before now, as the collector's `from`. */
export function since(now = Date.now()): string {
  return new Date(now - 5000).toISOString()
}
