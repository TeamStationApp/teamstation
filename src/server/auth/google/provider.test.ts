import { createHash } from 'node:crypto'

import { expect } from 'chai'
import { SignJWT, UnsecuredJWT } from 'jose'
import { after, afterEach, before, beforeEach, describe, it } from 'mocha'

import {
  type GoogleIssuer,
  googleIssuer,
  ISSUER_CLIENT_ID,
  type IssuerFault,
  type IssuerStep
} from '../../../test/googleIssuer'
import {
  DISCOVERY_LIFETIME_MS,
  type GoogleFailure,
  type GoogleProvider,
  googleProvider,
  GoogleSignInError
} from './provider'
import { GOOGLE_ISSUER } from './settings'

const SECRET = 'placeholder-secret'
const NONCE = 'nonce-1'
const ATTEMPT = { state: 'state-1', nonce: NONCE, codeVerifier: 'verifier-1' }
const ACCOUNT = {
  subject: '100000000000000000001',
  email: 'ichiro.suzuki@example.test',
  name: 'Ichiro Suzuki'
}

/** The refusal a call ends in; nothing private may be in what it says. */
async function refusal(
  call: Promise<unknown>,
  ...secrets: string[]
): Promise<{ failure: GoogleFailure; message: string }> {
  const error = await call.then(
    value => {
      throw new Error(`Expected a refusal, got ${JSON.stringify(value)}`)
    },
    (reason: unknown) => reason
  )
  if (!(error instanceof GoogleSignInError)) throw error
  expect(error.cause).equals(undefined)
  for (const secret of [ACCOUNT.email, SECRET, ...secrets])
    expect(error.message).not.includes(secret)
  return { failure: error.failure, message: error.message }
}

