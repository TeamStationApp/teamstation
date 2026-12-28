import { createHash, randomBytes } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'

import {
  type CryptoKey,
  exportJWK,
  generateKeyPair,
  type JWK,
  SignJWT
} from 'jose'

/** The path, on the Places listener, the stand-in's issuer lives under. */
export const GOOGLE_ISSUER_PATH = '/google'

/** The control route a browser is sent to for the stand-in's account page. */
export const GOOGLE_AUTHORIZE_ROUTE = 'google/authorize'

/** All that TeamStation may ask Google for: who someone is, their address and their name. */
const ALLOWED_SCOPES = ['openid', 'email', 'profile']

/** What the token endpoint can get wrong. */
export const GOOGLE_FAULTS = [
  'token-down',
  'wrong-audience',
  'wrong-nonce',
  'expired',
  'bad-signature'
] as const

export type GoogleFault = (typeof GOOGLE_FAULTS)[number]

/** A Google account the stand-in's page offers. */
export interface GooglePerson {
  subject: string
  email: string
  name: string
  emailVerified: boolean
}

export interface GoogleControl {
  people: GooglePerson[]
  fault: GoogleFault | null
}

export interface GoogleView extends GoogleControl {
  /** The scope each account page was asked for, in order. */
  scopes: string[]
  /** How many codes the server has tried to trade. */
  exchanges: number
}

/** The stack's Google settings, as its server config has them. */
export interface GoogleClient {
  clientId: string
  clientSecret: string
  issuer: string
  /** The stack's public origin, which browsers reach and Google returns to. */
  publicUrl: string
}

/** A `PUT /__e2e/google` body, checked; what it leaves out is the default. */
export function asGoogleControl(body: unknown): GoogleControl {
  const { people = [], fault = null } = (body ?? {}) as {
    people?: unknown
    fault?: unknown
  }
  if (fault !== null && !GOOGLE_FAULTS.includes(fault as GoogleFault))
    throw new Error(`fault is null or one of ${GOOGLE_FAULTS.join(', ')}`)
  if (!Array.isArray(people)) throw new Error('people is a list')
  return {
    fault: fault as GoogleFault | null,
    people: people.map((row: Partial<GooglePerson> | null) => {
      const { subject, email, name = '', emailVerified = true } = row ?? {}
      if (
        typeof subject !== 'string' ||
        subject === '' ||
        typeof email !== 'string' ||
        email === '' ||
        typeof name !== 'string' ||
        typeof emailVerified !== 'boolean'
      )
        throw new Error(
          'a person is { subject, email, name?, emailVerified? }, the first two not empty'
        )
      return { subject, email, name, emailVerified }
    })
  }
}

interface Attempt {
  person: GooglePerson
  nonce: string
  challenge: string
}

interface SigningKey {
  privateKey: CryptoKey
  /** A key nobody is told of, for a signature that does not check. */
  otherKey: CryptoKey
  jwk: JWK
}

const KEY_ID = 'e2e'

async function makeKeys(): Promise<SigningKey> {
  const pair = await generateKeyPair('RS256')
  const other = await generateKeyPair('RS256')
  return {
    privateKey: pair.privateKey,
    otherKey: other.privateKey,
    jwk: {
      ...(await exportJWK(pair.publicKey)),
      kid: KEY_ID,
      alg: 'RS256',
      use: 'sig'
    }
  }
}

const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`)

function send(
  res: ServerResponse,
  status: number,
  body: string,
  type: string
): void {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' })
  res.end(body)
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  send(res, status, JSON.stringify(body), 'application/json')
}

function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
body { font: 1.125rem/1.4 system-ui, sans-serif; margin: 2rem auto; max-width: 24rem; padding: 0 1rem }
a { border: 1px solid #888; border-radius: .5rem; color: inherit; display: block; margin: 1rem 0; padding: 1rem; text-decoration: none }
</style>
<h1>${escapeHtml(title)}</h1>
${body}
</html>`
}

