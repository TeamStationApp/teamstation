import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

import {
  type CryptoKey,
  exportJWK,
  generateKeyPair,
  type JWK,
  SignJWT
} from 'jose'

/** What a test's issuer can be asked for. */
export type IssuerStep = 'discovery' | 'keys' | 'exchange'

/** How a step answers: a bad status, a body that is not JSON, or never. */
export type IssuerFault = { status: number } | 'badJson' | 'hang'

export const ISSUER_CLIENT_ID = 'web-client.example.test'

const PATHS: Record<string, IssuerStep> = {
  '/.well-known/openid-configuration': 'discovery',
  '/keys': 'keys',
  '/other-keys': 'keys',
  '/token': 'exchange'
}

/** An OpenID issuer on this machine, with a key pair of its own. */
export interface GoogleIssuer {
  url: string
  /** How many requests each step has had. */
  requests: Record<IssuerStep, number>
  /** The path of each request, in order. */
  paths: string[]
  /** The form each exchange posted, in order. */
  exchanges: URLSearchParams[]
  faults: Partial<Record<IssuerStep, IssuerFault>>
  /** The discovery document, which a test may change. */
  document: Record<string, string | undefined>
  /** What an exchange answers. */
  tokenReply: Record<string, unknown>
  /** An ID token the issuer signs, with a good token's claims under these. */
  idToken: (claims?: Record<string, unknown>) => Promise<string>
  /** Signs and publishes with a new key from now on, and no longer the old. */
  rotate: () => Promise<void>
  close: () => Promise<void>
}

export async function googleIssuer(): Promise<GoogleIssuer> {
  let signing: { kid: string; privateKey: CryptoKey; jwk: JWK }
  let made = 0
  const rotate = async (): Promise<void> => {
    const kid = `key-${++made}`
    const { publicKey, privateKey } = await generateKeyPair('RS256')
    signing = {
      kid,
      privateKey,
      jwk: { ...(await exportJWK(publicKey)), kid, alg: 'RS256', use: 'sig' }
    }
  }
  await rotate()

  const server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://issuer.example.test').pathname
    const step = PATHS[path]
    issuer.paths.push(path)
    if (step == null) {
      res.writeHead(404).end()
      return
    }
    issuer.requests[step]++
    let posted = ''
    req.on('data', chunk => {
      posted += String(chunk)
    })
    req.on('end', () => {
      if (step === 'exchange')
        issuer.exchanges.push(new URLSearchParams(posted))
      const fault = issuer.faults[step]
      if (fault === 'hang') return
      if (fault === 'badJson') {
        res.end('<html>')
        return
      }
      if (fault != null) {
        res.writeHead(fault.status).end('{}')
        return
      }
      res.setHeader('content-type', 'application/json')
      res.end(
        JSON.stringify(
          step === 'discovery'
            ? issuer.document
            : step === 'keys'
              ? { keys: [signing.jwk] }
              : issuer.tokenReply
        )
      )
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

  const issuer: GoogleIssuer = {
    url,
    requests: { discovery: 0, keys: 0, exchange: 0 },
    paths: [],
    exchanges: [],
    faults: {},
    document: {
      issuer: url,
      authorization_endpoint: `${url}/authorize`,
      token_endpoint: `${url}/token`,
      jwks_uri: `${url}/keys`
    },
    tokenReply: {},
    async idToken(claims = {}) {
      const now = Math.floor(Date.now() / 1000)
      return await new SignJWT({
        iss: issuer.document.issuer,
        aud: ISSUER_CLIENT_ID,
        sub: '100000000000000000001',
        email: 'ichiro.suzuki@example.test',
        email_verified: true,
        name: 'Ichiro Suzuki',
        picture: 'https://pictures.example.test/ichiro.png',
        nonce: 'nonce-1',
        iat: now,
        exp: now + 3600,
        ...claims
      })
        .setProtectedHeader({ alg: 'RS256', kid: signing.kid })
        .sign(signing.privateKey)
    },
    rotate,
    async close() {
      server.closeAllConnections()
      await new Promise(resolve => server.close(resolve))
    }
  }
  return issuer
}
