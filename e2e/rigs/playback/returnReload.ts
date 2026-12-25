import type { StackControl } from '../../core/spec'
import { PHONE_APP } from '../platform/analyticsRows'
import type { CollectorRow } from '../platform/logCollector'
import { STEP_RULES } from './verdict'

/**
 * How long a returning picture may take to play on, when its player may have
 * failed while the app was away and loaded its stream again. The longer limit
 * is given on the player's own word alone: the `playback_recovery` event the
 * app sends to the stack's log collector (`POST /__e2e/logs/search`), never
 * on what the picture looked like.
 */

/** The limit of a picture whose stream was loaded again after the return. */
export const RELOADED_BUDGET_MS = 10_000
/** How far the phone's clock may be from this machine's and still be matched. */
export const CLOCK_APART_MS = 5000

const EVENTS = ['app_foreground', 'playback_recovery'] as const

export interface ReturnLimit {
  budgetMs: number
  /** Which limit applies and what it rests on, for the log. */
  why: string
  /** What fails the step whatever its time. */
  reasons: string[]
  /** When the stream was loaded again, by this machine's clock; null when it was not. */
  reloadedAtMs: number | null
}

const timeOf = (row: CollectorRow): number => Date.parse(row.D)
const nameOf = (row: CollectorRow): string => String(row.P?.rk)

/**
 * The limit of one return, from the events the phone stored around it. Every
 * event carries the phone's own time, so a reload is placed against the
 * phone's own `app_foreground` of this return: it counts when it came after
 * that and before the picture ran at real speed (`startMs` after the app was
 * shown). One from the join, or from another step or video, does not.
 */
export function returnLimit(seen: {
  rows: readonly CollectorRow[]
  videoId: string
  /** When the app was on the screen again, by this machine's clock. */
  shownAtMs: number
  /** When the picture ran at real speed, from `shownAtMs`; null if it never did. */
  startMs: number | null
}): ReturnLimit {
  const { rows, videoId, shownAtMs, startMs } = seen
  const recoveries = rows.filter(
    row => row.E === 'playback_recovery' && row.P?.vi === videoId
  )
  const reasons = recoveries.some(row => nameOf(row) === 'stall_reload')
    ? [
        'was loaded again by the black-picture rule, which is the iPhone’s alone'
      ]
    : []
  const short = (why: string): ReturnLimit => ({
    budgetMs: STEP_RULES.startBudgetMs,
    why: `${STEP_RULES.startBudgetMs} ms: ${why}`,
    reasons,
    reloadedAtMs: null
  })
  const apart = (row: CollectorRow): number => Math.abs(timeOf(row) - shownAtMs)
  const front = rows
    .filter(row => row.E === 'app_foreground' && apart(row) <= CLOCK_APART_MS)
    .sort((a, b) => apart(a) - apart(b))[0]
  if (front == null)
    return short('the stack holds no app_foreground of this return')
  const frontMs = timeOf(front)
  const clocks = `the phone’s app_foreground is ${frontMs - shownAtMs} ms from the app being shown`
  const reload = recoveries.find(
    row =>
      nameOf(row) === 'reload' &&
      timeOf(row) >= frontMs &&
      timeOf(row) <= frontMs + (startMs ?? Infinity)
  )
  if (reload == null)
    return short(
      `no playback_recovery between this return and the start; ${clocks}`
    )
  return {
    budgetMs: RELOADED_BUDGET_MS,
    why: `${RELOADED_BUDGET_MS} ms: playback_recovery (reload) ${timeOf(reload) - frontMs} ms after the return; ${clocks}`,
    reasons,
    // The app comes to the front about as it is shown: the clocks' difference
    // goes with the phone's own event.
    reloadedAtMs: shownAtMs + timeOf(reload) - frontMs
  }
}

/**
 * `returnLimit` from the stack's log collector, asked once the watch has
 * ended. Events arrive in batches some seconds late, so it asks again until
 * a reload is found or `waitMs` is up. A search that fails gives the short
 * limit and says so.
 */
export async function askReturnLimit(
  control: Pick<StackControl, 'call'>,
  seen: Omit<Parameters<typeof returnLimit>[0], 'rows'>,
  { waitMs = 10_000, everyMs = 2000 } = {}
): Promise<ReturnLimit> {
  const until = Date.now() + waitMs
  for (;;) {
    let limit: ReturnLimit
    try {
      const rows: CollectorRow[] = []
      for (const event of EVENTS) {
        const answer = (await control.call('POST', 'logs/search', {
          environment: 'development',
          from: new Date(seen.shownAtMs - CLOCK_APART_MS).toISOString(),
          to: new Date(Date.now() + CLOCK_APART_MS).toISOString(),
          app: PHONE_APP,
          event
        })) as { rows: CollectorRow[] }
        rows.push(...answer.rows)
      }
      limit = returnLimit({ ...seen, rows })
    } catch (error) {
      limit = {
        budgetMs: STEP_RULES.startBudgetMs,
        why: `${STEP_RULES.startBudgetMs} ms: the stack’s events could not be searched: ${String(error).slice(0, 200)}`,
        reasons: [],
        reloadedAtMs: null
      }
    }
    if (
      limit.budgetMs === RELOADED_BUDGET_MS ||
      limit.reasons.length > 0 ||
      Date.now() >= until
    )
      return limit
    await new Promise(resolve => setTimeout(resolve, everyMs))
  }
}