/**
 * Google, for a stack: an OpenID issuer whose accounts a scenario scripts.
 * The stack's server reads its discovery document and keys and trades codes
 * on the Places listener (`handle`); a browser picks an account on the
 * page the fault server hosts at the stack's public origin (`authorize`).
 * It holds the server to what Google would: the client, the return address,
 * the proof key and a code's one use, and to asking for no more than the
 * address and the name.
 */
export class GoogleStandIn {
  private readonly client: GoogleClient
  private control: GoogleControl = asGoogleControl({})
  private scopes: string[] = []
  private exchanges = 0
  private readonly codes = new Map<string, Attempt>()
  private keys: Promise<SigningKey> | undefined

  constructor(client: GoogleClient) {
    this.client = client
  }

  view(): GoogleView {
    return {
      ...this.control,
      scopes: [...this.scopes],
      exchanges: this.exchanges
    }
  }

  /** Replaces the script, forgetting the requests and the codes out. */
  set(control: GoogleControl): GoogleView {
    this.control = control
    this.scopes = []
    this.exchanges = 0
    this.codes.clear()
    return this.view()
  }

  /** Whether a request on the Places listener is the issuer's. */
  owns(path: string): boolean {
    return path.startsWith(`${GOOGLE_ISSUER_PATH}/`)
  }

  /** The issuer's discovery document, keys and token endpoint. */
  handle(req: IncomingMessage, res: ServerResponse): void {
    const { pathname } = new URL(req.url ?? '/', 'http://google')
    const { issuer, publicUrl } = this.client
    switch (`${req.method} ${pathname.slice(GOOGLE_ISSUER_PATH.length)}`) {
      case 'GET /.well-known/openid-configuration':
        req.resume()
        sendJson(res, 200, {
          issuer,
          authorization_endpoint: `${publicUrl}/__e2e/${GOOGLE_AUTHORIZE_ROUTE}`,
          token_endpoint: `${issuer}/token`,
          jwks_uri: `${issuer}/keys`
        })
        break
      case 'GET /keys':
        req.resume()
        this.signingKeys().then(
          ({ jwk }) => {
            sendJson(res, 200, { keys: [jwk] })
          },
          () => {
            sendJson(res, 500, { error: 'no keys' })
          }
        )
        break
      case 'POST /token': {
        const chunks: Buffer[] = []
        req.on('data', (chunk: Buffer) => chunks.push(chunk))
        req.on('end', () => {
          this.exchange(
            new URLSearchParams(Buffer.concat(chunks).toString()),
            res
          ).catch(() => {
            sendJson(res, 500, { error: 'server_error' })
          })
        })
        break
      }
      default:
        req.resume()
        sendJson(res, 404, { error: 'not found' })
    }
  }

  /**
   * The account page. Without `choice` it lists the scripted people and
   * Cancel; each is a link back here with its `choice`, which sends the
   * browser on to the return address with a code, or with Google's refusal.
   */
  authorize(req: IncomingMessage, res: ServerResponse): void {
    req.resume()
    const url = new URL(req.url ?? '/', this.client.publicUrl)
    const asked = url.searchParams
    const problem = this.problemWith(asked)
    if (problem != null) {
      send(
        res,
        400,
        page('Access blocked', `<p>${escapeHtml(problem)}</p>`),
        'text/html; charset=utf-8'
      )
      return
    }
    const choice = asked.get('choice')
    if (choice == null) {
      this.scopes.push(asked.get('scope')!)
      const link = (value: string, label: string): string => {
        const to = new URLSearchParams(asked)
        to.set('choice', value)
        return `<a href="?${escapeHtml(to.toString())}">${label}</a>`
      }
      send(
        res,
        200,
        page(
          'Choose an account',
          [
            ...this.control.people.map(({ subject, name, email }) =>
              link(
                `person:${subject}`,
                `${escapeHtml(name)}<br>${escapeHtml(email)}`
              )
            ),
            link('cancel', 'Cancel')
          ].join('\n')
        ),
        'text/html; charset=utf-8'
      )
      return
    }
    const back = new URL(asked.get('redirect_uri')!)
    back.searchParams.set('state', asked.get('state')!)
    const person = this.control.people.find(
      ({ subject }) => choice === `person:${subject}`
    )
    if (person == null) {
      back.searchParams.set('error', 'access_denied')
    } else {
      const code = randomBytes(24).toString('base64url')
      this.codes.set(code, {
        person,
        nonce: asked.get('nonce')!,
        challenge: asked.get('code_challenge')!
      })
      back.searchParams.set('code', code)
    }
    res.writeHead(302, { location: back.href, 'cache-control': 'no-store' })
    res.end()
  }

