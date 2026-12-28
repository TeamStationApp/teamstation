import { createHash } from 'node:crypto'
import { mkdtempSync, writeFileSync } from 'node:fs'
import type { AddressInfo, Server as NetServer } from 'node:net'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import {
  GOOGLE_SCOPE,
  type GoogleProvider,
  googleProvider
} from '../../src/server/auth/google/provider'
import { stackControl } from '../core/harness'
import { startPlacesStub } from '../core/placesStub'
import type { StackControl } from '../core/spec'
import {
  asGoogleControl,
  type GoogleClient,
  type GoogleFault,
  type GooglePerson,
  GoogleStandIn
} from './googleStandIn'
import { googleFromConfig, startFaultServer } from './server'
import { standInConfig } from './stackConfig'

const TOKEN = 'a-stack-token-that-is-long-enough-for-one'
const VERIFIER = 'a-code-verifier-of-the-length-the-server-makes-1'
const ICHIRO: GooglePerson = {
  subject: '1001',
  email: 'ichiro.suzuki@example.test',
  name: 'Ichiro "51" Suzuki',
  emailVerified: true
}

/** A port nothing uses now: the issuer's address holds it before it listens. */
async function freePort(): Promise<number> {
  const server: NetServer = createServer()
  await new Promise<void>(resolve => {
    server.listen(0, '127.0.0.1', resolve)
  })
  const { port } = server.address() as AddressInfo
  await new Promise(resolve => server.close(resolve))
  return port
}

/** The links of the account page, by what each says. */
function linksOf(html: string): Map<string, string> {
  return new Map(
    [...html.matchAll(/<a href="([^"]*)">(.*?)<\/a>/g)].map(
      ([, href, label]) => [
        label.replace(/<br>.*/, ''),
        href.replace(/&#38;/g, '&')
      ]
    )
  )
}

