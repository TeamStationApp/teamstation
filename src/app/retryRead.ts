import { type HttpError, isTransient } from '../common/errors'
import { backoffDelay, type RejoinClock } from './player/liveRejoin'

/** The wait before the second try; each one after it is twice as long. */
export const FIRST_WAIT_MS = 1000
const LONGEST_WAIT_MS = 4000
/** The waits together: 1, 2 and 4 seconds, so four requests at most. */
const WAITS_MS = 7000
/**
 * No try is scheduled for later than this after the first: a dead link is slow
 * to fail. One scheduled in time still runs when its timer fires late, as
 * after the device slept: whoever wakes it gets a fresh answer rather than an
 * old failure. It is the last, and it ends, by the client's own deadline
 * (`REQUEST_DEADLINE_MS`).
 */
const LAST_TRY_MS = 15_000
/**
 * Each wait is up to this much longer, so that clients that failed together
 * do not ask again together: the outbox's own share (`sync/outbox.ts`).
 */
export const JITTER = 0.2

/** The timer the waits run on, replaceable in a test. */
export interface RetryClock extends RejoinClock {
  now: () => number
}

export const realClock: RetryClock = {
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: timer => {
    clearTimeout(timer as ReturnType<typeof setTimeout>)
  },
  now: () => Date.now()
}

/** The least wait a rate limit asks for; nothing for any other failure. */
export function rateLimitWait(error: unknown): number {
  const { code, details } = error as HttpError
  if (code !== 'rateLimited') return 0
  const asked = (details as { retryAfterSec?: unknown } | undefined)
    ?.retryAfterSec
  return typeof asked === 'number' ? asked * 1000 : 0
}

/**
 * The wait after a failure, before its jitter, having waited `waits` times
 * already. Undefined when another try would not help, or would come after the
 * longest wait here.
 */
function waitAfter(error: unknown, waits: number): number | undefined {
  if (!isTransient(error)) return undefined
  const wait = backoffDelay(waits, FIRST_WAIT_MS, LONGEST_WAIT_MS, WAITS_MS)
  if (wait == null) return undefined
  const least = rateLimitWait(error)
  return least > LONGEST_WAIT_MS ? undefined : Math.max(wait, least)
}

/**
 * Reads at once, and again after 1, 2 and 4 seconds while the failure is one
 * that asking again may mend (`isTransient`). Tells `loaded` or `failed`, once
 * between them, how it ended. The function returned stops it: the wait is
 * dropped, and so is an answer still on its way. With `once`, the first
 * failure is the end.
 */
export function readWithRetry<T>(
  read: () => Promise<T>,
  told: { loaded: (value: T) => void; failed: (error: unknown) => void },
  options: { clock?: RetryClock; random?: () => number; once?: boolean } = {}
): () => void {
  const { clock = realClock, random = Math.random, once = false } = options
  const startedAt = clock.now()
  let timer: unknown
  let waits = 0
  let stopped = false

  const attempt = (): void => {
    timer = undefined
    read().then(
      value => {
        if (!stopped) told.loaded(value)
      },
      (error: unknown) => {
        if (stopped) return
        const least = once ? undefined : waitAfter(error, waits)
        const wait = least == null ? undefined : least * (1 + random() * JITTER)
        if (wait == null || clock.now() - startedAt + wait > LAST_TRY_MS) {
          told.failed(error)
          return
        }
        waits += 1
        timer = clock.setTimeout(attempt, wait)
      }
    )
  }
  attempt()

  return () => {
    stopped = true
    if (timer !== undefined) clock.clearTimeout(timer)
    timer = undefined
  }
}
