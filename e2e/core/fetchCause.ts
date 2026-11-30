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
