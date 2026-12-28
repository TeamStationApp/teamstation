import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  testPasswordCosts,
  testPasswordParameters
} from '../test/passwordFixtures'
import { TeamStationClient } from './api'
import { HttpError, unauthorized } from './errors'
import type { PasswordKdf } from './passwordProtocol'
import { userIdOfGumbo } from './userId'

/**
 * A client whose fake server answers the password routes for one account,
 * whose saved client parameters are `saved` (its server parameters four times
 * the iterations). Every request's route and body is kept in `calls`, and
 * `onRequest` runs at each. `signIns` is how each sign-in in turn is answered:
 * a refusal, or 'offline' for a lost connection. Past its end they succeed.
 */
function fakePasswordServer(
  saved: Record<string, unknown> & { iterations: number },
  passwordKdf: PasswordKdf,
  {
    signIns = [],
    onRequest
  }: {
    signIns?: Array<HttpError | 'offline'>
    onRequest?: () => void
  } = {}
): {
  api: TeamStationClient
  calls: Array<{ route: string; body: Record<string, unknown> }>
  account: { passwordNeedsUpgrade: boolean; newPasswordSalt?: string }
} {
  const calls: Array<{ route: string; body: Record<string, unknown> }> = []
  const account = {
    user: {
      id: userIdOfGumbo(101),
      gumboId: null,
      displayName: 'Demo',
      isAdmin: false,
      avatarUrl: null
    },
    emails: [],
    hasPassword: true,
    passwordParameters: {
      client: saved,
      server: { ...testPasswordParameters, iterations: saved.iterations * 4 }
    },
    newPasswordSalt: 'ff'.repeat(16) as string | undefined,
    passwordNeedsUpgrade: false
  }
  const api = new TeamStationClient({
    baseUrl: 'https://example.com/api/v1',
    passwordCosts: testPasswordCosts,
    passwordTargetMs: Number.MIN_VALUE,
    passwordKdf,
    fetch: async (input, init) => {
      const route =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url
      const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}')
      calls.push({ route, body })
      onRequest?.()
      if (route.endsWith('/auth/password')) {
        const refusal = signIns.shift()
        if (refusal === 'offline') throw new TypeError('Failed to fetch')
        if (refusal != null)
          return new Response(JSON.stringify(refusal.toApiError()), {
            status: refusal.status
          })
      }
      return new Response(
        JSON.stringify(
          route.endsWith('/parameters')
            ? saved
            : route.endsWith('/auth/password')
              ? { token: 'fixture', expiresAt: 'date', user: account.user }
              : route.endsWith('/reset')
                ? { requestId: 'id', email: 'a@example.com' }
                : account
        )
      )
    }
  })
  return { api, calls, account }
}

describe('password API client', () => {
  it('cancels password submission when leaving during each preparation or hashing step', async () => {
    for (const stage of ['start', 'calibration', 'account', 'current', 'new']) {
      const controller = new AbortController()
      const cancelAt = (step: string): void => {
        if (stage === step) controller.abort()
      }
      const { api: client, calls } = fakePasswordServer(
        { ...testPasswordParameters },
        async password => {
          cancelAt(password === 'current password' ? 'current' : 'new')
          return 'ab'.repeat(32)
        },
        {
          onRequest: () => {
            cancelAt('account')
          }
        }
      )
      cancelAt('start')
      const preparation = Promise.resolve().then(() => {
        cancelAt('calibration')
        return testPasswordCosts
      })
      try {
        await client.setAccountPassword(
          'invented valid password',
          'current password',
          undefined,
          preparation,
          controller.signal
        )
        expect.fail('submitted after cancellation')
      } catch (error) {
        expect(String(error), stage).includes('Password change cancelled')
      }
      expect(
        calls.filter(call => call.route.endsWith('/me/account/password')),
        stage
      ).deep.equals([])
    }
  })
  it('sends only client proofs and chosen parameters, honoring saved costs for old passwords', async () => {
    const derived: Array<{ password: string; iterations: number }> = []
    const {
      api: client,
      calls,
      account
    } = fakePasswordServer(
      { ...testPasswordParameters, iterations: 3 },
      async (password, p) => {
        derived.push({ password, iterations: p.iterations })
        return 'ab'.repeat(32)
      }
    )
    await client.setAccountPassword(
      'new invented password',
      'current invented password'
    )
    expect(derived.map(d => d.iterations)).deep.equals([6, 3, 6])
    expect(calls[1].body).deep.equals({
      clientHash: 'ab'.repeat(32),
      currentClientHash: 'ab'.repeat(32),
      // An ASCII password has no legacy form.
      currentLegacyClientHashes: [],
      // A new password is hashed from its NFC form, and says so.
      clientParameters: {
        ...testPasswordParameters,
        salt: 'ff'.repeat(16),
        normalized: true
      }
    })
    await client.signInWithPassword(
      'a@example.com',
      'current invented password'
    )
    expect(derived[3].iterations).equals(3)
    expect(client.token).equals('fixture')
    await client.requestPasswordReset()
    await client.setAccountPassword('reset invented password', undefined, {
      requestId: 'id',
      code: 'synthetic'
    })
    expect(JSON.stringify(calls)).not.includes('invented password')
    account.passwordNeedsUpgrade = true
    try {
      await client.setAccountPassword('new invented password')
      expect.fail('accepted')
    } catch (error) {
      expect(String(error)).includes('Verify an email')
    }
    await client.setAccountPassword('new invented password', undefined, {
      requestId: 'id',
      code: 'synthetic'
    })
    account.passwordNeedsUpgrade = false
    try {
      await client.setAccountPassword('new invented password')
      expect.fail('accepted')
    } catch (error) {
      expect(String(error)).includes('current password')
    }
    account.newPasswordSalt = undefined
    try {
      await client.setAccountPassword('new invented password')
      expect.fail('accepted')
    } catch (error) {
      expect(String(error)).includes('Update the server')
    }
  })
  it('never falls back to plaintext when a KDF is missing or fails', async () => {
    const client = new TeamStationClient({
      baseUrl: 'https://example.com',
      fetch: async () => {
        throw new Error('must not fetch')
      }
    })
    try {
      await client.signInWithPassword('a@example.com', 'password')
      expect.fail('accepted')
    } catch (error) {
      expect(String(error)).includes('unavailable')
    }
  })
})

