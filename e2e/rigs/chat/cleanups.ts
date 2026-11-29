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
