/**
 * Runs every cleanup in order, each even when an earlier one throws, then
 * throws the first failure: a scenario's browser or device session is closed
 * although writing its observations failed before it.
 */
export async function runCleanups(
  cleanups: Array<() => unknown>
): Promise<void> {
  let first: { error: unknown } | undefined
  for (const cleanup of cleanups) {
    try {
      await cleanup()
    } catch (error) {
      first ??= { error }
    }
  }
  if (first != null) throw first.error
}

/**
 * Runs `body`, then every cleanup. The body's own failure is what the
 * scenario reports: a cleanup that also fails is logged beside it, never in
 * its place. Only when the body passed does a cleanup failure fail the run.
 */
export async function withCleanups<T>(
  body: () => Promise<T>,
  cleanups: Array<() => unknown>
): Promise<T> {
  let result: T
  try {
    result = await body()
  } catch (error) {
    try {
      await runCleanups(cleanups)
    } catch (cleanupError) {
      console.error(
        `a cleanup after the scenario failed also failed: ${String(cleanupError)}`
      )
    }
    throw error
  }
  await runCleanups(cleanups)
  return result
}