describe('legacy client hashes', () => {
  /** Each form's own hash: `aa…` for the canonical one, then `b1…`, `b2…`. */
  const harness = (
    client: Record<string, unknown> & { iterations: number },
    signIns: Array<HttpError | 'offline'> = []
  ): {
    api: TeamStationClient
    calls: Array<{ route: string; body: Record<string, unknown> }>
    derived: Array<[string, boolean]>
  } => {
    const derived: Array<[string, boolean]> = []
    const { api, calls } = fakePasswordServer(
      client,
      async (password, _p, options) => {
        const asGiven = options?.asGiven === true
        derived.push([password, asGiven])
        return asGiven
          ? `b${derived.filter(call => call[1]).length}`.repeat(32)
          : 'aa'.repeat(32)
      },
      { signIns }
    )
    return { api, calls, derived }
  }
  const unmarked = { ...testPasswordParameters }
  const marked = { ...testPasswordParameters, normalized: true }
  const accented = 'Accent parity 9 \u00e9'
  const wrong = (): HttpError => unauthorized('Wrong e-mail or password')
  const routesOf = (calls: Array<{ route: string }>): string[] =>
    calls.map(call => call.route.replace('https://example.com/api/v1', ''))
  const signInBody = (legacyClientHashes: string[]): object => ({
    email: 'a@example.com',
    clientHash: 'aa'.repeat(32),
    legacyClientHashes,
    normalized: true
  })

  it('signs in with one handshake and one request when the canonical hash is right', async () => {
    const { api, calls, derived } = harness(unmarked)
    await api.signInWithPassword('a@example.com', accented)
    expect(routesOf(calls)).deep.equals([
      '/auth/password/parameters',
      '/auth/password'
    ])
    expect(calls[1].body).deep.equals(signInBody([]))
    expect(derived).deep.equals([[accented, false]])
    expect(api.token).equals('fixture')
  })

  it('offers its legacy hashes beside the canonical one once that is refused', async () => {
    // An é of each kind: neither NFC nor NFD, so two legacy forms.
    const mixed = 'Mixed 9 e\u0301 \u00e9'
    const { api, calls, derived } = harness(unmarked, [wrong()])
    await api.signInWithPassword('a@example.com', mixed)
    expect(routesOf(calls)).deep.equals([
      '/auth/password/parameters',
      '/auth/password',
      '/auth/password'
    ])
    expect(calls[1].body).deep.equals(signInBody([]))
    expect(calls[2].body).deep.equals(
      signInBody(['b1'.repeat(32), 'b2'.repeat(32)])
    )
    expect(derived).deep.equals([
      [mixed, false],
      ['Mixed 9 e\u0301 e\u0301', true],
      [mixed, true]
    ])
    expect(api.token).equals('fixture')
    expect(JSON.stringify(calls)).not.includes('Mixed 9')
  })

  it('shows the second refusal when both requests are refused', async () => {
    const { api, calls } = harness(unmarked, [
      wrong(),
      unauthorized('The second refusal')
    ])
    const refused = await api
      .signInWithPassword('a@example.com', accented)
      .catch(String)
    expect(refused).includes('The second refusal')
    expect(calls).length(3)
    expect(api.token).equals(undefined)
  })

  it('makes no second request without a legacy hash to offer, or after any other failure', async () => {
    const busy = new HttpError('unavailable', 'Password verification is busy')
    const limited = new HttpError('rateLimited', 'Too many attempts')
    for (const [what, saved, password, refusal, shown] of [
      ['ASCII', unmarked, 'abcdefghijklmnopq', wrong(), 'Wrong e-mail'],
      // A server from before the handshake lost its mark says so.
      ['marked', marked, accented, wrong(), 'Wrong e-mail'],
      ['429', unmarked, accented, limited, 'Too many attempts'],
      ['503', unmarked, accented, busy, 'busy'],
      ['offline', unmarked, accented, 'offline', 'Cannot reach TeamStation']
    ] as const) {
      const { api, calls, derived } = harness(saved, [refusal])
      const refused = await api
        .signInWithPassword('a@example.com', password)
        .catch(String)
      expect(refused, what).includes(shown)
      expect(calls, what).length(2)
      expect(calls[1].body, what).deep.equals(signInBody([]))
      expect(derived, what).deep.equals([[password, false]])
    }
  })

  it("stops before the current password's legacy hashes once the editor is left", async () => {
    const controller = new AbortController()
    const derived: string[] = []
    const { api, calls } = fakePasswordServer(
      { ...testPasswordParameters },
      async password => {
        derived.push(password)
        // Leaving while the current password's canonical hash is derived.
        if (password === accented) controller.abort()
        return 'ab'.repeat(32)
      }
    )
    await api
      .setAccountPassword(
        'new invented password',
        accented,
        undefined,
        Promise.resolve(testPasswordCosts),
        controller.signal
      )
      .then(
        () => expect.fail('submitted after cancellation'),
        (error: unknown) => {
          expect(String(error)).includes('Password change cancelled')
        }
      )
    expect(derived).deep.equals([accented])
    expect(calls.map(call => call.route)).not.to.include(
      'https://example.com/api/v1/me/account/password'
    )
  })

  it("sends the current password's legacy hashes at once, only for an unmarked record", async () => {
    for (const [saved, legacy] of [
      [unmarked, ['b1'.repeat(32)]],
      [marked, []]
    ] as const) {
      const { api, calls } = harness(saved)
      await api.setAccountPassword('new invented password', accented)
      expect(routesOf(calls)).deep.equals([
        '/me/account',
        '/me/account/password'
      ])
      expect(calls[1].body.currentClientHash).equals('aa'.repeat(32))
      expect(calls[1].body.currentLegacyClientHashes).deep.equals(legacy)
    }
  })
})

