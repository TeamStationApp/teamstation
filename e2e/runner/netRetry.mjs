// Riding out short network blips: a step that failed on the network, before
// anything it asked for could have happened (or when asking again is
// harmless), is tried again after 5, 15 and then 30 seconds, each retry said.
// What it answers otherwise, a refusal or an error status, is never retried.

/** The waits before each retry: three retries, four tries in all. */
export const BACKOFF_MS = [5_000, 15_000, 30_000]

const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

/**
 * Runs `once` and, while `retryable` answers why for its outcome (`{ value }`
 * or `{ error }`), runs it again after the next of `delays`, telling `onRetry`
 * `{ attempt, of, waitMs, why }` first. Answers the last value, or throws the
 * last error, once `retryable` answers nothing or the delays run out.
 */
export async function withRetries(
  once,
  { retryable, delays = BACKOFF_MS, sleep = wait, onRetry = () => {} }
) {
  for (let attempt = 0; ; attempt++) {
    let outcome
    try {
      outcome = { value: await once() }
    } catch (error) {
      outcome = { error }
    }
    const why = attempt < delays.length ? retryable(outcome) : undefined
    if (!why) {
      if ('error' in outcome) throw outcome.error
      return outcome.value
    }
    onRetry({
      attempt: attempt + 1,
      of: delays.length,
      waitMs: delays[attempt],
      why
    })
    await sleep(delays[attempt])
  }
}

/** The error codes of a connection that broke or never came, on Node's fetch (undici) or its sockets. */
const NETWORK_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ECONNABORTED',
  'ETIMEDOUT',
  'EPIPE',
  'EAI_AGAIN',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT'
])

/** The error and its causes, outermost first. */
const chainOf = error => {
  const chain = []
  for (let at = error; at != null && chain.length < 5; at = at.cause)
    chain.push(at)
  return chain
}

/**
 * Why a fetch's rejection was the network's, or undefined: Node's
 * `fetch failed` and `terminated` (the body cut off), a timeout of
 * AbortSignal.timeout, or a cause carrying a connection's error code.
 */
export function networkFailure(error) {
  const chain = chainOf(error)
  const code = chain.map(at => at?.code).find(code => NETWORK_CODES.has(code))
  if (code != null) return code
  if (chain.some(at => at?.name === 'TimeoutError')) return 'timed out'
  if (
    error instanceof TypeError &&
    /^(fetch failed|terminated)$/.test(error.message)
  )
    return error.message
  return undefined
}

/** A gateway's answers that a moment later can be different: bad gateway, unavailable, gateway timeout. */
export const RETRY_STATUSES = new Set([502, 503, 504])

/** An error's message, with the cause's code or message when it says more (`fetch failed (ECONNRESET)`). */
export function describe(error) {
  const message = error instanceof Error ? error.message : String(error)
  const cause = error?.cause
  const more =
    cause?.code ?? (cause instanceof Error ? cause.message : undefined)
  return more == null || message.includes(more)
    ? message
    : `${message} (${more})`
}