  private get redirectUri(): string {
    return `${this.client.publicUrl}/api/v1/auth/google/callback`
  }

  /** What Google would refuse to show its page for, or what TeamStation must never ask. */
  private problemWith(asked: URLSearchParams): string | undefined {
    const scopes = (asked.get('scope') ?? '').split(' ')
    const extra = scopes.filter(scope => !ALLOWED_SCOPES.includes(scope))
    if (asked.get('client_id') !== this.client.clientId)
      return 'client_id is not the stack’s'
    if (asked.get('redirect_uri') !== this.redirectUri)
      return 'redirect_uri is not the stack’s'
    if (asked.get('response_type') !== 'code') return 'response_type is code'
    if (extra.length > 0 || !scopes.includes('openid'))
      return `scope is at most ${ALLOWED_SCOPES.join(' ')}`
    if (
      asked.get('code_challenge_method') !== 'S256' ||
      (asked.get('code_challenge') ?? '') === ''
    )
      return 'an S256 code_challenge is needed'
    for (const name of ['state', 'nonce'])
      if ((asked.get(name) ?? '') === '') return `${name} is needed`
    return undefined
  }

  private async exchange(
    form: URLSearchParams,
    res: ServerResponse
  ): Promise<void> {
    this.exchanges++
    const { fault } = this.control
    if (fault === 'token-down') {
      sendJson(res, 503, { error: 'temporarily_unavailable' })
      return
    }
    const { clientId, clientSecret, issuer } = this.client
    if (
      form.get('client_id') !== clientId ||
      form.get('client_secret') !== clientSecret
    ) {
      sendJson(res, 401, { error: 'invalid_client' })
      return
    }
    const code = form.get('code') ?? ''
    const attempt = this.codes.get(code)
    this.codes.delete(code)
    const proof = createHash('sha256')
      .update(form.get('code_verifier') ?? '')
      .digest('base64url')
    if (
      attempt == null ||
      form.get('grant_type') !== 'authorization_code' ||
      form.get('redirect_uri') !== this.redirectUri ||
      proof !== attempt.challenge
    ) {
      sendJson(res, 400, { error: 'invalid_grant' })
      return
    }
    const keys = await this.signingKeys()
    const { person, nonce } = attempt
    const at = Math.floor(Date.now() / 1000) - (fault === 'expired' ? 7200 : 0)
    const idToken = await new SignJWT({
      iss: issuer,
      aud: fault === 'wrong-audience' ? 'another-client' : clientId,
      sub: person.subject,
      email: person.email,
      email_verified: person.emailVerified,
      ...(person.name === '' ? {} : { name: person.name }),
      // Google sends one with the name; TeamStation must not keep it.
      picture: 'https://pictures.example.test/person.png',
      nonce: fault === 'wrong-nonce' ? 'another-nonce' : nonce,
      iat: at,
      exp: at + 3600
    })
      .setProtectedHeader({ alg: 'RS256', kid: KEY_ID })
      .sign(fault === 'bad-signature' ? keys.otherKey : keys.privateKey)
    sendJson(res, 200, {
      access_token: 'unused',
      token_type: 'Bearer',
      expires_in: 3600,
      id_token: idToken
    })
  }

  private async signingKeys(): Promise<SigningKey> {
    this.keys ??= makeKeys()
    return await this.keys
  }
}
