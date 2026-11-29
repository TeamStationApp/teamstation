import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import { stackFetch } from './stackFetch'

describe("the messaging runner's stack fetch", function () {
  const realFetch = globalThis.fetch
  const realError = console.error
  let logged: string[]

  beforeEach(function () {
    logged = []
    console.error = (...args: unknown[]) => {
      logged.push(args.map(String).join(' '))
    }
  })

  afterEach(function () {
    globalThis.fetch = realFetch
    console.error = realError
  })

  it('logs a network failure with its cause', async function () {
    globalThis.fetch = async () => {
      throw Object.assign(new TypeError('fetch failed'), {
        cause: { code: 'ECONNRESET', message: 'socket hang up' }
      })
    }
    let failure: unknown
    try {
      await stackFetch('https://e2e-31.teamstation.app/api/v1/chat?x=1', {
        method: 'POST'
      })
    } catch (error) {
      failure = error
    }
    expect(String(failure)).to.include('fetch failed')
    expect(logged).to.have.length(1)
    expect(logged[0]).to.include(
      'stack fetch failed: POST /api/v1/chat ECONNRESET'
    )
    expect(logged[0]).not.to.include('x=1')
  })

  it('names a request its caller cancelled as cancelled, not failed', async function () {
    const controller = new AbortController()
    globalThis.fetch = async () => {
      controller.abort()
      throw new DOMException('This operation was aborted', 'AbortError')
    }
    let failure: unknown
    try {
      await stackFetch('https://e2e-31.teamstation.app/api/v1/chat', {
        signal: controller.signal
      })
    } catch (error) {
      failure = error
    }
    expect((failure as Error).name).to.equal('AbortError')
    expect(logged).to.have.length(1)
    expect(logged[0]).to.include('stack fetch cancelled: GET /api/v1/chat')
    expect(logged[0]).not.to.include('failed')
  })
})