describe('the Google sign-in stand-in on a stack', function () {
  let started: Awaited<ReturnType<typeof startFaultServer>>
  let control: StackControl
  let google: GoogleProvider
  let client: GoogleClient

  beforeEach(async function () {
    const places = await freePort()
    const listen = await freePort()
    client = {
      clientId: 'web-client.example.test',
      clientSecret: 'stub',
      issuer: `http://127.0.0.1:${places}/google`,
      publicUrl: `http://127.0.0.1:${listen}`
    }
    started = await startFaultServer({
      listen: { host: '127.0.0.1', port: listen },
      target: 'http://127.0.0.1:9',
      places: { host: '127.0.0.1', port: places },
      modelPort: 0,
      speechPort: 0,
      token: TOKEN,
      google: client,
      log: () => undefined
    })
    control = stackControl({
      url: `${started.proxy.url}/__e2e/`,
      token: TOKEN
    })
    google = googleProvider({ settings: client, publicUrl: client.publicUrl })
  })
  afterEach(async function () {
    await started.close()
  })

  /** Google's page for one attempt. */
  const pageFor = async (over: Record<string, string> = {}): Promise<URL> => {
    const url = new URL(
      await google.authorizationUrl({
        state: 'state-1',
        nonce: 'nonce-1',
        codeVerifier: VERIFIER
      })
    )
    for (const [name, value] of Object.entries(over))
      url.searchParams.set(name, value)
    return url
  }
  /** Chooses `label` on the page and answers where the browser is sent. */
  const choose = async (label: string): Promise<URL> => {
    const page = await pageFor()
    const link = linksOf(await (await fetch(page)).text()).get(label)
    expect(link, label).not.equals(undefined)
    const sent = await fetch(new URL(link!, page), { redirect: 'manual' })
    expect(sent.status).equals(302)
    return new URL(sent.headers.get('location')!)
  }
  const codeFor = async (label: string): Promise<string> =>
    (await choose(label)).searchParams.get('code')!
  const failureOf = async (work: Promise<unknown>): Promise<string> =>
    await work.then(
      () => 'none',
      (error: unknown) => (error as Error).message
    )

  it('is named by the health check, whose page needs no token, only its script', async function () {
    const health = await fetch(`${started.proxy.url}/__e2e/health`)
    expect(await health.json()).deep.equals({
      ok: true,
      services: ['google-sign-in']
    })
    expect(
      (await fetch(`${started.proxy.url}/__e2e/google/authorize`)).status
    ).equals(400)
    for (const method of ['GET', 'PUT'])
      expect(
        (await fetch(`${started.proxy.url}/__e2e/google`, { method })).status
      ).equals(401)
  })

  it('signs a scripted person in with the server’s own client', async function () {
    await control.google.set({ people: [ICHIRO] })
    const back = await choose('Ichiro &#34;51&#34; Suzuki')
    expect(`${back.origin}${back.pathname}`).equals(
      `${client.publicUrl}/api/v1/auth/google/callback`
    )
    expect(back.searchParams.get('state')).equals('state-1')
    const code = back.searchParams.get('code')!
    const account = await google.verifyIdToken(
      await google.exchangeCode(code, VERIFIER),
      'nonce-1'
    )
    expect(account).deep.equals({
      subject: '1001',
      email: 'ichiro.suzuki@example.test',
      name: 'Ichiro "51" Suzuki'
    })
    // A code is good once.
    expect(await failureOf(google.exchangeCode(code, VERIFIER))).contains(
      'exchange'
    )
    expect(await control.google.read()).deep.equals({
      people: [ICHIRO],
      fault: null,
      scopes: [GOOGLE_SCOPE],
      exchanges: 2
    })
  })

  it('sends a cancelled choice, or somebody it does not know, back with Google’s refusal', async function () {
    await control.google.set({ people: [ICHIRO] })
    const cancelled = await choose('Cancel')
    expect(cancelled.searchParams.get('error')).equals('access_denied')
    expect(cancelled.searchParams.get('code')).equals(null)
    const unknown = await fetch(await pageFor({ choice: 'person:0' }), {
      redirect: 'manual'
    })
    expect(unknown.headers.get('location')).contains('error=access_denied')
  })

  it('shows no account page for what Google, or the spec, would refuse', async function () {
    for (const [over, words] of [
      [{ client_id: 'another' }, 'client_id'],
      [{ redirect_uri: 'https://elsewhere.example.test' }, 'redirect_uri'],
      [{ response_type: 'token' }, 'response_type'],
      [{ scope: 'openid email profile contacts' }, 'scope'],
      [{ scope: 'email' }, 'scope'],
      [{ code_challenge_method: 'plain' }, 'code_challenge'],
      [{ code_challenge: '' }, 'code_challenge'],
      [{ state: '' }, 'state'],
      [{ nonce: '' }, 'nonce']
    ] as Array<[Record<string, string>, string]>) {
      const answer = await fetch(await pageFor(over))
      expect(answer.status, words).equals(400)
      expect(await answer.text(), words).contains(words)
    }
    expect((await control.google.read()).scopes).deep.equals([])
  })

  it('trades a code only with the stack’s client, its address and the proof key', async function () {
    await control.google.set({ people: [ICHIRO] })
    const form = {
      grant_type: 'authorization_code',
      code_verifier: VERIFIER,
      client_id: client.clientId,
      client_secret: client.clientSecret,
      redirect_uri: `${client.publicUrl}/api/v1/auth/google/callback`
    }
    const name = 'Ichiro &#34;51&#34; Suzuki'
    for (const [over, status] of [
      [{}, 200],
      [{ client_id: 'another' }, 401],
      [{ client_secret: 'another' }, 401],
      [{ grant_type: 'refresh_token' }, 400],
      [{ redirect_uri: 'https://elsewhere.example.test' }, 400],
      [{ code_verifier: 'another' }, 400],
      [{ code: 'another' }, 400]
    ] as Array<[Record<string, string>, number]>) {
      const answer = await fetch(`${client.issuer}/token`, {
        method: 'POST',
        body: new URLSearchParams({
          ...form,
          code: await codeFor(name),
          ...over
        })
      })
      expect(answer.status, JSON.stringify(over)).equals(status)
    }
    const empty = await fetch(`${client.issuer}/token`, { method: 'POST' })
    expect(empty.status).equals(401)
    expect(createHash('sha256').update(VERIFIER).digest('base64url')).length(43)
  })

  it('gets wrong what it is told to', async function () {
    const attempt = async (fault: GoogleFault | null): Promise<string> => {
      await control.google.set({ people: [{ ...ICHIRO, name: '' }], fault })
      const code = await codeFor('')
      return await failureOf(
        google
          .exchangeCode(code, VERIFIER)
          .then(async token => await google.verifyIdToken(token, 'nonce-1'))
      )
    }
    expect(await attempt(null)).equals('none')
    expect(await attempt('token-down')).contains('503')
    for (const fault of [
      'wrong-audience',
      'wrong-nonce',
      'expired',
      'bad-signature'
    ] as const)
      expect(await attempt(fault), fault).not.equals('none')
  })

  it('refuses a script it cannot follow', async function () {
    for (const body of [
      { fault: 'none' },
      { people: 'all' },
      { people: [null] },
      { people: [{ subject: '', email: 'a@example.test' }] },
      { people: [{ subject: '1', email: '' }] },
      { people: [{ subject: '1', email: 'a@example.test', name: 5 }] },
      { people: [{ subject: '1', email: 'a@b.test', emailVerified: 'yes' }] }
    ]) {
      const reply = await fetch(`${started.proxy.url}/__e2e/google`, {
        method: 'PUT',
        headers: {
          authorization: `Bearer ${TOKEN}`,
          'content-type': 'application/json'
        },
        body: JSON.stringify(body)
      })
      expect(reply.status, JSON.stringify(body)).equals(400)
    }
    expect(asGoogleControl(null)).deep.equals({ people: [], fault: null })
    expect(
      asGoogleControl({ people: [{ subject: '1', email: 'a@example.test' }] })
        .people
    ).deep.equals([
      { subject: '1', email: 'a@example.test', name: '', emailVerified: true }
    ])
  })

  it('answers nothing else under its path, and leaves the rest to Places', async function () {
    expect((await fetch(`${client.issuer}/userinfo`)).status).equals(404)
    expect(
      (await fetch(`${client.issuer}/keys`, { method: 'POST' })).status
    ).equals(404)
    const places = await fetch(
      `${new URL(client.issuer).origin}/maps/api/timezone/json`
    )
    expect(places.status).equals(200)
  })
})

