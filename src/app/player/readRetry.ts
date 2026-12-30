/**
 * When a failed read of a game's clock or of a video's wall timeline is
 * asked again, and how long after.
 */
import { errorStatus, HttpError } from '../../common/errors'

/** How often a live video's timeline is asked for the points it has gained. */
export const WALL_POLL_MS = 4000

/**
 * The longest wait before a failed read is asked again. Consecutive failures
 * double the wait from `WALL_POLL_MS` up to this (`retryDelayMs`), and a
 * device with no signal waits about this long (spread ±25%) unless it comes
 * back sooner.
 */
export const GAME_CLOCK_RETRY_CAP_MS = 60_000

/**
 * Whether a failed request may answer if asked again: no answer at all (the
 * network, a deadline), the server's own failure, or a rate limit. A refusal
 * (a guest, a non-member, a game that is gone) answers the same next time,
 * and so does an answer the client could not read (not an `HttpError`).
 */
export function retryable(error: unknown): boolean {
  if (!(error instanceof HttpError)) return false
  const status = errorStatus[error.code]
  return status === 0 || status === 429 || status >= 500
}

/** `ms` spread ±25%, so clients that waited together do not ask together. */
export function spreadMs(
  ms: number,
  random: () => number = Math.random
): number {
  return Math.round(ms * (0.75 + 0.5 * random()))
}

/**
 * The wait before a read that failed `failures` times in a row is asked
 * again: `WALL_POLL_MS`, doubling with each failure up to
 * `GAME_CLOCK_RETRY_CAP_MS`, spread ±25% so clients that failed together do
 * not ask together. A rate limit's own wait (`retryAfterSec`) is the least.
 */
export function retryDelayMs(
  failures: number,
  error?: unknown,
  random: () => number = Math.random
): number {
  const spread = spreadMs(
    Math.min(
      WALL_POLL_MS * 2 ** Math.max(0, failures - 1),
      GAME_CLOCK_RETRY_CAP_MS
    ),
    random
  )
  const details: unknown = error instanceof HttpError ? error.details : null
  const retryAfterSec =
    error instanceof HttpError &&
    error.code === 'rateLimited' &&
    typeof details === 'object' &&
    details != null &&
    'retryAfterSec' in details &&
    typeof details.retryAfterSec === 'number'
      ? details.retryAfterSec
      : 0
  return Math.max(spread, retryAfterSec * 1000)
}
