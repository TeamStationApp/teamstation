import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  BACKOFF_MS,
  describe as describeError,
  networkFailure,
  RETRY_STATUSES,
  withRetries
} from './netRetry.mjs'

describe('withRetries', () => {
  it('tries again after 5, 15 and 30 seconds while the outcome is retryable, saying each', async () => {
    const slept = []
    const retries = []
    let calls = 0
    const value = await withRetries(
      async () => {
        if (++calls < 3) throw new TypeError('fetch failed')
        return 'ok'
      },
      {
        retryable: ({ error }) => (error == null ? undefined : 'blip'),
        sleep: async ms => slept.push(ms),
        onRetry: retry => retries.push(retry)
      }
    )
    assert.equal(value, 'ok')
    assert.equal(calls, 3)
    assert.deepEqual(slept, [5000, 15000])
    assert.deepEqual(retries, [
      { attempt: 1, of: 3, waitMs: 5000, why: 'blip' },
      { attempt: 2, of: 3, waitMs: 15000, why: 'blip' }
    ])
    assert.deepEqual(BACKOFF_MS, [5000, 15000, 30000])
  })

  it('answers or throws at once when the outcome is not retryable', async () => {
    let calls = 0
    await assert.rejects(
      withRetries(
        async () => {
          calls++
          return Promise.reject(new Error('404'))
        },
        {
          retryable: () => undefined,
          sleep: async () => {}
        }
      ),
      /404/
    )
    assert.equal(calls, 1)
    assert.deepEqual(
      await withRetries(async () => ({ code: 1 }), {
        retryable: ({ value }) => (value.code === 255 ? 'x' : undefined)
      }),
      { code: 1 }
    )
  })

  it('stops after three retries, throwing the last error or answering the last value', async () => {
    let calls = 0
    const slept = []
    await assert.rejects(
      withRetries(async () => Promise.reject(new Error(`try ${++calls}`)), {
        retryable: () => 'blip',
        sleep: async ms => slept.push(ms)
      }),
      /^Error: try 4$/
    )
    assert.equal(calls, 4)
    assert.deepEqual(slept, [5000, 15000, 30000])
    let n = 0
    assert.deepEqual(
      await withRetries(async () => ({ code: 255, n: ++n }), {
        retryable: () => 'blip',
        sleep: async () => {}
      }),
      { code: 255, n: 4 }
    )
  })
})

describe('networkFailure', () => {
  const withCause = (message, cause) =>
    Object.assign(new TypeError(message), { cause })

  it("names a fetch's network rejections", () => {
    assert.equal(
      networkFailure(
        withCause(
          'fetch failed',
          Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })
        )
      ),
      'ECONNRESET'
    )
    assert.equal(
      networkFailure(
        withCause(
          'fetch failed',
          Object.assign(new Error('Connect Timeout Error'), {
            code: 'UND_ERR_CONNECT_TIMEOUT'
          })
        )
      ),
      'UND_ERR_CONNECT_TIMEOUT'
    )
    assert.equal(networkFailure(new TypeError('fetch failed')), 'fetch failed')
    assert.equal(networkFailure(new TypeError('terminated')), 'terminated')
    assert.equal(
      networkFailure(
        new DOMException(
          'The operation was aborted due to timeout',
          'TimeoutError'
        )
      ),
      'timed out'
    )
  })

  it('does not name anything else', () => {
    assert.equal(
      networkFailure(new SyntaxError('Unexpected token < in JSON')),
      undefined
    )
    assert.equal(
      networkFailure(new TypeError('x is not a function')),
      undefined
    )
    assert.equal(networkFailure(new Error('Mason answered 404')), undefined)
    assert.equal(networkFailure(undefined), undefined)
    assert.deepEqual([...RETRY_STATUSES], [502, 503, 504])
  })

  it("describes an error with its cause's code", () => {
    assert.equal(
      describeError(
        withCause(
          'fetch failed',
          Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })
        )
      ),
      'fetch failed (ECONNRESET)'
    )
    assert.equal(describeError(new Error('plain')), 'plain')
    assert.equal(describeError('text'), 'text')
  })
})
