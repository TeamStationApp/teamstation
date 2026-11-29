/**
 * The fetch the messaging runner's stack API clients use. TeamStationClient
 * reports every request that gets no answer as "Cannot reach TeamStation",
 * dropping the cause; this writes the cause's code (ENOTFOUND, ECONNRESET,
 * ETIMEDOUT …) with the time, the method and the path (never the query or
 * headers) to the run's log, then fails as before.
 */
export const stackFetch: typeof fetch = async (input, init) => {
  try {
    return await fetch(input, init)
  } catch (error) {
    const cause = (error as { cause?: { code?: string; message?: string } })
      .cause
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url
    const path = URL.canParse(url) ? new URL(url).pathname : url
    const line = `${new Date().toISOString()} stack fetch failed: ${init?.method ?? 'GET'} ${path} ${cause?.code ?? ''} ${cause?.message ?? String(error)}`
    console.error(line)
    throw error
  }
}
