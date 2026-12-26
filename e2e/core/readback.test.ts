import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import {
  GAME_SOCKET_PROTOCOL,
  PROTOCOL_HEADER
} from '../../src/common/gameSocket'
import { SCORING_FEATURES } from '../../src/common/scoring/actions'
import { SCORING_FEATURE_HEADER } from '../../src/common/scoring/teamRecord'
import { readJson } from './readback'
import { isAssertion } from './result'

/** Node's fetch failing as undici does: "fetch failed", the real error its cause. */
function fetchFailed(code: string, message: string): TypeError {
  return new TypeError('fetch failed', {
    cause: Object.assign(new Error(message), { code })
  })
}

describe('readJson', () => {
  const real = globalThis.fetch
  afterEach(() => {
    globalThis.fetch = real
  })

  /** Answers `status` with `{ ok: true }`, keeping what each request sent. */
  function answering(status: number): Array<{ url: string; headers: Headers }> {
    const seen: Array<{ url: string; headers: Headers }> = []
    globalThis.fetch = (async (url: URL, init: RequestInit) => {
      seen.push({ url: String(url), headers: new Headers(init.headers) })
      return new Response(JSON.stringify({ ok: true }), { status })
    }) as typeof fetch
    return seen
  }

  it("reads as this checkout's app, naming the scoring records it reads", async function () {
    const seen = answering(200)
    expect(
      await readJson('https://stack.example.test', '/api/v1/games/g1/events', {
        headers: { authorization: 'Bearer t' }
      })
    ).deep.equals({ ok: true })
    expect(seen[0].url).equals(
      'https://stack.example.test/api/v1/games/g1/events'
    )
    expect(seen[0].headers.get(SCORING_FEATURE_HEADER)).equals(SCORING_FEATURES)
    expect(seen[0].headers.get(PROTOCOL_HEADER)).equals(
      String(GAME_SOCKET_PROTOCOL)
    )
    expect(seen[0].headers.get('authorization')).equals('Bearer t')
  })

  it('keeps a feature list and protocol the caller names, and fails on a refusal', async function () {
    const seen = answering(409)
    let failed: unknown
    try {
      await readJson('https://stack.example.test', '/x', {
        headers: { [SCORING_FEATURE_HEADER]: 'old', [PROTOCOL_HEADER]: '4' }
      })
    } catch (error) {
      failed = error
    }
    expect(String(failed)).includes('answered 409, not the stored state')
    // A refusal the read-back saw is a failed check, not a broken test.
    expect(isAssertion(failed as Error)).equals(true)
    expect(seen[0].headers.get(SCORING_FEATURE_HEADER)).equals('old')
    expect(seen[0].headers.get(PROTOCOL_HEADER)).equals('4')
  })

  it('names the cause of a read-back that got no answer', async function () {
    globalThis.fetch = async () => {
      throw fetchFailed('UND_ERR_CONNECT_TIMEOUT', 'Connect Timeout Error')
    }
    let failed: unknown
    try {
      await readJson('https://stack.example.test', '/x')
    } catch (error) {
      failed = error
    }
    expect(String(failed)).equals(
      'TypeError: fetch failed (UND_ERR_CONNECT_TIMEOUT: Connect Timeout Error)'
    )
  })
})
