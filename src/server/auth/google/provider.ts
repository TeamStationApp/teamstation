import { createHash } from 'node:crypto'

import { asObject, asString } from 'cleaners'
import {
  createRemoteJWKSet,
  errors,
  type JWTPayload,
  jwtVerify,
  type JWTVerifyGetKey
} from 'jose'

import { asAccountEmail, asAccountName } from '../../../common/accountSettings'
import {
  GOOGLE_ISSUER,
  type GoogleSignInSettings,
  isSafeIssuerAddress
} from './settings'

/** All that Google is asked for. `profile` is where the name comes from. */
export const GOOGLE_SCOPE = 'openid email profile'

/** How long the issuer's discovery document is used before it is read again. */
export const DISCOVERY_LIFETIME_MS = 60 * 60 * 1000
export const DISCOVERY_TIMEOUT_MS = 5000
export const EXCHANGE_TIMEOUT_MS = 10_000
const KEYS_TIMEOUT_MS = 5000
const KEYS_LIFETIME_MS = 10 * 60 * 1000

/** How far this server's clock may be from Google's. */
const CLOCK_TOLERANCE_SECONDS = 60

const NAME_LENGTH = 120

/**
 * `unavailable`: Google could not be reached, or answered with nothing this
 * server can use. `unverified`: Google has not verified the account's
 * address. `invalid`: anything else, a refused code or token.
 */
export type GoogleFailure = 'unavailable' | 'unverified' | 'invalid'

/**
 * A sign-in Google or this server refused. The message says which step failed
 * and how, and never holds a token, a code or an address, nor does it carry
 * the error it came from: `jose`'s hold the token's claims.
 */
export class GoogleSignInError extends Error {
  readonly failure: GoogleFailure

  constructor(failure: GoogleFailure, reason: string) {
    super(`Google sign-in: ${reason}`)
    this.name = 'GoogleSignInError'
    this.failure = failure
  }
}

/** What is read of a Google account. */
export interface GoogleAccount {
  /** Google's own id for the account, which never changes. */
  subject: string
  /** The verified address, in lower case as every stored address is. */
  email: string
  /** Absent when Google gave none that is any use as a name. */
  name?: string
}

export interface GoogleProvider {
  /** Where to send the browser to choose a Google account. */
  authorizationUrl: (attempt: {
    state: string
    nonce: string
    codeVerifier: string
  }) => Promise<string>
  /** Trades the code Google returned for an ID token, not yet verified. */
  exchangeCode: (code: string, codeVerifier: string) => Promise<string>
  /** Checks an ID token made for the attempt that `nonce` belongs to. */
  verifyIdToken: (idToken: string, nonce: string) => Promise<GoogleAccount>
}

const asDocument = asObject({
  issuer: asString,
  authorization_endpoint: asString,
  token_endpoint: asString,
  jwks_uri: asString
})
const asTokenReply = asObject({ id_token: asString })

interface Issuer {
  authorizationEndpoint: string
  tokenEndpoint: string
  keysAddress: string
  keys: JWTVerifyGetKey
  readAt: number
}

/**
 * Google's side of signing in. Make one for each worker and keep it: it holds
 * the issuer's discovery document for an hour and its keys for ten minutes,
 * and callers that find either cold wait for one read of it.
 */