describe('password preparation lifecycle', () => {
  it('shares pending work, retries failures and benchmarks on a later visit', async () => {
    let finish!: (value: string) => void
    let fail!: (error: Error) => void
    let count = 0
    const client = new TeamStationClient({
      baseUrl: 'https://example.test',
      passwordTargetMs: Number.MIN_VALUE,
      passwordKdf: async () => {
        count++
        return await new Promise<string>((resolve, reject) => {
          finish = resolve
          fail = reject
        })
      }
    })
    const first = client.preparePasswordCosts()
    expect(client.preparePasswordCosts()).equals(first)
    await Promise.resolve()
    expect(count).equals(1)
    fail(new Error('unavailable'))
    try {
      await first
      expect.fail('accepted')
    } catch (error) {
      expect(String(error)).includes('unavailable')
    }
    const retry = client.preparePasswordCosts()
    await Promise.resolve()
    finish('ab'.repeat(32))
    expect((await retry).iterations).equals(6)
    const later = client.preparePasswordCosts()
    await Promise.resolve()
    expect(count).equals(3)
    finish('ab'.repeat(32))
    await later
  })
  it('waits for preparation before deriving secrets or sending requests, and rejects weak supplied costs', async () => {
    let finishPreparation!: (costs: typeof testPasswordCosts) => void
    const pending = new Promise<typeof testPasswordCosts>(resolve => {
      finishPreparation = resolve
    })
    let requests = 0
    const client = new TeamStationClient({
      baseUrl: 'https://example.test',
      passwordKdf: async () => {
        throw new Error('must not derive')
      },
      fetch: async () => {
        requests++
        throw new Error('request after preparation')
      }
    })
    const saved = client.setAccountPassword(
      'invented long password',
      undefined,
      undefined,
      pending
    )
    await Promise.resolve()
    expect(requests).equals(0)
    finishPreparation(testPasswordCosts)
    try {
      await saved
      expect.fail('saved')
    } catch (error) {
      expect(String(error)).includes('Cannot reach TeamStation')
    }
    expect(requests).equals(1)
    try {
      await client.setAccountPassword(
        'invented long password',
        undefined,
        undefined,
        Promise.resolve({ ...testPasswordCosts, iterations: 2 })
      )
      expect.fail('accepted')
    } catch (error) {
      expect(String(error)).includes('at least')
    }
    expect(requests).equals(1)
  })
})
