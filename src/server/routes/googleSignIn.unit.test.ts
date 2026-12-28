import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mock } from 'node:test'

import { expect } from 'chai'
import express from 'express'
import { afterEach, beforeEach, describe, it } from 'mocha'

import type { GooglePlatform } from '../../common/api'
import { userIdOfGumbo } from '../../common/userId'
import { withQueryReplies } from '../../test/queryReplies'
import * as attempts from '../auth/google/attempts'
import * as providers from '../auth/google/provider'
import type { GoogleSignInSettings } from '../auth/google/settings'
import * as settling from '../auth/google/settleGoogle'
import * as limits from '../auth/rateLimit'
import * as waiting from '../invites/personRequests'
import { errorHandler } from '../middleware/withErrors'
import * as outcomes from '../observability/outcomes'
import { googleSignInRoutes } from './googleSignIn'

const SITE = 'https://site.example.test'
const ichiro = userIdOfGumbo(1)
const settings: GoogleSignInSettings = {
  clientId: 'web-client.example.test',
  clientSecret: 'client-secret',
  issuer: 'https://accounts.google.com',
  web: true,
  ios: true,
  android: true
}
const account = {
  subject: '100000000000000000001',
  email: 'ichiro.suzuki@example.test'
}
const finishBody = { requestId: 'gsi_1', clientSecret: 'secret', code: 'code' }