export function googleProvider({
  settings,
  publicUrl
}: {
  settings: Pick<GoogleSignInSettings, 'clientId' | 'clientSecret' | 'issuer'>
  publicUrl: string
}): GoogleProvider {
  const { clientId, clientSecret, issuer } = settings
  const redirectUri = `${publicUrl}/api/v1/auth/google/callback`
  let current: Issuer | undefined
  let reading: Promise<Issuer> | undefined

  async function readIssuer(): Promise<Issuer> {
    const reply = await request(
      'discovery',
      `${issuer.replace(/\/$/, '')}/.well-known/openid-configuration`,
      DISCOVERY_TIMEOUT_MS
    )
    if (reply.status !== 200) throw badStatus('discovery', reply.status)
    let document: ReturnType<typeof asDocument>
    try {
      document = asDocument(reply.body)
    } catch {
      throw unusable('discovery', 'a document without its endpoints')
    }
    if (document.issuer !== issuer)
      throw unusable('discovery', "another issuer's document")
    const keysAddress = document.jwks_uri
    if (
      ![
        document.authorization_endpoint,
        document.token_endpoint,
        keysAddress
      ].every(isSafeIssuerAddress)
    )
      throw unusable('discovery', 'an endpoint that is not https')
    return {
      authorizationEndpoint: document.authorization_endpoint,
      tokenEndpoint: document.token_endpoint,
      keysAddress,
      keys:
        current?.keysAddress === keysAddress
          ? current.keys
          : createRemoteJWKSet(new URL(keysAddress), {
              timeoutDuration: KEYS_TIMEOUT_MS,
              cacheMaxAge: KEYS_LIFETIME_MS
            }),
      readAt: Date.now()
    }
  }

  async function openIssuer(): Promise<Issuer> {
    if (current != null && Date.now() < current.readAt + DISCOVERY_LIFETIME_MS)
      return current
    reading ??= readIssuer().finally(() => {
      reading = undefined
    })
    current = await reading
    return current
  }

  return {
    async authorizationUrl({ state, nonce, codeVerifier }) {
      const url = new URL((await openIssuer()).authorizationEndpoint)
      const asked = {
        response_type: 'code',
        client_id: clientId,
        redirect_uri: redirectUri,
        scope: GOOGLE_SCOPE,
        state,
        nonce,
        code_challenge: createHash('sha256')
          .update(codeVerifier)
          .digest('base64url'),
        code_challenge_method: 'S256',
        prompt: 'select_account'
      }
      for (const [name, value] of Object.entries(asked))
        url.searchParams.set(name, value)
      return url.href
    },

    async exchangeCode(code, codeVerifier) {
      const { tokenEndpoint } = await openIssuer()
      const reply = await request(
        'exchange',
        tokenEndpoint,
        EXCHANGE_TIMEOUT_MS,
        new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          code_verifier: codeVerifier,
          client_id: clientId,
          client_secret: clientSecret,
          redirect_uri: redirectUri
        })
      )
      if (reply.status !== 200) throw badStatus('exchange', reply.status)
      try {
        return asTokenReply(reply.body).id_token
      } catch {
        throw new GoogleSignInError('invalid', 'exchange: no ID token')
      }
    },

    async verifyIdToken(idToken, nonce) {
      const { keys } = await openIssuer()
      const now = Date.now()
      let claims: JWTPayload
      try {
        const verified = await jwtVerify(idToken, keysOrUnavailable(keys), {
          algorithms: ['RS256'],
          issuer:
            issuer === GOOGLE_ISSUER
              ? [GOOGLE_ISSUER, 'accounts.google.com']
              : issuer,
          audience: clientId,
          requiredClaims: ['sub', 'iat', 'exp'],
          clockTolerance: CLOCK_TOLERANCE_SECONDS,
          currentDate: new Date(now)
        })
        claims = verified.payload
      } catch (error) {
        if (error instanceof GoogleSignInError) throw error
        throw refusedToken(
          error instanceof errors.JOSEError ? error.code : 'unreadable'
        )
      }
      // `jose` checks an issue time only against a maximum age.
      if (claims.iat! > now / 1000 + CLOCK_TOLERANCE_SECONDS)
        throw refusedToken('issued in the future')
      if (
        Array.isArray(claims.aud) &&
        claims.aud.length > 1 &&
        claims.azp !== clientId
      )
        throw refusedToken('issued to another client')
      if (claims.nonce !== nonce) throw refusedToken('another nonce')
      return accountOf(claims)
    }
  }
}

/** One request to the issuer: its status, and its body when that is JSON. */
async function request(
  step: string,
  url: string,
  timeoutMs: number,
  body?: URLSearchParams
): Promise<{ status: number; body: unknown }> {
  let response: Response
  try {
    response = await fetch(url, {
      method: body == null ? 'GET' : 'POST',
      headers: { accept: 'application/json' },
      body,
      // A redirect would carry the client's secret to wherever it points.
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs)
    })
  } catch {
    throw unusable(step, 'no answer')
  }
  if (response.status !== 200) {
    // Unread, the body would hold its connection open.
    await response.body?.cancel().catch(() => {})
    return { status: response.status, body: undefined }
  }
  try {
    return { status: 200, body: await response.json() }
  } catch {
    throw unusable(step, 'an unreadable answer')
  }
}

function unusable(step: string, what: string): GoogleSignInError {
  return new GoogleSignInError('unavailable', `${step}: ${what}`)
}

/** A 4xx to the exchange refuses the code; every other status is an outage. */
function badStatus(step: string, status: number): GoogleSignInError {
  const refused =
    step === 'exchange' && status >= 400 && status < 500 && status !== 429
  return new GoogleSignInError(
    refused ? 'invalid' : 'unavailable',
    `${step}: status ${status}`
  )
}

function refusedToken(why: string): GoogleSignInError {
  return new GoogleSignInError('invalid', `ID token refused: ${why}`)
}

/**
 * The key set, whose failure to be read is Google's rather than the token's.
 * A token that no key matches is refused as any other bad one.
 */
function keysOrUnavailable(keys: JWTVerifyGetKey): JWTVerifyGetKey {
  return async (header, token) => {
    try {
      return await keys(header, token)
    } catch (error) {
      if (
        error instanceof errors.JWKSNoMatchingKey ||
        error instanceof errors.JWKSMultipleMatchingKeys
      )
        throw error
      throw unusable('keys', 'none could be read')
    }
  }
}

/** The three claims that are read; no other leaves this file. */
function accountOf(claims: JWTPayload): GoogleAccount {
  const { sub, email, email_verified: verified, name } = claims
  // Google's own ids are ASCII and at most this long.
  if (typeof sub !== 'string' || !/^[\x21-\x7e]{1,255}$/.test(sub))
    throw refusedToken('no usable subject')
  let address: string
  try {
    address = asAccountEmail(email)
  } catch {
    throw refusedToken('no usable address')
  }
  if (verified !== true)
    throw new GoogleSignInError('unverified', 'the address is not verified')
  const shown = nameOf(name)
  return {
    subject: sub,
    email: address,
    ...(shown == null ? {} : { name: shown })
  }
}

/** A name an account may hold, or undefined when nothing is left of it. */
function nameOf(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const name = raw
    .replace(/\p{Cc}/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, NAME_LENGTH)
    // The cut may have halved a character made of two units.
    .replace(/[\uD800-\uDBFF]$/, '')
  return name === '' ? undefined : asAccountName(name)
}
