/**
 * Node's fetch rejects a request that never got an answer with a bare
 * "fetch failed" TypeError, the real error (ECONNRESET, ENOTFOUND,
 * UND_ERR_CONNECT_TIMEOUT, ...) in its `cause`. These put that cause's code
 * and message into the message a lane reads, and nothing else of it: no
 * request, its headers or its body.
 */

/** The longest cause message shown; a longer one is cut. */
const CAUSE_TEXT = 200

/** A cause's code and message, as "CODE: message", or '' for none. */
export function describeCause(cause: unknown): string {
  if (cause == null) return ''
  if (typeof cause === 'string') return cause.slice(0, CAUSE_TEXT)
  if (typeof cause !== 'object') return ''
  const { code, message, errors } = cause as {
    code?: unknown
    message?: unknown
    errors?: unknown
  }
  let text = typeof message === 'string' ? message : ''
  // A connection refused on every address is an AggregateError with no
  // message of its own: its first error's says what happened.
  if (text === '' && Array.isArray(errors) && errors.length > 0) {
    const first = errors[0] as { message?: unknown } | null
    if (typeof first?.message === 'string') text = first.message
  }
  text = text.slice(0, CAUSE_TEXT)
  const shownCode =
    typeof code === 'string' || typeof code === 'number' ? String(code) : ''
  if (shownCode !== '' && text !== '' && !text.includes(shownCode))
    return `${shownCode}: ${text}`
  return text !== '' ? text : shownCode
}

/**
 * `error` with its cause in its message, "fetch failed (ECONNRESET: socket
 * hang up)", of the same class and with the same cause; any error without
 * a cause to show, or that shows it already, is returned as it is.
 */
export function withFetchCause(error: unknown): unknown {
  if (!(error instanceof Error) || error.cause == null) return error
  const cause = describeCause(error.cause)
  if (cause === '' || error.message.includes(cause)) return error
  const message = `${error.message} (${cause})`
  const shown =
    error instanceof TypeError
      ? new TypeError(message, { cause: error.cause })
      : new Error(message, { cause: error.cause })
  shown.name = error.name
  return shown
}

/** A fetch rejection as one line: its message, and its cause when it has one. */
export function fetchErrorMessage(error: unknown): string {
  const shown = withFetchCause(error)
  return shown instanceof Error ? shown.message : String(shown)
}

/** `fetchFn(input, init)`, rejecting as it does but with the cause in the message. */
export async function fetchShowingCause(
  input: string | URL | Request,
  init?: RequestInit,
  fetchFn: typeof fetch = fetch
): Promise<Response> {
  try {
    return await fetchFn(input, init)
  } catch (error) {
    throw withFetchCause(error)
  }
}

/** The code of the error behind a failed fetch: its cause's, or the first of a refused connection's errors. */
export function causeCode(error: unknown): string | undefined {
  const cause = (error as { cause?: unknown } | null)?.cause
  if (cause == null || typeof cause !== 'object') return undefined
  const { code, errors } = cause as { code?: unknown; errors?: unknown }
  if (typeof code === 'string') return code
  if (Array.isArray(errors)) {
    const first = (errors[0] as { code?: unknown } | null)?.code
    if (typeof first === 'string') return first
  }
  return undefined
}

/**
 * Failures before the request was sent: no connection (refused, unreachable,
 * no address yet), or a connection whose TLS handshake did not finish in
 * time, which undici reports as a connect timeout. The server never saw the
 * request, so sending it again cannot do anything twice.
 */
const NEVER_SENT = new Set([
  'UND_ERR_CONNECT_TIMEOUT',
  'ECONNREFUSED',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'EAI_AGAIN'
])
/** A connection lost after the request may have been sent: safe to send again only when reading. */
const LOST_AFTER_SENDING = new Set(['ECONNRESET', 'UND_ERR_SOCKET', 'EPIPE'])

/** Whether a failed fetch may be sent again: never sent, or a read whose connection was lost. */
export function retryableFetchFailure(error: unknown, method: string): boolean {
  const code = causeCode(error)
  if (code == null) return false
  if (NEVER_SENT.has(code)) return true
  return method.toUpperCase() === 'GET' && LOST_AFTER_SENDING.has(code)
}

/** A request body that can be sent again as it is: none, text, bytes, a form or a blob, never a stream. */
function replayable(input: unknown, init: RequestInit | undefined): boolean {
  if (
    typeof Request !== 'undefined' &&
    input instanceof Request &&
    input.body != null
  )
    return false
  const body = init?.body
  return (
    body == null ||
    typeof body === 'string' ||
    body instanceof Uint8Array ||
    body instanceof ArrayBuffer ||
    body instanceof URLSearchParams ||
    (typeof FormData !== 'undefined' && body instanceof FormData) ||
    (typeof Blob !== 'undefined' && body instanceof Blob)
  )
}

/**
 * `fetchFn`, sending a request again after `waitsMs` when it failed in a way
 * `retryableFetchFailure` says is safe: never sent, or a read whose
 * connection was lost. A body that cannot be sent twice (a stream) is not
 * sent again, and any other failure rejects as it did.
 */
export function retryingFetch(
  fetchFn: typeof fetch,
  waitsMs: readonly number[]
): typeof fetch {
  return async (input: string | URL | Request, init?: RequestInit) => {
    const method =
      init?.method ??
      (typeof Request !== 'undefined' && input instanceof Request
        ? input.method
        : 'GET')
    for (let attempt = 0; ; attempt++) {
      try {
        return await fetchFn(input, init)
      } catch (error) {
        const wait = waitsMs[attempt]
        if (
          wait == null ||
          !replayable(input, init) ||
          !retryableFetchFailure(error, method)
        )
          throw error
        await new Promise(resolve => setTimeout(resolve, wait))
      }
    }
  }
}
