import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  causeCode,
  describeCause,
  fetchErrorMessage,
  fetchShowingCause,
  retryableFetchFailure,
  retryingFetch,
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

describe('a failed fetch sent again', function () {
  it('sends again what never reached the server, whatever its method', function () {
    for (const code of [
      'UND_ERR_CONNECT_TIMEOUT',
      'ECONNREFUSED',
      'ENOTFOUND',
      'EAI_AGAIN'
    ]) {
      expect(
        retryableFetchFailure(fetchFailed(code, 'x'), 'POST'),
        code
      ).equals(true)
    }
    // A refused connection on every address: an AggregateError, the code on its errors.
    const refused = new TypeError('fetch failed', {
      cause: Object.assign(
        new AggregateError([
          Object.assign(new Error('connect ECONNREFUSED'), {
            code: 'ECONNREFUSED'
          })
        ]),
        {}
      )
    })
    expect(causeCode(refused)).equals('ECONNREFUSED')
    expect(retryableFetchFailure(refused, 'PUT')).equals(true)
  })

  it('sends a read again after a lost connection, but never a write', function () {
    const reset = fetchFailed('ECONNRESET', 'socket hang up')
    expect(retryableFetchFailure(reset, 'GET')).equals(true)
    expect(retryableFetchFailure(reset, 'POST')).equals(false)
  })

  it('leaves a timeout of its own, or an error with no cause, as it is', function () {
    const timedOut = new DOMException(
      'The operation was aborted due to timeout',
      'TimeoutError'
    )
    expect(retryableFetchFailure(timedOut, 'GET')).equals(false)
    expect(retryableFetchFailure(new Error('nope'), 'GET')).equals(false)
    expect(causeCode(undefined)).equals(undefined)
  })
})

describe('a fetch that sends again what never reached the server', function () {
  /** A fetch that fails with `errors` in turn, then answers 200; it keeps each method it was asked. */
  function flaky(...errors: Error[]): {
    fetchFn: typeof fetch
    methods: string[]
  } {
    const methods: string[] = []
    const fetchFn = (async (_input: unknown, init?: RequestInit) => {
      methods.push(init?.method ?? 'GET')
      const next = errors.shift()
      if (next != null) throw next
      return new Response('{}')
    }) as unknown as typeof fetch
    return { fetchFn, methods }
  }
  const timeout = (): TypeError =>
    fetchFailed('UND_ERR_CONNECT_TIMEOUT', 'Connect Timeout Error')

  it('sends a sign-in again after its connect timed out, and a read after a reset', async function () {
    const post = flaky(timeout(), timeout())
    const answer = await retryingFetch(post.fetchFn, [1, 1])(
      'https://s/api/v1/sessions',
      { method: 'POST', body: '{}' }
    )
    expect(answer.status).equals(200)
    expect(post.methods).deep.equals(['POST', 'POST', 'POST'])
    const read = flaky(fetchFailed('ECONNRESET', 'socket hang up'))
    expect(
      (await retryingFetch(read.fetchFn, [1])('https://s/x')).status
    ).equals(200)
    expect(read.methods).deep.equals(['GET', 'GET'])
  })

  it('never sends a write twice after a reset, nor a stream body, and gives up when its waits are spent', async function () {
    const write = flaky(fetchFailed('ECONNRESET', 'socket hang up'))
    await retryingFetch(write.fetchFn, [1])('https://s/x', {
      method: 'PUT',
      body: '{}'
    }).catch(() => undefined)
    expect(write.methods).deep.equals(['PUT'])
    const stream = flaky(timeout())
    await retryingFetch(stream.fetchFn, [1])('https://s/x', {
      method: 'POST',
      body: new ReadableStream()
    }).catch(() => undefined)
    expect(stream.methods).deep.equals(['POST'])
    const spent = flaky(timeout(), timeout())
    let failure = ''
    await retryingFetch(
      spent.fetchFn,
      [1]
    )('https://s/x').catch((error: unknown) => {
      failure = fetchErrorMessage(error)
    })
    expect(spent.methods).has.length(2)
    expect(failure).contains('UND_ERR_CONNECT_TIMEOUT')
  })
})
