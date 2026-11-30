import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  describeCause,
  fetchErrorMessage,
  fetchShowingCause,
  withFetchCause
} from './fetchCause'

/** Node's fetch failing as undici does: "fetch failed", the real error its cause. */
function fetchFailed(code: string, message: string): TypeError {
  const cause = Object.assign(new Error(message), { code })
  return new TypeError('fetch failed', { cause })
}

/** A fetch that rejects every request with `error`, keeping what each sent. */
function rejecting(error: unknown): {
  fetchFn: typeof fetch
  sent: RequestInit[]
} {
  const sent: RequestInit[] = []
  const fetchFn = (async (_url: unknown, init?: RequestInit) => {
    sent.push(init ?? {})
    throw error
  }) as unknown as typeof fetch
  return { fetchFn, sent }
}

describe('a fetch rejection’s cause', function () {
  it('shows the code and message of the error that failed the request', function () {
    expect(
      fetchErrorMessage(fetchFailed('ECONNRESET', 'socket hang up'))
    ).equals('fetch failed (ECONNRESET: socket hang up)')
    expect(
      fetchErrorMessage(
        fetchFailed('ENOTFOUND', 'getaddrinfo ENOTFOUND stack.example.test')
      )
    ).equals('fetch failed (getaddrinfo ENOTFOUND stack.example.test)')
    expect(
      fetchErrorMessage(
        fetchFailed('UND_ERR_CONNECT_TIMEOUT', 'Connect Timeout Error')
      )
    ).equals('fetch failed (UND_ERR_CONNECT_TIMEOUT: Connect Timeout Error)')
  })

  it("reads a refused connection's AggregateError, a code alone, and a long message cut", function () {
    const refused = Object.assign(
      new AggregateError([new Error('connect ECONNREFUSED 127.0.0.1:9')], ''),
      { code: 'ECONNREFUSED' }
    )
    expect(describeCause(refused)).equals('connect ECONNREFUSED 127.0.0.1:9')
    expect(describeCause({ code: 'UND_ERR_SOCKET' })).equals('UND_ERR_SOCKET')
    expect(describeCause('plain')).equals('plain')
    expect(describeCause(null)).equals('')
    expect(describeCause(42)).equals('')
    expect(describeCause({ message: 'x'.repeat(500) })).has.length(200)
  })

  it('keeps the error’s class, name and cause, and leaves one without a cause alone', function () {
    const failed = fetchFailed('ECONNRESET', 'socket hang up')
    const shown = withFetchCause(failed) as TypeError
    expect(shown).instanceOf(TypeError)
    expect(shown.name).equals('TypeError')
    expect(shown.cause).equals(failed.cause)
    expect(withFetchCause(shown)).equals(shown)
    const timeout = new DOMException('The operation timed out.', 'TimeoutError')
    expect(withFetchCause(timeout)).equals(timeout)
    const plain = new Error('nope')
    expect(withFetchCause(plain)).equals(plain)
    expect(withFetchCause('text')).equals('text')
    expect(fetchErrorMessage('text')).equals('text')
    const other = new RangeError('bad', { cause: { code: 'E1', message: 'm' } })
    const otherShown = withFetchCause(other) as Error
    expect(otherShown.message).equals('bad (E1: m)')
    expect(otherShown.name).equals('RangeError')
  })

  it('rejects as the fetch did, the cause in the message and no request header in it', async function () {
    const { fetchFn, sent } = rejecting(
      fetchFailed('ECONNRESET', 'socket hang up')
    )
    let failure: unknown
    await fetchShowingCause(
      'https://stack.example.test/x',
      { headers: { authorization: 'Bearer secret-token' } },
      fetchFn
    ).catch((error: unknown) => {
      failure = error
    })
    expect(failure).instanceOf(TypeError)
    expect(String(failure)).equals(
      'TypeError: fetch failed (ECONNRESET: socket hang up)'
    )
    expect(String(failure)).not.includes('secret-token')
    expect(sent).has.length(1)
    const ok = await fetchShowingCause(
      'https://stack.example.test/x',
      undefined,
      async () => new Response('{}')
    )
    expect(ok.status).equals(200)
  })
})