describe('Google sign-in routes', () => {
  let attempt: attempts.WaitingAttempt | undefined
  let taken: boolean
  let kept: string | undefined
  let failure: Error | undefined
  let returned: attempts.ReturnedAttempt | undefined
  let settled: settling.GoogleSettled
  let settledWith: unknown[]
  let charged: unknown[]
  let made: string[]
  let logged: unknown[]
  const logError = console.error

  beforeEach(() => {
    attempt = {
      id: 'gsi_1',
      platform: 'web',
      scheme: null,
      codeVerifier: 'verifier',
      nonce: 'nonce'
    }
    taken = true
    kept = 'return-code'
    failure = undefined
    returned = { id: 'gsi_1', platform: 'web', next: '/teams', account }
    settled = {
      status: 'signedIn',
      userId: ichiro,
      createdAccount: false,
      session: {
        token: 'session-token',
        sessionId: 'ses_1',
        expiresAt: new Date(Date.now() + 86_400_000)
      }
    }
    settledWith = []
    charged = []
    made = []
    logged = []
    console.error = (...args: unknown[]) => {
      logged.push(...args)
    }
    mock.method(providers, 'googleProvider', () => ({
      authorizationUrl: async () => {
        if (failure != null) throw failure
        return 'https://issuer.example.test/authorize'
      },
      exchangeCode: async () => 'id-token',
      verifyIdToken: async () => {
        if (failure != null) throw failure
        return account
      }
    }))
    mock.method(
      attempts,
      'startAttempt',
      async (
        _db: unknown,
        asked: unknown,
        authorize: (attempt: unknown) => Promise<string>
      ) => ({
        requestId: 'gsi_1',
        clientSecret: 'secret',
        nonce: 'nonce',
        url: await authorize({}),
        expiresAt: 1,
        asked
      })
    )
    mock.method(attempts, 'attemptOfState', async () => attempt)
    mock.method(attempts, 'attemptOfClient', async () => attempt)
    mock.method(attempts, 'takeAnswer', async () => taken)
    mock.method(attempts, 'keepAccount', async () => kept)
    mock.method(attempts, 'returnedAttempt', async () => returned)
    mock.method(settling, 'settleGoogle', async (...args: unknown[]) => {
      settledWith = args.slice(1)
      return settled
    })
    mock.method(limits, 'checkLimits', async () => undefined)
    mock.method(
      limits,
      'recordAttempts',
      async (_db: unknown, rules: unknown) => {
        charged.push(rules)
      }
    )
    mock.method(waiting, 'applyWaitingInvitations', async () => [])
    mock.method(
      outcomes,
      'recordOutcome',
      async (_db: unknown, _app: unknown, _who: unknown, event: string) => {
        made.push(event)
      }
    )
  })
  afterEach(() => {
    console.error = logError
    mock.restoreAll()
  })

  const call = async (
    method: string,
    path: string,
    body?: unknown,
    using: GoogleSignInSettings | undefined = settings
  ): Promise<Response> => {
    let response: Response | undefined
    await withQueryReplies(
      query =>
        query.sql.includes('from "gumbo_ids"')
          ? []
          : query.sql.includes('from "user_emails"')
            ? [{ email: account.email }]
            : [
                {
                  id: ichiro,
                  display_name: 'Ichiro Suzuki',
                  is_admin: false,
                  onboarding_step: 'complete',
                  onboarding_completed_at: null
                }
              ],
      async db => {
        const app = express()
        app.set('trust proxy', 'loopback')
        app.use(express.json())
        app.use(googleSignInRoutes(db, { settings: using, publicUrl: SITE }))
        app.use(errorHandler)
        const server: Server = app.listen(0, '127.0.0.1')
        await new Promise(resolve => server.once('listening', resolve))
        try {
          const { port } = server.address() as AddressInfo
          response = await fetch(
            `http://127.0.0.1:${port}/auth/google${path}`,
            {
              method,
              redirect: 'manual',
              headers: {
                'content-type': 'application/json',
                'x-forwarded-for': '192.0.2.7'
              },
              body: body === undefined ? undefined : JSON.stringify(body)
            }
          )
        } finally {
          server.close()
        }
      }
    )
    return response!
  }
  const only = (platform?: GooglePlatform): GoogleSignInSettings => ({
    ...settings,
    web: platform === 'web',
    ios: platform === 'ios',
    android: platform === 'android'
  })
  const place = async (path = '/callback?state=s&code=c'): Promise<string> => {
    const response = await call('GET', path)
    expect(response.status).equals(302)
    expect(response.headers.get('referrer-policy')).equals('no-referrer')
    expect(response.headers.get('cache-control')).equals('no-store')
    return response.headers.get('location') ?? ''
  }

  it('answers 404 on every route while its platform is off', async () => {
    const routes: Array<[string, string, unknown?]> = [
      ['POST', '/start', { platform: 'web' }],
      ['GET', '/callback?state=s&code=c'],
      ['POST', '/token', { ...finishBody, idToken: 't' }],
      ['POST', '/finish', finishBody],
      ['POST', '/link', { ...finishBody, userId: ichiro }]
    ]
    for (const [method, path, body] of routes)
      expect((await call(method, path, body, only())).status, path).equals(404)
    // Offered nowhere, it charges nobody and reads nothing.
    expect(charged).deep.equals([])
    for (const [method, path, body] of routes) {
      const using = only(path === '/token' ? 'web' : 'ios')
      expect((await call(method, path, body, using)).status, path).equals(404)
    }
    expect(settledWith).deep.equals([])
    // With no section at all there is no provider either.
    let status = 0
    await withQueryReplies([], async db => {
      const app = express().use(express.json())
      app.use(googleSignInRoutes(db, { publicUrl: SITE }), errorHandler)
      const server = app.listen(0, '127.0.0.1')
      await new Promise(resolve => server.once('listening', resolve))
      const { port } = server.address() as AddressInfo
      status = (await fetch(`http://127.0.0.1:${port}/auth/google/callback`))
        .status
      server.close()
    })
    expect(status).equals(404)
  })

  it("starts for the web without a scheme, and for an app with its own build's", async () => {
    const web = await call('POST', '/start', {
      platform: 'web',
      scheme: 'teamstation',
      next: '//elsewhere.example.test'
    })
    expect(web.status).equals(200)
    expect((await web.json()).asked).deep.equals({ platform: 'web' })
    for (const scheme of ['teamstation', 'teamstation-develop']) {
      const app = await call('POST', '/start', {
        platform: 'ios',
        scheme,
        next: '/teams'
      })
      expect((await app.json()).asked).deep.equals({
        platform: 'ios',
        scheme,
        next: '/teams'
      })
    }
    for (const scheme of [undefined, 'elsewhere'])
      expect(
        (await call('POST', '/start', { platform: 'android', scheme })).status
      ).equals(400)
    expect(charged[0]).deep.equals([
      { scope: 'google.start', limit: 50, windowSec: 3600, key: '192.0.2.7' }
    ])
  })

  it('says Google is away rather than failing', async () => {
    failure = new providers.GoogleSignInError('unavailable', 'no answer')
    expect((await call('POST', '/start', { platform: 'web' })).status).equals(
      503
    )
    failure = new Error('a mistake of ours')
    expect((await call('POST', '/start', { platform: 'web' })).status).equals(
      500
    )
  })

  it('returns to the page, or to the build that asked, with a one-time code', async () => {
    expect(await place()).equals(
      `${SITE}/google-sign-in?request=gsi_1&code=return-code`
    )
    attempt = { ...attempt!, platform: 'ios', scheme: 'teamstation-develop' }
    expect(await place()).equals(
      'teamstation-develop://google-sign-in?request=gsi_1&code=return-code'
    )
  })

  it('returns one word and no more when there is no code to give', async () => {
    const page = (error: string): string =>
      `${SITE}/google-sign-in?error=${error}`
    expect(await place('/callback?state=s&error=access_denied')).equals(
      page('cancelled')
    )
    expect(await place('/callback?state=s&error=server_error')).equals(
      page('failed')
    )
    expect(await place('/callback?state=s&code=a&code=b')).equals(
      page('failed')
    )
    for (const [kind, word] of [
      ['unverified', 'unverified'],
      ['invalid', 'failed'],
      ['unavailable', 'failed']
    ] as const) {
      failure = new providers.GoogleSignInError(kind, 'a step')
      expect(await place()).equals(page(word))
    }
    failure = undefined
    kept = undefined
    expect(await place()).equals(page('expired'))
    taken = false
    expect(await place()).equals(page('expired'))
    attempt = undefined
    expect(await place()).equals(page('expired'))
    expect(await place('/callback')).equals(page('expired'))
    expect([...new Set(logged)]).deep.equals(['Google sign-in: a step'])
  })

  it('leaves a mistake of ours to the error handler', async () => {
    failure = new Error('a mistake of ours')
    expect((await call('GET', '/callback?state=s&code=c')).status).equals(500)
  })

  it("trades an Android picker's token once, and no other platform's", async () => {
    const send = async (): Promise<number> =>
      (await call('POST', '/token', { ...finishBody, idToken: 'token' })).status
    expect(await send()).equals(401)
    attempt = { ...attempt!, platform: 'android' }
    const answer = await call('POST', '/token', {
      requestId: 'gsi_1',
      clientSecret: 'secret',
      idToken: 'token'
    })
    expect(await answer.json()).deep.equals({ code: 'return-code' })
    for (const [kind, status] of [
      ['unverified', 403],
      ['invalid', 401],
      ['unavailable', 503]
    ] as const) {
      failure = new providers.GoogleSignInError(kind, 'a step')
      expect(await send(), kind).equals(status)
    }
    failure = undefined
    kept = undefined
    expect(await send()).equals(401)
    taken = false
    expect(await send()).equals(401)
    attempt = undefined
    expect(await send()).equals(401)
  })

  it('answers the session every other sign-in does, with its cookie', async () => {
    const response = await call('POST', '/finish', {
      ...finishBody,
      deviceName: 'Field iPad',
      deviceUnder13: true
    })
    expect(response.status).equals(200)
    expect(response.headers.get('set-cookie')).match(
      /^ts_session=session-token; HttpOnly; Path=\/; SameSite=Lax; Max-Age=\d+; Secure$/
    )
    const body = await response.json()
    expect(body.status).equals('signedIn')
    expect(body.session).deep.include({
      token: 'session-token',
      next: '/teams'
    })
    expect(body.session.user).deep.include({
      id: ichiro,
      displayName: 'Ichiro Suzuki',
      email: account.email
    })
    expect(settledWith[1]).deep.include({
      linkTo: undefined,
      deviceUnder13: true,
      session: { days: 180, deviceName: 'Field iPad' }
    })
    expect(made).deep.equals([])
  })

  it('counts a new account once', async () => {
    if (settled.status === 'signedIn')
      settled = { ...settled, createdAccount: true }
    returned = { ...returned!, next: '//elsewhere.example.test' }
    const body = await (await call('POST', '/finish', finishBody)).json()
    expect(body.session).not.property('next')
    expect(made).deep.equals(['account_created'])
  })

  it('asks about the account it found and sets no cookie; the tap names it', async () => {
    const confirm = {
      status: 'confirm' as const,
      account: { userId: ichiro, displayName: 'Ichiro', email: account.email }
    }
    settled = confirm
    const response = await call('POST', '/link', {
      ...finishBody,
      userId: ichiro
    })
    expect(await response.json()).deep.equals(confirm)
    expect(response.headers.get('set-cookie')).equals(null)
    expect(settledWith[1]).deep.include({ linkTo: ichiro })
    expect((await call('POST', '/link', finishBody)).status).equals(400)
  })

  it('refuses a request with the wrong secrets', async () => {
    returned = undefined
    expect((await call('POST', '/finish', finishBody)).status).equals(401)
    expect(settledWith).deep.equals([])
  })
})
