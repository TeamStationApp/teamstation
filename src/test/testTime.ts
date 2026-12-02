/**
 * Time in tests. Paul's rule: a test waits on the condition it needs, never
 * on a timer that guesses how long the condition takes. Where a fixed
 * wall-clock budget is itself what a test checks, the budget is scaled by
 * TS_TEST_TIME_SCALE, which a slower machine sets above 1 (the commit
 * gate's droplet sets 2).
 */

/** TS_TEST_TIME_SCALE, or 1 when it is not set to a positive number. */
export function testTimeScale(
  env: Record<string, string | undefined> = process.env
): number {
  const scale = Number(env.TS_TEST_TIME_SCALE ?? 1)
  return Number.isFinite(scale) && scale > 0 ? scale : 1
}

/** A wall-clock budget of `ms` on this machine, scaled by TS_TEST_TIME_SCALE. */
export function scaledBudgetMs(
  ms: number,
  env: Record<string, string | undefined> = process.env
): number {
  return ms * testTimeScale(env)
}

export interface EventuallyOptions {
  /** How long to keep looking; generous, since it costs only a failing run. */
  timeoutMs?: number
  pollMs?: number
}

/**
 * `read()`'s answer once `done` holds for it, read again every `pollMs`.
 * After `timeoutMs` it fails, naming `what` and the last answer.
 */
export async function eventually<T>(
  what: string,
  read: () => Promise<T>,
  done: (value: T) => boolean,
  { timeoutMs = 20_000, pollMs = 25 }: EventuallyOptions = {}
): Promise<T> {
  const until = Date.now() + timeoutMs
  for (;;) {
    const value = await read()
    if (done(value)) return value
    if (Date.now() >= until)
      throw new Error(
        `${what}: not so after ${timeoutMs} ms; last ${JSON.stringify(value)}`
      )
    await new Promise(resolve => setTimeout(resolve, pollMs))
  }
}