describe('a stack without the Google sign-in stand-in', function () {
  it('says so, and names no such service', async function () {
    const started = await startFaultServer({
      listen: { host: '127.0.0.1', port: 0 },
      target: 'http://127.0.0.1:9',
      token: TOKEN,
      // Settings alone are not enough: it answers on the Places listener.
      google: {
        clientId: 'c',
        clientSecret: 's',
        issuer: 'http://127.0.0.1:9/google',
        publicUrl: 'http://127.0.0.1:9'
      },
      log: () => undefined
    })
    try {
      const health = await fetch(`${started.proxy.url}/__e2e/health`)
      expect(await health.json()).deep.equals({ ok: true, services: [] })
      expect(
        (
          await fetch(`${started.proxy.url}/__e2e/google`, {
            headers: { authorization: `Bearer ${TOKEN}` }
          })
        ).status
      ).equals(404)
      expect(
        (await fetch(`${started.proxy.url}/__e2e/google/authorize`)).status
      ).equals(401)
    } finally {
      await started.close()
    }
  })

  it('is read from the checkout’s own server config', function () {
    const checkout = mkdtempSync(join(tmpdir(), 'google-config-'))
    const places = '127.0.0.1:9300'
    expect(googleFromConfig(checkout, places)).deep.equals({})
    writeFileSync(join(checkout, 'serverConfig.json'), '{}')
    expect(googleFromConfig(checkout, places)).deep.equals({})
    writeFileSync(
      join(checkout, 'serverConfig.json'),
      JSON.stringify(
        standInConfig({ primaryUrlOverride: 'stack.example.test' }, places)
      )
    )
    expect(googleFromConfig(checkout, places).google?.publicUrl).equals(
      'https://stack.example.test'
    )
  })

  it('leaves its paths to Places when there is none', async function () {
    const places = await startPlacesStub('127.0.0.1')
    try {
      expect((await fetch(`${places.url}/google/keys`)).status).equals(404)
    } finally {
      places.server.close()
    }
    const standIn = new GoogleStandIn({
      clientId: 'c',
      clientSecret: 's',
      issuer: 'i',
      publicUrl: 'https://stack.example.test'
    })
    expect(standIn.owns('/google/keys')).equals(true)
    expect(standIn.owns('/googlemaps')).equals(false)
  })
})
