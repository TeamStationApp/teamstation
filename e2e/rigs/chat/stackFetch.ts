/** How long a request may wait for its answer before the log names it. */
const SLOW_MS = 30_000

/**
 * The fetch the messaging runner's stack API clients use. TeamStationClient
 * reports every request that gets no answer as "Cannot reach TeamStation",
 * dropping the cause; this writes the cause's code (ENOTFOUND, ECONNRESET,
 * ETIMEDOUT …) with the time, the method and the path (never the query or
 * headers) to the run's log, then fails as before; a request its caller
 * cancelled is logged as cancelled instead. A request still waiting
 * after 30 s is named once too, with its stack's host, since the client's
 * own deadline gives up on it without any error reaching here.
 */
export const stackFetch: typeof fetch = async (input, init) => {
  const url =
    typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.href
        : input.url
  const parsed = URL.canParse(url) ? new URL(url) : undefined
  const path = parsed?.pathname ?? url
  const method = init?.method ?? 'GET'
  const started = Date.now()
  const slow = setTimeout(() => {
    console.error(
      `${new Date().toISOString()} stack fetch still waiting: ${method} ${path} on ${parsed?.host ?? 'unknown host'} after ${Math.round((Date.now() - started) / 1000)} s`
    )
  }, SLOW_MS)
  try {
    return await fetch(input, init)
  } catch (error) {
    // A request its caller or the client's deadline aborted is no fault.
    if (
      (error as Error).name === 'AbortError' ||
      init?.signal?.aborted === true
    ) {
      console.error(
        `${new Date().toISOString()} stack fetch cancelled: ${method} ${path}`
      )
      throw error
    }
    const cause = (error as { cause?: { code?: string; message?: string } })
      .cause
    const line = `${new Date().toISOString()} stack fetch failed: ${method} ${path} ${cause?.code ?? ''} ${cause?.message ?? String(error)}`
    console.error(line)
    throw error
  } finally {
    clearTimeout(slow)
  }
}