describe('Google sign-in provider', function () {
  let issuer: GoogleIssuer
  let provider: GoogleProvider
  const realNow = Date.now
  const realTimeout = AbortSignal.timeout.bind(AbortSignal)
  const realFetch = globalThis.fetch
  /** Moves this process's clock forward of the real one. */
  const goAhead = (ms: number): void => {
    Date.now = () => realNow() + ms
  }
  const providerOf = (url: string): GoogleProvider =>
    googleProvider({
      settings: {
        clientId: ISSUER_CLIENT_ID,
        clientSecret: SECRET,
        issuer: url
      },
      publicUrl: 'https://ts.example.test'
    })

  before(async () => {
    issuer = await googleIssuer()
  })
  beforeEach(() => {
    provider = providerOf(issuer.url)
  })
  afterEach(() => {
    Date.now = realNow
    AbortSignal.timeout = realTimeout
    globalThis.fetch = realFetch
    issuer.requests = { discovery: 0, keys: 0, exchange: 0 }
    issuer.paths = []
    issuer.exchanges = []
    issuer.faults = {}
    issuer.tokenReply = {}
    issuer.document = {
      issuer: issuer.url,
      authorization_endpoint: `${issuer.url}/authorize`,
      token_endpoint: `${issuer.url}/token`,
      jwks_uri: `${issuer.url}/keys`
    }
  })
  after(async () => {
    await issuer.close()
  })

  describe('the ID token', function () {
    it('gives the subject, address and name of a good token, and no picture', async () => {
      expect(
        await provider.verifyIdToken(await issuer.idToken(), NONCE)
      ).deep.equals(ACCOUNT)
    })

    it('takes a token for this client that another of its own asked for', async () => {
      // Android's Credential Manager: made for the web client, asked for by
      // the app's.
      const token = await issuer.idToken({ azp: 'android-client.example.test' })
      expect(await provider.verifyIdToken(token, NONCE)).deep.equals(ACCOUNT)
    })

    it('takes several audiences only when this client is the one it was issued to', async () => {
      const aud = [ISSUER_CLIENT_ID, 'other-client.example.test']
      expect(
        await provider.verifyIdToken(
          await issuer.idToken({ aud, azp: ISSUER_CLIENT_ID }),
          NONCE
        )
      ).deep.equals(ACCOUNT)
      for (const azp of ['other-client.example.test', undefined]) {
        const token = await issuer.idToken({ aud, azp })
        expect(await refusal(provider.verifyIdToken(token, NONCE))).deep.equals(
          {
            failure: 'invalid',
            message:
              'Google sign-in: ID token refused: issued to another client'
          }
        )
      }
    })

    const seconds = (from: number): number =>
      Math.floor(realNow() / 1000) + from
    const refused: Array<[string, () => Record<string, unknown>]> = [
      ['another issuer', () => ({ iss: 'https://issuer.example.test' })],
      [
        "Google's short issuer from a stand-in",
        () => ({ iss: 'accounts.google.com' })
      ],
      ['another audience', () => ({ aud: 'other-client.example.test' })],
      ['another nonce', () => ({ nonce: 'nonce-2' })],
      ['no nonce', () => ({ nonce: undefined })],
      ['an expiry past the tolerance', () => ({ exp: seconds(-90) })],
      ['no expiry', () => ({ exp: undefined })],
      ['an issue time past the tolerance', () => ({ iat: seconds(90) })],
      ['no issue time', () => ({ iat: undefined })],
      ['no subject', () => ({ sub: undefined })],
      ['a blank subject', () => ({ sub: '' })],
      ['a subject that is no id', () => ({ sub: 'one\u0000two' })],
      ['no address', () => ({ email: undefined })],
      ['an address that is none', () => ({ email: 'ichiro' })]
    ]
    for (const [what, claims] of refused)
      it(`refuses ${what}`, async () => {
        const token = await issuer.idToken(claims())
        expect(
          (await refusal(provider.verifyIdToken(token, NONCE), token)).failure
        ).equals('invalid')
      })

    it('allows a clock a minute out, either way', async () => {
      for (const claims of [{ exp: seconds(-30) }, { iat: seconds(30) }])
        expect(
          await provider.verifyIdToken(await issuer.idToken(claims), NONCE)
        ).deep.equals(ACCOUNT)
    })

    it("refuses a signature that is not the issuer's", async () => {
      const other = await googleIssuer()
      try {
        // The same key id and claims, signed with another key.
        const token = await other.idToken({ iss: issuer.url })
        const [header] = (await issuer.idToken()).split('.')
        expect(token.split('.')[0]).equals(header)
        expect(
          (await refusal(provider.verifyIdToken(token, NONCE), token)).failure
        ).equals('invalid')
      } finally {
        await other.close()
      }
    })

    it('refuses every algorithm but RS256, unsigned tokens included', async () => {
      const claims = {
        iss: issuer.url,
        aud: ISSUER_CLIENT_ID,
        sub: ACCOUNT.subject,
        email: ACCOUNT.email,
        email_verified: true,
        nonce: NONCE,
        iat: seconds(0),
        exp: seconds(3600)
      }
      const tokens = [
        new UnsecuredJWT(claims).encode(),
        await new SignJWT(claims)
          .setProtectedHeader({ alg: 'HS256' })
          .sign(new TextEncoder().encode(SECRET.padEnd(32, '0'))),
        'not a token'
      ]
      for (const token of tokens)
        expect(
          (await refusal(provider.verifyIdToken(token, NONCE), token)).failure
        ).equals('invalid')
      expect(issuer.requests.keys).equals(0)
    })

    it('takes only an address Google says is verified', async () => {
      for (const verified of [false, undefined, 'true', 1]) {
        const token = await issuer.idToken({ email_verified: verified })
        expect(await refusal(provider.verifyIdToken(token, NONCE))).deep.equals(
          {
            failure: 'unverified',
            message: 'Google sign-in: the address is not verified'
          }
        )
      }
    })

    it('gives the address in the lower case every stored one has', async () => {
      const token = await issuer.idToken({
        email: 'Ichiro.Suzuki@Example.test'
      })
      expect((await provider.verifyIdToken(token, NONCE)).email).equals(
        ACCOUNT.email
      )
    })

    it('makes the name one an account may hold, or leaves it out', async () => {
      const nameFrom = async (name: unknown): Promise<string | undefined> =>
        (await provider.verifyIdToken(await issuer.idToken({ name }), NONCE))
          .name
      expect(await nameFrom('  Mookie \n  Betts ')).equals('Mookie Betts')
      expect(await nameFrom('Mookie\u0000Betts\u0007')).equals('Mookie Betts')
      expect(await nameFrom('a'.repeat(400))).equals('a'.repeat(120))
      expect(await nameFrom(`${'a'.repeat(119)} b`)).equals('a'.repeat(119))
      // A character of two units is dropped whole, not halved.
      expect(await nameFrom(`${'a'.repeat(119)}\u{1F600}`)).equals(
        'a'.repeat(119)
      )
      for (const none of ['', ' \t ', '\u0000', undefined, null, 7]) {
        const account = await provider.verifyIdToken(
          await issuer.idToken({ name: none }),
          NONCE
        )
        expect(account).deep.equals({
          subject: ACCOUNT.subject,
          email: ACCOUNT.email
        })
      }
    })

    it('makes one key request for verifications in turn and at once', async () => {
      const token = await issuer.idToken()
      await Promise.all([
        provider.verifyIdToken(token, NONCE),
        provider.verifyIdToken(token, NONCE)
      ])
      await provider.verifyIdToken(token, NONCE)
      expect(issuer.requests).deep.equals({
        discovery: 1,
        keys: 1,
        exchange: 0
      })
      goAhead(11 * 60 * 1000)
      await provider.verifyIdToken(await issuer.idToken(), NONCE)
      expect(issuer.requests).deep.equals({
        discovery: 1,
        keys: 2,
        exchange: 0
      })
    })

    it('reads a rotated key once', async () => {
      const old = await issuer.idToken()
      await provider.verifyIdToken(old, NONCE)
      await issuer.rotate()
      goAhead(60 * 1000)
      for (let i = 0; i < 2; i++)
        expect(
          await provider.verifyIdToken(await issuer.idToken(), NONCE)
        ).deep.equals(ACCOUNT)
      expect(issuer.requests.keys).equals(2)
      expect(
        (await refusal(provider.verifyIdToken(old, NONCE), old)).failure
      ).equals('invalid')
    })

    it("takes Google's two spellings of its issuer, for Google alone", async () => {
      globalThis.fetch = async (input, init) => {
        const { pathname } = new URL(
          input instanceof Request ? input.url : input
        )
        return await realFetch(issuer.url + pathname, init)
      }
      issuer.document = {
        issuer: GOOGLE_ISSUER,
        authorization_endpoint: 'https://accounts.example.test/authorize',
        token_endpoint: 'https://accounts.example.test/token',
        jwks_uri: 'https://accounts.example.test/keys'
      }
      const google = providerOf(GOOGLE_ISSUER)
      for (const iss of [GOOGLE_ISSUER, 'accounts.google.com'])
        expect(
          await google.verifyIdToken(await issuer.idToken({ iss }), NONCE)
        ).deep.equals(ACCOUNT)
      const token = await issuer.idToken({ iss: issuer.url })
      expect(
        (await refusal(google.verifyIdToken(token, NONCE))).failure
      ).equals('invalid')
    })
  })

  describe('the issuer', function () {
    it('sends the browser to choose an account, asking for three scopes and no more', async () => {
      issuer.document.authorization_endpoint = `${issuer.url}/authorize?flow=web`
      const url = new URL(await provider.authorizationUrl(ATTEMPT))
      expect(url.origin + url.pathname).equals(`${issuer.url}/authorize`)
      expect(Object.fromEntries(url.searchParams)).deep.equals({
        flow: 'web',
        response_type: 'code',
        client_id: ISSUER_CLIENT_ID,
        redirect_uri: 'https://ts.example.test/api/v1/auth/google/callback',
        scope: 'openid email profile',
        state: 'state-1',
        nonce: NONCE,
        code_challenge: createHash('sha256')
          .update('verifier-1')
          .digest('base64url'),
        code_challenge_method: 'S256',
        prompt: 'select_account'
      })
    })

    it('posts the code, the verifier and the credentials for an ID token', async () => {
      issuer.tokenReply = { access_token: 'unused', id_token: 'the-token' }
      expect(await provider.exchangeCode('code-1', 'verifier-1')).equals(
        'the-token'
      )
      expect(
        issuer.exchanges.map(form => Object.fromEntries(form))
      ).deep.equals([
        {
          grant_type: 'authorization_code',
          code: 'code-1',
          code_verifier: 'verifier-1',
          client_id: ISSUER_CLIENT_ID,
          client_secret: SECRET,
          redirect_uri: 'https://ts.example.test/api/v1/auth/google/callback'
        }
      ])
    })

    it('refuses a code Google refuses, and an answer with no ID token', async () => {
      issuer.faults.exchange = { status: 400 }
      expect(
        await refusal(provider.exchangeCode('code-1', 'verifier-1'), 'code-1')
      ).deep.equals({
        failure: 'invalid',
        message: 'Google sign-in: exchange: status 400'
      })
      issuer.faults = {}
      expect(
        await refusal(provider.exchangeCode('code-1', 'verifier-1'))
      ).deep.equals({
        failure: 'invalid',
        message: 'Google sign-in: exchange: no ID token'
      })
    })

    it('answers a busy issuer as an outage, not a refused code', async () => {
      issuer.faults.exchange = { status: 429 }
      expect(
        (await refusal(provider.exchangeCode('code-1', 'verifier-1'))).failure
      ).equals('unavailable')
    })

    it('reads the document once an hour, however many start at once', async () => {
      const startAll = async (): Promise<unknown> =>
        await Promise.all(
          Array.from(
            { length: 5 },
            async () => await provider.authorizationUrl(ATTEMPT)
          )
        )
      await startAll()
      expect(issuer.requests.discovery).equals(1)
      goAhead(DISCOVERY_LIFETIME_MS - 60_000)
      await startAll()
      expect(issuer.requests.discovery).equals(1)
      goAhead(DISCOVERY_LIFETIME_MS + 1000)
      await startAll()
      expect(issuer.requests.discovery).equals(2)
    })

    it('keeps no failed read: all who waited fail, and the next reads again', async () => {
      issuer.faults.discovery = { status: 500 }
      const failures = await Promise.all(
        Array.from(
          { length: 3 },
          async () => await refusal(provider.authorizationUrl(ATTEMPT))
        )
      )
      expect(failures.map(({ failure }) => failure)).deep.equals([
        'unavailable',
        'unavailable',
        'unavailable'
      ])
      expect(issuer.requests.discovery).equals(1)
      issuer.faults = {}
      await provider.authorizationUrl(ATTEMPT)
      expect(issuer.requests.discovery).equals(2)
    })

    it('reads the keys at the address a renewed document names', async () => {
      await provider.verifyIdToken(await issuer.idToken(), NONCE)
      issuer.document.jwks_uri = `${issuer.url}/other-keys`
      await provider.verifyIdToken(await issuer.idToken(), NONCE)
      goAhead(DISCOVERY_LIFETIME_MS + 1000)
      await provider.verifyIdToken(await issuer.idToken(), NONCE)
      const discovery = '/.well-known/openid-configuration'
      expect(issuer.paths).deep.equals([
        discovery,
        '/keys',
        discovery,
        '/other-keys'
      ])
    })

    it('refuses a document of another issuer, without its endpoints, or with one in clear', async () => {
      const good = issuer.document
      for (const [document, message] of [
        [
          { ...good, issuer: 'https://issuer.example.test' },
          "discovery: another issuer's document"
        ],
        [
          { ...good, jwks_uri: undefined },
          'discovery: a document without its endpoints'
        ],
        ...['authorization_endpoint', 'token_endpoint', 'jwks_uri'].map(
          name =>
            [
              { ...good, [name]: 'http://issuer.example.test/path' },
              'discovery: an endpoint that is not https'
            ] as const
        )
      ] as const) {
        issuer.document = document
        expect(await refusal(provider.authorizationUrl(ATTEMPT))).deep.equals({
          failure: 'unavailable',
          message: `Google sign-in: ${message}`
        })
      }
    })

    const steps: Array<[IssuerStep, number, () => Promise<unknown>]> = [
      ['discovery', 5000, async () => await provider.authorizationUrl(ATTEMPT)],
      [
        'exchange',
        10_000,
        async () => await provider.exchangeCode('code-1', 'verifier-1')
      ],
      [
        'keys',
        5000,
        async () => await provider.verifyIdToken(await issuer.idToken(), NONCE)
      ]
    ]
    for (const [step, limitMs, call] of steps) {
      const faults: Array<[string, IssuerFault]> = [
        ['a 500', { status: 500 }],
        ['bad JSON', 'badJson']
      ]
      for (const [what, fault] of faults)
        it(`is unavailable on ${what} from ${step}`, async () => {
          issuer.faults[step] = fault
          expect((await refusal(call())).failure).equals('unavailable')
          expect(issuer.requests[step]).equals(1)
        })

      it(`is unavailable when ${step} takes more than ${limitMs / 1000} seconds`, async () => {
        // Read first, so the only limit asked for below is this step's.
        if (step !== 'discovery') await provider.authorizationUrl(ATTEMPT)
        issuer.faults[step] = 'hang'
        const limits: number[] = []
        AbortSignal.timeout = ms => {
          limits.push(ms)
          return realTimeout(50)
        }
        expect((await refusal(call())).failure).equals('unavailable')
        expect(limits).deep.equals([limitMs])
      })
    }
  })
})
