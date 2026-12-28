import { EventEmitter } from 'node:events'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { createServer, type Server } from 'node:http'
import { type AddressInfo, connect, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'

import { expect } from 'chai'
import { after, before, describe, it } from 'mocha'
import { createTransport } from 'nodemailer'

import { transportOptions } from '../../src/server/email/sendMail'
import { logTransport } from '../../src/server/push/log'
import { stackControl } from '../core/harness'
import { stackDatabase } from './database'
import { MAIL_PORT } from './mailCapture'
import { PagesStandIn } from './pages'
import type { PlaylistRow } from './playlistRecord'
import type { CollectorLink, ValkeyReader } from './server'
import {
  capturesFromConfig,
  fixtureSeeder,
  hostPort,
  parseFaultServerArgs,
  SERVER_FAULTS,
  startFaultServer
} from './server'
import { encodeFrame } from './socketFrames'
import { MAIL_FROM, makeMailCert, standInConfig } from './stackConfig'

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)
const statusOf = (error: unknown): unknown =>
  (error as { status?: unknown }).status

const TOKEN = 'a'.repeat(64)

async function listen(server: Server): Promise<number> {
  return await new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      resolve((server.address() as AddressInfo).port)
    })
  })
}

describe('the fault server', function () {
  let api: Server
  let started: Awaited<ReturnType<typeof startFaultServer>>
  let base: string

  before(async function () {
    api = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{"teams":[]}')
    })
    // A socket upgrade is accepted, and then left to the client.
    api.on('upgrade', (_req, socket: Socket) => {
      socket.on('data', () => {})
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'
      )
    })
    const apiPort = await listen(api)
    started = await startFaultServer({
      listen: { host: '127.0.0.1', port: 0 },
      target: `http://127.0.0.1:${apiPort}`,
      places: { host: '127.0.0.1', port: 0 },
      token: TOKEN,
      modelPort: 0,
      speechPort: 0
    })
    base = started.proxy.url
  })

  after(async function () {
    await started.close()
    api.close()
  })

  const control = async (
    method: string,
    route: string,
    body?: unknown,
    token: string | null = TOKEN
  ): Promise<{ status: number; body: any }> => {
    const reply = await fetch(`${base}/__e2e/${route}`, {
      method,
      headers: {
        ...(token == null ? {} : { authorization: `Bearer ${token}` }),
        'content-type': 'application/json'
      },
      ...(body === undefined
        ? {}
        : { body: typeof body === 'string' ? body : JSON.stringify(body) })
    })
    return { status: reply.status, body: await reply.json() }
  }

  it('controls counted Google and Photon responses on the ordinary Places listener', async () => {
    expect(
      (await control('PUT', 'map-providers', { mode: 'answer' }, null)).status
    ).equals(401)
    // Google down is the stack's Places setting, never a stand-in answer.
    for (const mode of ['fail', 'invalid'])
      expect((await control('PUT', 'map-providers', { mode })).status).equals(
        400
      )
    const ask = async (): Promise<Response> =>
      await fetch(started.placesUrl + '/v1/places:searchText', {
        method: 'POST',
        body: JSON.stringify({ textQuery: 'Harbor' })
      })
    for (const mode of ['answer', 'empty']) {
      expect(
        (await control('PUT', 'map-providers', { mode, reset: true })).body
      ).deep.equals({ google: 0, photon: 0 })
      const answer = await ask()
      expect(answer.status).equals(200)
      expect((await answer.json()).places).length(mode === 'empty' ? 0 : 1)
      const fallback = await fetch(started.placesUrl + '/photon/api?q=Harbor')
      expect(
        (await fallback.json()).features[0].geometry.coordinates
      ).deep.equals([13, 35])
      expect((await control('GET', 'map-providers')).body).deep.equals({
        google: 1,
        photon: 1
      })
    }
    expect((await control('PUT', 'map-providers', null)).status).equals(200)
    expect((await (await ask()).json()).places[0].displayName.text).equals(
      'Neutral Field'
    )
  })

  it('answers its health with no token, and nothing else without the right one', async function () {
    // It captures nothing, so it names no service.
    expect(await control('GET', 'health', undefined, null)).deep.equals({
      status: 200,
      body: { ok: true, services: [] }
    })
    expect((await control('GET', 'fault', undefined, null)).status).equals(401)
    expect(
      (await control('GET', 'fault', undefined, 'b'.repeat(64))).status
    ).equals(401)
    expect((await control('GET', 'nowhere')).status).equals(404)
  })

  it("answers the caller's address behind the token: the first X-Forwarded-For hop, else the socket's", async function () {
    const caller = async (
      headers: Record<string, string>
    ): Promise<{ status: number; body: any }> => {
      const reply = await fetch(`${base}/__e2e/caller`, { headers })
      return { status: reply.status, body: await reply.json() }
    }
    const bearer = { authorization: `Bearer ${TOKEN}` }
    expect(
      await caller({ ...bearer, 'x-forwarded-for': '203.0.113.7, 10.0.0.2' })
    ).deep.equals({ status: 200, body: { address: '203.0.113.7' } })
    const direct = await caller(bearer)
    expect(direct.status).equals(200)
    expect(direct.body.address).matches(/127\.0\.0\.1$/)
    expect((await caller({ 'x-forwarded-for': '203.0.113.7' })).status).equals(
      401
    )
    expect(
      (
        await caller({
          authorization: `Bearer ${'b'.repeat(64)}`,
          'x-forwarded-for': '203.0.113.7'
        })
      ).status
    ).equals(401)
  })

  it('breaks the API while a fault is set, says so, and forwards again once cleared', async function () {
    const since = Date.now()
    expect(
      (await control('PUT', 'fault', { fault: 'api-500' })).body
    ).deep.equals({ fault: 'api-500' })
    expect((await control('GET', 'fault')).body).deep.equals({
      fault: 'api-500'
    })
    expect((await fetch(`${base}/api/v1/teams`)).status).equals(500)
    const errors = (await control('GET', `errors?since=${since}`)).body.errors
    expect(
      errors.map((row: { path: string; status: number }) => [
        row.path,
        row.status
      ])
    ).deep.equals([['/api/v1/teams', 500]])
    expect(
      (await control('GET', `injections?since=${since}`)).body.injections
    ).length(1)
    expect(
      (await control('GET', `errors?since=${Date.now() + 1000}`)).body.errors
    ).deep.equals([])
    expect((await control('PUT', 'fault', { fault: null })).status).equals(200)
    const reply = await fetch(`${base}/api/v1/teams`)
    expect(reply.status).equals(200)
    expect(await reply.json()).deep.equals({ teams: [] })
  })

  it('installs, lists, releases and clears request rules behind the token', async function () {
    const send = `${base}/api/v1/chat/conversations/cnv_1/messages`
    const rule = {
      class: 'send',
      action: 'hold-then-fail',
      status: 502,
      times: 1
    }
    expect((await control('GET', 'rules', undefined, null)).status).equals(401)
    expect((await control('PUT', 'rules', rule, null)).status).equals(401)
    expect((await control('DELETE', 'rules', undefined, null)).status).equals(
      401
    )
    expect(
      (await control('POST', 'rules/r1/release', undefined, null)).status
    ).equals(401)
    expect((await control('PUT', 'rules', { class: 'send' })).status).equals(
      400
    )
    const installed = (await control('PUT', 'rules', rule)).body.rule
    expect(installed).deep.include({ ...rule, matched: 0, held: 0 })
    const failed = fetch(send, { method: 'POST', body: '{}' })
    let listed: Array<{ held: number }> = []
    for (let i = 0; i < 100 && listed[0]?.held !== 1; i++) {
      await new Promise(resolve => setTimeout(resolve, 10))
      listed = (await control('GET', 'rules')).body.rules
    }
    expect(listed[0]).deep.include({ matched: 1, held: 1 })
    expect(
      (await control('POST', `rules/${installed.id}/release`)).body
    ).deep.equals({ settled: 1 })
    const reply = await failed
    expect([reply.status, (await reply.json()).code]).deep.equals([
      502,
      'internal'
    ])

    // A deferred request is forwarded when every rule is cleared.
    await control('PUT', 'rules', { class: 'send', action: 'defer' })
    const deferred = fetch(send, { method: 'POST', body: '{}' })
    for (
      let i = 0;
      i < 100 && (await control('GET', 'rules')).body.rules.at(-1)?.held !== 1;
      i++
    )
      await new Promise(resolve => setTimeout(resolve, 10))
    const cleared = (await control('DELETE', 'rules')).body
    expect(cleared.settled).equals(1)
    expect(cleared.cleared).length(2)
    const forwarded = await deferred
    expect([forwarded.status, await forwarded.json()]).deep.equals([
      200,
      { teams: [] }
    ])
    expect((await control('GET', 'rules')).body).deep.equals({ rules: [] })
  })

  it('records what a rule does to a request, behind the token', async function () {
    expect((await control('GET', 'recording', undefined, null)).status).equals(
      401
    )
    expect(
      (await control('GET', 'recording/sockets', undefined, null)).status
    ).equals(401)
    const from = (await control('GET', 'recording')).body.lastEvent as number
    const { rule } = (
      await control('PUT', 'rules', {
        class: 'send',
        action: 'hold-then-fail',
        status: 502,
        conversation: 'cnv_9'
      })
    ).body
    const held = fetch(`${base}/api/v1/chat/conversations/cnv_9/messages`, {
      method: 'POST',
      body: '{}'
    })
    for (
      let i = 0;
      i < 100 && (await control('GET', 'rules')).body.rules[0]?.held !== 1;
      i++
    )
      await new Promise(resolve => setTimeout(resolve, 10))
    expect((await control('DELETE', 'rules')).body.settled).equals(1)
    expect((await held).status).equals(502)
    const { events, lastEvent } = (
      await control('GET', `recording?after=${from}&conversation=cnv_9`)
    ).body
    expect(lastEvent).equals(from + 2)
    expect(events.map((event: { type: string }) => event.type)).deep.equals([
      'rule-matched',
      'rule-settled'
    ])
    expect(events[0]).deep.include({
      ruleId: rule.id,
      actorId: null,
      conversationId: 'cnv_9',
      method: 'POST',
      path: '/api/v1/chat/conversations/cnv_9/messages'
    })
    expect(events[1]).deep.include({
      ruleId: rule.id,
      outcome: 'failed',
      status: 502,
      by: 'clear'
    })
    expect(
      (await control('GET', `recording?after=${from}&type=media-request`)).body
        .events
    ).deep.equals([])
  })

  it('lists an open WebSocket with its status and the payload bytes it sent, until it closes', async function () {
    const client = connect(started.proxy.port, '127.0.0.1')
    try {
      await new Promise<void>(resolve => client.once('connect', resolve))
      let reply = ''
      client.on('data', data => {
        reply += String(data)
      })
      client.write(
        Buffer.concat([
          Buffer.from(
            'GET /socket HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'
          ),
          encodeFrame(1, '{"hello":1}', { mask: Buffer.from([1, 2, 3, 4]) })
        ])
      )
      let sockets: Array<{ status: number; clientPayloadBytes: number }> = []
      for (let i = 0; i < 100 && sockets[0]?.clientPayloadBytes !== 11; i++) {
        await new Promise(resolve => setTimeout(resolve, 10))
        sockets = (await control('GET', 'recording/sockets')).body.sockets
      }
      expect(reply).includes('101')
      expect(sockets).length(1)
      expect(sockets[0]).deep.include({
        status: 101,
        path: '/socket',
        actorId: null,
        clientPayloadBytes: 11,
        serverPayloadBytes: 0
      })
      client.destroy()
      for (let i = 0; i < 100 && sockets.length > 0; i++) {
        await new Promise(resolve => setTimeout(resolve, 10))
        sockets = (await control('GET', 'recording/sockets')).body.sockets
      }
      expect(sockets).deep.equals([])
    } finally {
      client.destroy()
    }
  })

  it('refuses a fault it cannot apply, and a body that is not JSON', async function () {
    expect(SERVER_FAULTS).includes('api-500').and.not.includes('app-crash')
    expect(
      (await control('PUT', 'fault', { fault: 'app-crash' })).status
    ).equals(400)
    expect((await control('PUT', 'fault', '{not json')).status).equals(400)
    expect((await control('GET', 'fault')).body).deep.equals({ fault: null })
  })

  it('applies the stream faults, refuses an unknown name, and answers the stream route with no token', async function () {
    expect(SERVER_FAULTS).includes('frozen-video').and.includes('no-audio')
    for (const fault of ['frozen-video', 'no-audio']) {
      expect(await control('PUT', 'fault', { fault })).deep.equals({
        status: 200,
        body: { fault }
      })
    }
    // A JSON route under a stream fault is the API's own.
    expect(await (await fetch(`${base}/api/v1/teams`)).json()).deep.equals({
      teams: []
    })
    expect(
      (await control('PUT', 'fault', { fault: 'no-such-fault' })).status
    ).equals(400)
    // The stream route needs no token: a nonce and index no playlist named is a 404.
    const stream = await fetch(`${base}/__e2e/stream/0123abcd/0`)
    expect([stream.status, await stream.text()]).deep.equals([
      404,
      'no stream source 0\n'
    ])
    // With the file's name a rewritten playlist puts after the index, too.
    expect(
      (await fetch(`${base}/__e2e/stream/0123abcd/0/init.mp4`)).status
    ).equals(404)
    // Every other control route, and a stream route that is not an index, still does.
    expect((await control('GET', 'stream/x', undefined, null)).status).equals(
      401
    )
    expect((await control('GET', 'stream', undefined, null)).status).equals(401)
    expect((await control('GET', 'stream/0', undefined, null)).status).equals(
      401
    )
    expect((await control('GET', 'injections', undefined, null)).status).equals(
      401
    )
    expect((await control('PUT', 'fault', { fault: null })).status).equals(200)
  })

  it('lets go of the requests api-hang held once it is cleared', async function () {
    await control('PUT', 'fault', { fault: 'api-hang' })
    const hung = fetch(`${base}/api/v1/teams`).then(
      reply => reply.status,
      () => 'let go'
    )
    await new Promise(resolve => setTimeout(resolve, 50))
    await control('PUT', 'fault', { fault: null })
    expect(await hung).equals('let go')
  })

  it('serves the stand-ins behind the token, the beacon to anyone, and delays and logs the API', async function () {
    expect((await control('GET', 'speech', undefined, null)).status).equals(401)
    expect((await control('GET', 'speech')).body).deep.include({ begun: 0 })
    expect((await fetch(`${base}/__tess/beacon`)).status).equals(204)
    expect((await control('GET', 'beacon')).body).deep.equals({ hits: 1 })
    await control('PUT', 'delay', { prefix: '/api/v1/teams', ms: 300 })
    const startedAt = Date.now()
    expect((await fetch(`${base}/api/v1/teams/t1`)).status).equals(200)
    expect(Date.now() - startedAt).greaterThanOrEqual(290)
    await control('PUT', 'delay', null)
    const logged = await control(
      'GET',
      `requests?since=${startedAt}&path=/api/v1/teams`
    )
    expect(
      logged.body.requests.map((row: { path: string }) => row.path)
    ).includes('/api/v1/teams/t1')
    expect(started.standIns?.model.baseUrl).matches(
      /^http:\/\/127\.0\.0\.1:\d+\/v1$/
    )
  })

  it('serves the Places stand-in beside it', async function () {
    expect(started.placesUrl).matches(/^http:\/\/127\.0\.0\.1:\d+$/)
    const reply = await fetch(`${started.placesUrl}/nowhere`)
    expect(reply.status).equals(404)
  })

  it('scripts the Jev stand-in on the Places listener, behind the token', async function () {
    expect((await control('GET', 'jev', undefined, null)).status).equals(401)
    expect((await control('GET', 'jev')).body).deep.equals({
      passThrough: false,
      rule: {},
      queries: {},
      requests: []
    })
    const set = await control('PUT', 'jev', {
      rule: { nouls: { 'Hawks Gold': 0.9 } }
    })
    expect(set.status).equals(200)
    expect(set.body.rule).deep.equals({ nouls: { 'Hawks Gold': 0.9 } })
    const answered = await fetch(`${started.placesUrl}/v1/systemone`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        state: { query: 'hawk', candidates: { c1: { name: 'Hawks Gold' } } },
        questions: { c1: { type: 'noul' } }
      })
    })
    expect((await answered.json()).answers.c1.noul).equals(0.9)
    const seen = (await control('GET', 'jev')).body.requests
    expect(seen.map((row: { query: string }) => row.query)).deep.equals([
      'hawk'
    ])
    expect(started.jev?.view().requests).length(1)
    // A new script forgets the requests seen under the last one.
    expect((await control('PUT', 'jev', {})).body.requests).deep.equals([])
  })

  it('refuses a Jev script it cannot follow, and a body that is not JSON', async function () {
    const refused = await control('PUT', 'jev', { rule: { status: 'x' } })
    expect(refused.status).equals(400)
    expect(refused.body.error).includes('status')
    expect((await control('PUT', 'jev', '{not json')).status).equals(400)
    expect((await control('PUT', 'fault', 'null')).status).equals(400)
    expect((await control('DELETE', 'jev')).status).equals(404)
  })
})

describe('the fault server’s pages stand-in', function () {
  let api: Server
  let started: Awaited<ReturnType<typeof startFaultServer>>
  let base: string
  let apiHits = 0

  before(async function () {
    api = createServer((_req, res) => {
      apiHits += 1
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{}')
    })
    const apiPort = await listen(api)
    started = await startFaultServer({
      listen: { host: '127.0.0.1', port: 0 },
      target: `http://127.0.0.1:${apiPort}`,
      token: TOKEN
    })
    base = started.proxy.url
  })

  after(async function () {
    await started.close()
    api.close()
  })

  const page = async (
    path: string,
    init: { method?: string; signal?: AbortSignal } = {}
  ): Promise<Response> =>
    await fetch(`${base}${path}`, {
      ...init,
      headers: { 'x-e2e-site': 'pages' }
    })

  const script = async (body: unknown, token = TOKEN): Promise<Response> =>
    await fetch(`${base}/__e2e/pages`, {
      method: 'PUT',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json'
      },
      body: typeof body === 'string' ? body : JSON.stringify(body)
    })

  const requests = async (since: number): Promise<any[]> =>
    (
      await (
        await fetch(`${base}/__e2e/pages/requests?since=${since}`, {
          headers: { authorization: `Bearer ${TOKEN}` }
        })
      ).json()
    ).requests

  it('answers any path with a page that prints its address, never the API', async function () {
    const before = apiHits
    const reply = await page('/somewhere/else?x=1')
    expect(reply.status).equals(200)
    expect(reply.headers.get('content-type')).contains('text/html')
    const text = await reply.text()
    expect(text).contains('<title>Chat link destination</title>')
    expect(text).contains('location.pathname + location.search + location.hash')
    expect(apiHits).equals(before)
    // Without the site's mark the same path goes to the API as before.
    await fetch(`${base}/somewhere/else`)
    expect(apiHits).equals(before + 1)
  })

  it('serves a scripted path with its type, body and headers', async function () {
    const put = await script({
      '/shared': {
        type: 'text/html',
        body: '<title>Shared page</title>',
        headers: { 'access-control-allow-origin': '*' }
      },
      '/closed': { body: '<title>Closed page</title>' },
      '/card.png': {
        type: 'image/png',
        body: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64'),
        encoding: 'base64'
      }
    })
    expect(put.status).equals(200)
    expect((await put.json()).paths).deep.equals([
      '/card.png',
      '/closed',
      '/shared'
    ])
    const card = await page('/card.png')
    expect([...new Uint8Array(await card.arrayBuffer())]).deep.equals([
      0x89, 0x50, 0x4e, 0x47
    ])
    const shared = await page('/shared')
    expect(await shared.text()).equals('<title>Shared page</title>')
    expect(shared.headers.get('access-control-allow-origin')).equals('*')
    const closed = await page('/closed')
    expect(await closed.text()).equals('<title>Closed page</title>')
    expect(closed.headers.get('access-control-allow-origin')).equals(null)
    expect(closed.headers.get('content-type')).contains('text/html')
    const listed = await fetch(`${base}/__e2e/pages`, {
      headers: { authorization: `Bearer ${TOKEN}` }
    })
    expect((await listed.json()).paths).deep.equals([
      '/card.png',
      '/closed',
      '/shared'
    ])
  })

  it('logs every request it served, since a time', async function () {
    await new Promise(resolve => setTimeout(resolve, 5))
    const since = Date.now()
    await page('/logged?probe=one')
    await page('/logged', { method: 'HEAD' })
    const rows = await requests(since)
    expect(rows.map(row => [row.method, row.path, row.query])).deep.equals([
      ['GET', '/logged', '?probe=one'],
      ['HEAD', '/logged', '']
    ])
    expect(rows[0].probe).equals('one')
    expect(await requests(Date.now() + 60_000)).deep.equals([])
  })

  it('holds a probe page, and answers its HEAD 204 only while the GET is held', async function () {
    await script({
      '/pending': { body: '<title>Delayed</title>', holdMs: 400, probe: true }
    })
    const probe = '/pending?probe=p1'
    expect((await page(probe, { method: 'HEAD' })).status).equals(404)
    const started = Date.now()
    const held = page(probe)
    await new Promise(resolve => setTimeout(resolve, 100))
    expect((await page(probe, { method: 'HEAD' })).status).equals(204)
    expect(
      (await page('/pending?probe=other', { method: 'HEAD' })).status
    ).equals(404)
    // A second GET of a probe that is already held is refused.
    expect((await page(probe)).status).equals(429)
    const reply = await held
    expect(Date.now() - started).at.least(350)
    expect(await reply.text()).equals('<title>Delayed</title>')
    expect((await page(probe, { method: 'HEAD' })).status).equals(404)
  })

  it('frees a probe when its client closes the held GET', async function () {
    await script({
      '/pending': { body: 'late', holdMs: 5000, probe: true }
    })
    const abort = new AbortController()
    const held = page('/pending?probe=p2', { signal: abort.signal }).catch(
      (error: unknown) => error
    )
    await new Promise(resolve => setTimeout(resolve, 100))
    expect((await page('/pending?probe=p2', { method: 'HEAD' })).status).equals(
      204
    )
    abort.abort()
    await held
    await new Promise(resolve => setTimeout(resolve, 100))
    expect((await page('/pending?probe=p2', { method: 'HEAD' })).status).equals(
      404
    )
    // A held page without its probe, or another method, is refused.
    expect((await page('/pending')).status).equals(429)
    expect((await page('/pending', { method: 'POST' })).status).equals(405)
  })

  it('holds a page with no probe, and refuses a script it cannot follow', async function () {
    await script({ '/slow': { body: 'slow', holdMs: 150 } })
    const at = Date.now()
    expect(await (await page('/slow')).text()).equals('slow')
    expect(Date.now() - at).at.least(120)
    for (const bad of [
      [],
      { nope: { body: 'x' } },
      { '/a': null },
      { '/a': {} },
      { '/a': { body: 'x', type: 1 } },
      { '/a': { body: 'x', headers: { a: 1 } } },
      { '/a': { body: 'x', holdMs: -1 } },
      { '/a': { body: 'x', probe: 'yes' } },
      { '/a': { body: 'x', encoding: 'hex' } }
    ]) {
      expect((await script(bad)).status, JSON.stringify(bad)).equals(400)
    }
    expect((await script('not json')).status).equals(400)
    expect((await script({}, 'b'.repeat(64))).status).equals(401)
  })
})

describe('a fault server with no pages stand-in', function () {
  it('answers its pages routes 404', async function () {
    const { controlRoutes } = await import('./server')
    const route = controlRoutes(() => {
      throw new Error('unused')
    }, TOKEN)
    const req = Object.assign(new PassThrough(), {
      url: '/__e2e/pages',
      method: 'GET',
      headers: { authorization: `Bearer ${TOKEN}` }
    })
    let status = 0
    const res = {
      writeHead: (code: number) => {
        status = code
      },
      end: () => undefined
    }
    expect(route(req as never, res as never)).equals(true)
    expect(status).equals(404)
  })
})

describe('the fault server’s API log route', function () {
  const serve = async (
    apiLog?: string
  ): Promise<{
    get: (
      route: string,
      token?: string | null
    ) => Promise<{ status: number; body: any }>
    close: () => Promise<void>
  }> => {
    const started = await startFaultServer({
      listen: { host: '127.0.0.1', port: 0 },
      target: 'http://127.0.0.1:1',
      token: TOKEN,
      ...(apiLog == null ? {} : { apiLog })
    })
    return {
      get: async (route, token = TOKEN) => {
        const reply = await fetch(`${started.proxy.url}/__e2e/${route}`, {
          headers: token == null ? {} : { authorization: `Bearer ${token}` }
        })
        return { status: reply.status, body: await reply.json() }
      },
      close: started.close
    }
  }

  it('answers the API’s log lines since a time, behind the token', async function () {
    const dir = mkdtempSync(join(tmpdir(), 'e2e-faults-log-'))
    const log = join(dir, 'api.log')
    writeFileSync(log, 'worker 1 listening on 127.0.0.1:9100\n')
    const server = await serve(log)
    try {
      expect((await server.get('api-log', null)).status).equals(401)
      expect((await server.get('api-log', 'b'.repeat(64))).status).equals(401)
      const first = await server.get('api-log?since=0')
      expect(first.status).equals(200)
      expect(first.body.lines.map((line: any) => line.text)).deep.equals([
        'worker 1 listening on 127.0.0.1:9100'
      ])
      const read = first.body.lines[0].at as number
      expect(read).a('number')
      await new Promise(resolve => setTimeout(resolve, 5))
      const after = Date.now()
      writeFileSync(log, 'jev: ranked by jev-1\n', { flag: 'a' })
      const since = await server.get(`api-log?since=${after}`)
      expect(since.body.lines.map((line: any) => line.text)).deep.equals([
        'jev: ranked by jev-1'
      ])
      expect(since.body.lines[0].at).at.least(after)
      // No since, or one that is not a number, is the whole log.
      expect((await server.get('api-log')).body.lines.length).equals(2)
      expect((await server.get('api-log?since=soon')).body.lines.length).equals(
        2
      )
    } finally {
      await server.close()
    }
  })

  it('says why when the log cannot be read, and 501 with no log to read', async function () {
    const missing = join(
      mkdtempSync(join(tmpdir(), 'e2e-faults-log-')),
      'api.log'
    )
    const server = await serve(missing)
    try {
      const reply = await server.get('api-log?since=0')
      expect(reply.status).equals(503)
      expect(reply.body.error).equals(
        `the API log at ${missing} cannot be read: ENOENT`
      )
    } finally {
      await server.close()
    }
    const none = await serve()
    try {
      const reply = await none.get('api-log?since=0')
      expect(reply.status).equals(501)
      expect(reply.body.error).equals('this fault server reads no API log')
    } finally {
      await none.close()
    }
  })
})

describe('the fault server’s mail and push captures', function () {
  let dir: string
  let apiLog: string
  let pushLog: string
  let caFile: string
  let started: Awaited<ReturnType<typeof startFaultServer>>
  let control: ReturnType<typeof stackControl>

  before(async function () {
    dir = mkdtempSync(join(tmpdir(), 'e2e-faults-captures-'))
    apiLog = join(dir, 'api.log')
    pushLog = join(dir, 'push.log')
    writeFileSync(apiLog, 'worker 1 listening\n')
    caFile = makeMailCert(join(dir, 'mail'))
    started = await startFaultServer({
      listen: { host: '127.0.0.1', port: 0 },
      target: 'http://127.0.0.1:1',
      token: TOKEN,
      apiLog,
      mail: {
        port: 0,
        tls: {
          cert: readFileSync(caFile),
          key: readFileSync(join(dir, 'mail', 'key.pem'))
        }
      },
      pushLog
    })
    control = stackControl({ url: `${started.proxy.url}/__e2e/`, token: TOKEN })
  })

  after(async function () {
    await started.close()
    rmSync(dir, { recursive: true, force: true })
  })

  /** Sends as the stack's server does: its own transport options, at the capture. */
  const send = async (
    to: string,
    subject: string,
    text: string
  ): Promise<void> => {
    const transport = createTransport(
      transportOptions({
        host: '127.0.0.1',
        port: started.mailPort!,
        secure: false,
        user: '',
        password: '',
        fromAddress: MAIL_FROM,
        fromName: 'TeamStation',
        caFile
      })
    )
    try {
      await transport.sendMail({
        from: `TeamStation <${MAIL_FROM}>`,
        to,
        subject,
        text,
        html: `<p>${text}</p>`
      })
    } finally {
      transport.close()
    }
  }

  it('names both in its health, with no token', async function () {
    const reply = await fetch(`${started.proxy.url}/__e2e/health`)
    expect(await reply.json()).deep.equals({
      ok: true,
      services: ['mail-capture', 'push-capture']
    })
  })

  it('answers the mail an address was sent since a time, through the harness’s stack control', async function () {
    const since = Date.now()
    await send('e2e+other@example.test', 'Not yours', 'Hello')
    await send(
      'e2e+invite@example.test',
      'Ichiro has invited you to watch Demo Hawks',
      'Open this to accept: https://s1.teamstation.app/invite/x'
    )
    const reply = (await control.mail('e2e+invite@example.test', since)) as {
      messages: Array<Record<string, unknown>>
    }
    expect(reply.messages).has.length(1)
    expect(reply.messages[0]).deep.include({
      from: `TeamStation <${MAIL_FROM}>`,
      to: ['e2e+invite@example.test'],
      subject: 'Ichiro has invited you to watch Demo Hawks',
      body: 'Open this to accept: https://s1.teamstation.app/invite/x'
    })
    expect(reply.messages[0].at).at.least(since)
    // As `ctx.mail` finds it: by who it is from.
    expect(String(reply.messages[0].from)).contains('noreply@')
    expect(
      (
        (await control.mail(
          'e2e+invite@example.test',
          Date.now() + 60_000
        )) as {
          messages: unknown[]
        }
      ).messages
    ).deep.equals([])
    // The token guards it.
    expect(
      (await fetch(`${started.proxy.url}/__e2e/mail?to=x&since=0`)).status
    ).equals(401)
  })

  it('writes a captured sign-in code to the API’s log, where rigs read it', async function () {
    await send(
      'e2e+fx@example.test',
      '654321 is your TeamStation sign-in code',
      'Tap to sign in: https://s1.teamstation.app/signin/tok-1 Or type the code instead.'
    )
    const log = readFileSync(apiLog, 'utf8')
    expect(log).contains(
      '[mail capture] sign-in code for e2e+fx@example.test: 654321\n[mail capture] link: https://s1.teamstation.app/signin/tok-1\n'
    )
    // And the API log route reads it back.
    const lines = (await control.apiLog!(0)).map(line => line.text)
    expect(lines).includes(
      '[mail capture] sign-in code for e2e+fx@example.test: 654321'
    )
  })

  it('answers the pushes the server logged since a time, through the harness’s stack control', async function () {
    const log = logTransport(pushLog, () => new Date(Date.now() + 1000))
    const since = Date.now()
    await log.send(
      {
        id: 'reg-1',
        userId: 'user-1',
        platform: 'android',
        address: 'token-android',
        environment: 'production'
      },
      {
        platform: 'android',
        priority: 'high',
        data: {
          payload: JSON.stringify({ t: 'event', u: 'user-1', tag: 'event:e1' })
        }
      }
    )
    const reply = (await control.push(since)) as {
      pushes: Array<Record<string, unknown>>
    }
    expect(reply.pushes).has.length(1)
    expect(reply.pushes[0]).deep.include({
      via: 'fcm',
      to: 'token-android',
      tag: 'event:e1',
      payload: { t: 'event', u: 'user-1', tag: 'event:e1' }
    })
    expect(reply.pushes[0].at).at.least(since)
    expect(
      ((await control.push(Date.now() + 60_000)) as { pushes: unknown[] })
        .pushes
    ).deep.equals([])
  })

  it('answers 501 for each capture it does not have', async function () {
    const none = await startFaultServer({
      listen: { host: '127.0.0.1', port: 0 },
      target: 'http://127.0.0.1:1',
      token: TOKEN
    })
    try {
      const bare = stackControl(
        { url: `${none.proxy.url}/__e2e/`, token: TOKEN },
        fetch,
        { default: 5000 },
        []
      )
      let mail: unknown
      await bare.mail('x@example.test', 0).catch((error: unknown) => {
        mail = error
      })
      expect(String(mail)).contains(
        '501: {"error":"this fault server captures no mail"}'
      )
      let push: unknown
      await bare.push(0).catch((error: unknown) => {
        push = error
      })
      expect(String(push)).contains('this fault server captures no pushes')
    } finally {
      await none.close()
    }
  })
})

describe('the captures a stack’s server config is wired to', function () {
  it('starts the mail capture with its certificate, and the push capture on its log, as stackConfig.ts wrote them', function () {
    const checkout = mkdtempSync(join(tmpdir(), 'e2e-faults-checkout-'))
    try {
      expect(capturesFromConfig(checkout)).deep.equals({})
      const caFile = makeMailCert(join(checkout, '.e2eMailCapture'))
      writeFileSync(
        join(checkout, 'serverConfig.json'),
        JSON.stringify(
          standInConfig({}, '127.0.0.1:9300', {
            caFile,
            pushLog: join(checkout, 'push.log')
          })
        )
      )
      const wired = capturesFromConfig(checkout)
      expect(wired.mail?.port).equals(MAIL_PORT)
      expect(wired.mail?.tls?.cert).equals(readFileSync(caFile, 'utf8'))
      expect(String(wired.mail?.tls?.key)).contains('PRIVATE KEY')
      expect(wired.pushLog).equals(join(checkout, 'push.log'))
      // A key that cannot be read starts no mail capture.
      const said: unknown[] = []
      const error = console.error
      console.error = (...args: unknown[]) => said.push(args.join(' '))
      try {
        expect(
          capturesFromConfig(checkout, file => {
            if (file.endsWith('key.pem')) throw new Error('EACCES')
            return readFileSync(file, 'utf8')
          })
        ).deep.equals({ pushLog: join(checkout, 'push.log') })
        writeFileSync(join(checkout, 'serverConfig.json'), '{')
        expect(capturesFromConfig(checkout)).deep.equals({})
      } finally {
        console.error = error
      }
      expect(said).has.length(2)
    } finally {
      rmSync(checkout, { recursive: true, force: true })
    }
  })
})

describe('a fault server with no Places listener', function () {
  it('has no Jev stand-in to script', async function () {
    const started = await startFaultServer({
      listen: { host: '127.0.0.1', port: 0 },
      target: 'http://127.0.0.1:1',
      token: TOKEN
    })
    try {
      expect(started.jev).equals(undefined)
      const reply = await fetch(`${started.proxy.url}/__e2e/jev`, {
        headers: { authorization: `Bearer ${TOKEN}` }
      })
      expect(reply.status).equals(404)
      expect((await reply.json()).error).includes('no Jev stand-in')
    } finally {
      await started.close()
    }
  })
})

describe('the fault server’s request log', function () {
  it("logs each request to a game's events and tags and to analytics, and no other, to its log and not to errors", async function () {
    const api = createServer((req, res) => {
      res.writeHead(req.method === 'POST' ? 409 : 200, {
        'content-type': 'application/json'
      })
      res.end('{}')
    })
    const apiPort = await listen(api)
    const lines: string[] = []
    const started = await startFaultServer({
      listen: { host: '127.0.0.1', port: 0 },
      target: `http://127.0.0.1:${apiPort}`,
      token: TOKEN,
      log: line => lines.push(line)
    })
    try {
      const base = started.proxy.url
      await (
        await fetch(`${base}/api/v1/games/gam_1/events`, {
          method: 'POST',
          body: '{}'
        })
      ).text()
      await (await fetch(`${base}/api/v1/games/gam_1/events?since=2`)).text()
      await (
        await fetch(`${base}/api/v1/games/gam_1/tags/evt_1?x=1`, {
          method: 'PUT',
          body: '{}'
        })
      ).text()
      await (
        await fetch(`${base}/api/v1/analytics/events`, {
          method: 'POST',
          body: '{}'
        })
      ).text()
      await (await fetch(`${base}/api/v1/teams`)).text()
      // The line is written once the answer has closed.
      const until = Date.now() + 2000
      while (lines.length < 4 && Date.now() < until)
        await new Promise(resolve => setTimeout(resolve, 20))
      expect(lines).has.length(4)
      expect(lines[0]).matches(
        /^events POST \/api\/v1\/games\/gam_1\/events 409 \d+ms at \d{4}-/
      )
      expect(lines[1]).matches(
        /^events GET \/api\/v1\/games\/gam_1\/events 200 \d+ms at /
      )
      expect(lines[2]).matches(
        /^tags PUT \/api\/v1\/games\/gam_1\/tags\/evt_1 200 \d+ms at /
      )
      expect(lines[3]).matches(
        /^analytics POST \/api\/v1\/analytics\/events 409 \d+ms at /
      )
      expect(started.proxy.errors).deep.equals([])
    } finally {
      await started.close()
      api.close()
    }
  })
})

describe('the fault server’s playlist record', function () {
  it('answers what each player was sent since a moment, to the token’s holder alone', async function () {
    const playlist = '#EXTM3U\n#EXTINF:4.000,\nseg0.m4s\n'
    const api = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' })
      res.end(playlist)
    })
    const apiPort = await listen(api)
    const started = await startFaultServer({
      listen: { host: '127.0.0.1', port: 0 },
      target: `http://127.0.0.1:${apiPort}`,
      token: TOKEN,
      log: () => undefined
    })
    try {
      const base = started.proxy.url
      const rows = async (since: number): Promise<PlaylistRow[]> => {
        const reply = await fetch(`${base}/__e2e/playlists?since=${since}`, {
          headers: { authorization: `Bearer ${TOKEN}` }
        })
        return ((await reply.json()) as { playlists: PlaylistRow[] }).playlists
      }
      const read = async (video: string): Promise<string> =>
        await (
          await fetch(`${base}/api/v1/videos/${video}/hls/index.m3u8?t=secret`)
        ).text()
      expect(await read('v1')).equals(playlist)
      await new Promise(resolve => setTimeout(resolve, 5))
      const between = Date.now()
      expect(await read('v2')).equals(playlist)
      expect((await rows(0)).map(row => row.video)).deep.equals(['v1', 'v2'])
      expect((await rows(between)).map(row => row.video)).deep.equals(['v2'])
      expect(JSON.stringify(await rows(0))).not.includes('secret')
      expect((await fetch(`${base}/__e2e/playlists`)).status).equals(401)
    } finally {
      await started.close()
      api.close()
    }
  })
})

describe('the fault server’s command line', function () {
  it('gives the media work the checkout’s broadcaster actions', async function () {
    const checkout = mkdtempSync(join(tmpdir(), 'e2e-faults-checkout-'))
    const file = join(checkout, 'token')
    writeFileSync(file, `${TOKEN}\n`)
    writeFileSync(
      join(checkout, 'serverConfig.json'),
      JSON.stringify({
        mediaDir: join(checkout, 'media'),
        live: { port: 1936 }
      })
    )
    const { remux } = parseFaultServerArgs(
      [
        ...['--listen', '127.0.0.1:9200', '--target', 'http://127.0.0.1:9100'],
        ...['--token-file', file, '--checkout', checkout]
      ],
      {}
    )
    const act = remux!(new PagesStandIn())
    expect(await act({ action: 'ingest-files', videoId: 'vid_1' })).deep.equals(
      { live: { port: 1936 }, names: [], sizes: {}, master: '' }
    )
    // The media family's actions are the route's too.
    const refusal = await act({ action: 'none' }).catch(messageOf)
    for (const action of [
      'test-pattern',
      'test-pattern-live',
      'recording',
      'media-job',
      'still',
      'clip',
      'blob',
      'broadcast-status',
      'broadcast-stop'
    ]) {
      expect(refusal).contains(action)
    }
    // A broadcast's id the live test pattern does not know is the broadcaster's.
    expect(
      await act({ action: 'broadcast-status', id: 'bc1' }).catch(statusOf)
    ).equals(404)
    expect(
      await act({ action: 'test-pattern', gameId: 'g' }).catch(statusOf)
    ).equals(400)
  })

  it('reads its options and the token from its file', function () {
    const file = join(mkdtempSync(join(tmpdir(), 'e2e-faults-')), 'token')
    writeFileSync(file, `${TOKEN}\n`)
    const { remux, valkey, setMapProfile, readLivePlaces, ...parsed } =
      parseFaultServerArgs(
        [
          '--listen',
          '127.0.0.1:9200',
          '--target',
          'http://127.0.0.1:9100',
          '--places',
          '127.0.0.1:9300',
          '--token-file',
          file
        ],
        {}
      )
    expect(typeof remux).equals('function')
    expect(typeof setMapProfile).equals('function')
    expect(typeof readLivePlaces).equals('function')
    // The Valkey reader comes from the checkout's serverConfig.json when it
    // names redis.url (valkeyFromConfig's own test); it connects on its first read.
    expect(valkey == null || typeof valkey.read === 'function').equals(true)
    expect(parsed).deep.equals({
      listen: { host: '127.0.0.1', port: 9200 },
      target: 'http://127.0.0.1:9100',
      places: { host: '127.0.0.1', port: 9300 },
      token: TOKEN,
      // A pool stack's API log, beside the checkout it runs from.
      apiLog: join(process.cwd(), '..', 'log', 'api.log'),
      // The log collector's directory, beside it too.
      logs: join(process.cwd(), '..', 'logs')
    })
    expect(
      parseFaultServerArgs(
        [
          ...[
            '--listen',
            '127.0.0.1:9200',
            '--target',
            'http://127.0.0.1:9100'
          ],
          ...['--token-file', file, '--checkout', '/srv/e2e/app'],
          ...['--api-log', '/var/log/api.log']
        ],
        {}
      ).apiLog
    ).equals('/var/log/api.log')
    expect(
      parseFaultServerArgs(
        [
          ...[
            '--listen',
            '127.0.0.1:9200',
            '--target',
            'http://127.0.0.1:9100'
          ],
          ...['--token-file', file, '--checkout', '/srv/e2e/app']
        ],
        {}
      ).apiLog
    ).equals('/srv/e2e/log/api.log')
    expect(() => parseFaultServerArgs(['--listen', '127.0.0.1:9200'])).to.throw(
      '--target is needed'
    )
    expect(() => parseFaultServerArgs(['--bogus', 'x'])).to.throw(
      'unknown or empty option --bogus'
    )
    expect(() => hostPort('9200', '--listen')).to.throw(
      '--listen wants host:port'
    )
    expect(() => hostPort('h:70000', '--listen')).to.throw(
      '--listen wants host:port'
    )
  })

  it('refuses a token too short to guard anything', async function () {
    let failure: unknown
    try {
      await startFaultServer({
        listen: { host: '127.0.0.1', port: 0 },
        target: 'http://127.0.0.1:1',
        token: 'short'
      })
    } catch (error) {
      failure = error
    }
    expect(String(failure)).includes('too short')
  })
})

describe('the fault server’s seed route', function () {
  const seeded: string[] = []
  let started: Awaited<ReturnType<typeof startFaultServer>>
  before(async function () {
    started = await startFaultServer({
      listen: { host: '127.0.0.1', port: 0 },
      target: 'http://127.0.0.1:1',
      token: TOKEN,
      seed: async (world, mailbox) => {
        seeded.push(`${world} ${mailbox}`)
        if (world === 'broken') throw new Error('the world failed')
        return { world, nonce: 'n', accounts: {}, ids: {} }
      }
    })
  })
  after(async function () {
    await started.close()
  })
  const seed = async (
    body: unknown,
    token: string | null = TOKEN
  ): Promise<{ status: number; body: any }> => {
    const reply = await fetch(`${started.proxy.url}/__e2e/seed`, {
      method: 'POST',
      headers: {
        ...(token == null ? {} : { authorization: `Bearer ${token}` }),
        'content-type': 'application/json'
      },
      body: typeof body === 'string' ? body : JSON.stringify(body)
    })
    return { status: reply.status, body: await reply.json() }
  }

  it('seeds the world on the mailbox and answers its manifest', async function () {
    const reply = await seed({
      world: 'coach-game',
      mailbox: 'e2e@example.test'
    })
    expect(reply.status).equals(200)
    expect(reply.body.world).equals('coach-game')
    expect(seeded).deep.equals(['coach-game e2e@example.test'])
  })

  it('refuses a request without the token, and a bad world or mailbox', async function () {
    seeded.length = 0
    expect(
      (await seed({ world: 'coach-game', mailbox: 'e2e@example.test' }, null))
        .status
    ).equals(401)
    expect(
      (await seed({ world: '../x', mailbox: 'e2e@example.test' })).status
    ).equals(400)
    expect(
      (await seed({ world: 'w', mailbox: 'e+x@example.test' })).status
    ).equals(400)
    expect((await seed('not json')).status).equals(400)
    expect(seeded).deep.equals([])
    const failed = await seed({ world: 'broken', mailbox: 'e2e@example.test' })
    expect(failed.status).equals(500)
    expect(failed.body.error).equals('the world failed')
  })

  it('answers 501 on a fault server with no database', async function () {
    const bare = await startFaultServer({
      listen: { host: '127.0.0.1', port: 0 },
      target: 'http://127.0.0.1:1',
      token: TOKEN
    })
    try {
      const reply = await fetch(`${bare.proxy.url}/__e2e/seed`, {
        method: 'POST',
        headers: { authorization: `Bearer ${TOKEN}` },
        body: '{}'
      })
      expect(reply.status).equals(501)
    } finally {
      await bare.close()
    }
  })

  it('runs the fixtures CLI with the world and mailbox against the stack database', async function () {
    const ran: Array<{
      file: string
      args: string[]
      cwd: string
      config: string
    }> = []
    const spawnFn = ((
      file: string,
      args: string[],
      options: { cwd: string }
    ) => {
      ran.push({
        file,
        args,
        cwd: options.cwd,
        config: readFileSync(join(options.cwd, 'serverConfig.json'), 'utf8')
      })
      const child: any = new EventEmitter()
      child.stdout = new PassThrough()
      child.stderr = new PassThrough()
      setImmediate(() => {
        child.stdout.end(args[3] === 'broken' ? '' : '{"world":"coach-game"}')
        child.stderr.end(args[3] === 'broken' ? 'no such world' : '')
        setImmediate(() => child.emit('close', args[3] === 'broken' ? 1 : 0))
      })
      return child
    }) as any
    const seed = fixtureSeeder(
      '/srv/checkout',
      'postgres://127.0.0.1/ts',
      spawnFn
    )
    expect(await seed('coach-game', 'e2e@example.test')).deep.equals({
      world: 'coach-game'
    })
    expect(ran[0].file).equals(process.execPath)
    expect(ran[0].args).deep.equals([
      '-r',
      '/srv/checkout/node_modules/sucrase/register',
      '/srv/checkout/src/server/dev/fixtures/cli.ts',
      'coach-game',
      '--json',
      '--mailbox',
      'e2e@example.test'
    ])
    expect(JSON.parse(ran[0].config)).deep.equals({
      testSettings: true,
      databaseUrl: 'postgres://127.0.0.1/ts'
    })
    // The config names the database's password: gone once the seed is.
    expect(existsSync(ran[0].cwd)).equals(false)
    let message = ''
    try {
      await seed('broken', 'e2e@example.test')
    } catch (error) {
      message = (error as Error).message
    }
    expect(message).contains('no such world')
  })

  it('gives the seed route a seeder only when DATABASE_URL is set', function () {
    const file = join(mkdtempSync(join(tmpdir(), 'e2e-faults-')), 'token')
    writeFileSync(file, TOKEN)
    const args = [
      '--listen',
      '127.0.0.1:1',
      '--target',
      'http://x',
      '--token-file',
      file
    ]
    expect(parseFaultServerArgs(args, {}).seed).equals(undefined)
    expect(parseFaultServerArgs(args, {}).database).equals(undefined)
    const withDb = parseFaultServerArgs([...args, '--checkout', '/srv/c'], {
      DATABASE_URL: 'postgres://x/y'
    })
    expect(typeof withDb.seed).equals('function')
    expect(typeof withDb.database?.query).equals('function')
  })
})

describe('the fault server’s database routes', function () {
  const ran: Array<[string, unknown[]]> = []
  let started: Awaited<ReturnType<typeof startFaultServer>>
  let bare: Awaited<ReturnType<typeof startFaultServer>>
  let closed = 0
  const database = stackDatabase('postgres://stack/db', url => {
    expect(url).equals('postgres://stack/db')
    return {
      query: (async (text: string, values: unknown[]) => {
        ran.push([text, values])
        if (text === 'broken') throw new Error('syntax error')
        return {
          rows: text.startsWith('SELECT') ? [{ n: 1 }] : [],
          rowCount: text.startsWith('DELETE') ? 2 : 1
        }
      }) as never,
      end: async () => {
        closed += 1
      }
    }
  })

  before(async function () {
    started = await startFaultServer({
      listen: { host: '127.0.0.1', port: 0 },
      target: 'http://127.0.0.1:1',
      token: TOKEN,
      database
    })
    bare = await startFaultServer({
      listen: { host: '127.0.0.1', port: 0 },
      target: 'http://127.0.0.1:1',
      token: TOKEN
    })
  })

  after(async function () {
    await started.close()
    await bare.close()
  })

  const post = async (
    base: string,
    route: string,
    body: unknown
  ): Promise<{ status: number; body: any }> => {
    const reply = await fetch(`${base}/__e2e/${route}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${TOKEN}`,
        'content-type': 'application/json'
      },
      body: typeof body === 'string' ? body : JSON.stringify(body)
    })
    return { status: reply.status, body: await reply.json() }
  }

  it('runs a statement on the stack’s database and answers its rows', async function () {
    expect(
      await post(started.proxy.url, 'sql', {
        text: 'SELECT 1 AS n WHERE $1 = $1',
        values: ['x']
      })
    ).deep.equals({ status: 200, body: { rows: [{ n: 1 }], rowCount: 1 } })
    expect(ran.at(-1)).deep.equals(['SELECT 1 AS n WHERE $1 = $1', ['x']])
    expect(
      (await post(started.proxy.url, 'sql', { text: 'UPDATE t' })).body
    ).deep.equals({ rows: [], rowCount: 1 })
    expect(ran.at(-1)).deep.equals(['UPDATE t', []])
  })

  it('clears the sign-in limits of a scope and its family', async function () {
    ran.length = 0
    expect(
      await post(started.proxy.url, 'rate-limits', {
        clear: ['password', 'passwordParameters.address']
      })
    ).deep.equals({ status: 200, body: { cleared: 4 } })
    expect(ran).deep.equals([
      [
        'DELETE FROM rate_events WHERE scope = $1 OR left(scope, $2) = $3',
        ['password', 9, 'password.']
      ],
      [
        'DELETE FROM rate_events WHERE scope = $1 OR left(scope, $2) = $3',
        ['passwordParameters.address', 27, 'passwordParameters.address.']
      ]
    ])
    expect(await post(started.proxy.url, 'rate-limits', {})).deep.equals({
      status: 200,
      body: { cleared: 0 }
    })
    ran.length = 0
    expect(
      await post(started.proxy.url, 'rate-limits', { scale: 0.2 })
    ).deep.equals({ status: 200, body: { cleared: 0, scale: 0.2 } })
    expect(ran).has.length(1)
    expect(ran[0][0]).contains('test.rateLimitScale')
    expect(ran[0][1]).deep.equals(['0.2'])
  })

  it('refuses a body it cannot run, and reports a failed statement', async function () {
    for (const body of [{}, { text: ' ' }, { text: 'x', values: 'y' }]) {
      expect((await post(started.proxy.url, 'sql', body)).status).equals(400)
    }
    for (const body of [
      { clear: 'password' },
      { clear: ['bad scope'] },
      { scale: 0 },
      { scale: 'x' }
    ]) {
      expect(
        (await post(started.proxy.url, 'rate-limits', body)).status
      ).equals(400)
    }
    expect(
      await post(started.proxy.url, 'sql', { text: 'broken' })
    ).deep.equals({ status: 500, body: { error: 'syntax error' } })
  })

  it('answers 501 without a database, and closes its pool with the server', async function () {
    expect(
      (await post(bare.proxy.url, 'sql', { text: 'SELECT 1' })).status
    ).equals(501)
    expect(
      (await post(bare.proxy.url, 'rate-limits', { clear: [] })).status
    ).equals(501)
    await database.close()
    expect(closed).equals(1)
    // A query after closing opens a pool again.
    await database.query('SELECT 2', [])
  })
})

describe('the fault server’s Valkey route', function () {
  const ask = async (
    url: string,
    valkey?: ValkeyReader
  ): Promise<{ status: number; body: any }> => {
    const { controlRoutes } = await import('./server')
    const route = controlRoutes(
      () => {
        throw new Error('unused')
      },
      TOKEN,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      valkey
    )
    const req = Object.assign(new PassThrough(), {
      url,
      method: 'GET',
      headers: { authorization: `Bearer ${TOKEN}` }
    })
    return await new Promise(resolve => {
      let status = 0
      const res = {
        writeHead: (code: number) => {
          status = code
        },
        end: (text: string) => {
          resolve({ status, body: JSON.parse(text) })
        }
      }
      route(req as never, res as never)
    })
  }
  const reader = (read: ValkeyReader['read']): ValkeyReader => ({
    read,
    close: async () => undefined
  })

  it('reads one key: its type, value and PTTL', async function () {
    const keys: string[] = []
    const answer = await ask(
      '/__e2e/valkey?key=scoreboard%3Ag1',
      reader(async key => {
        keys.push(key)
        return { key, type: 'hash', value: { homeScore: '8' }, pttl: 7199000 }
      })
    )
    expect(keys).deep.equals(['scoreboard:g1'])
    expect(answer).deep.equals({
      status: 200,
      body: {
        key: 'scoreboard:g1',
        type: 'hash',
        value: { homeScore: '8' },
        pttl: 7199000
      }
    })
  })

  it('asks for a key, says when it has no Valkey, and 503s a Valkey that is down', async function () {
    expect(
      (
        await ask(
          '/__e2e/valkey',
          reader(async () => await Promise.reject(new Error('x')))
        )
      ).status
    ).equals(400)
    const none = await ask('/__e2e/valkey?key=k')
    expect(none.status).equals(501)
    expect(none.body.error).includes('no Valkey')
    const down = await ask(
      '/__e2e/valkey?key=k',
      reader(
        async () => await Promise.reject(new Error('connect ECONNREFUSED'))
      )
    )
    expect(down.status).equals(503)
    expect(down.body.error).includes('ECONNREFUSED')
  })

  it('takes the stack’s Valkey from its checkout’s server config, or none', async function () {
    const { valkeyFromConfig } = await import('./server')
    const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const path = await import('node:path')
    const join = path.join.bind(path)
    const dir = mkdtempSync(join(tmpdir(), 'valkey-config-'))
    try {
      expect(valkeyFromConfig(dir)).deep.equals({})
      writeFileSync(join(dir, 'serverConfig.json'), JSON.stringify({}))
      expect(valkeyFromConfig(dir)).deep.equals({})
      writeFileSync(
        join(dir, 'serverConfig.json'),
        JSON.stringify({ redis: { url: 'redis://127.0.0.1:6379' } })
      )
      const found = valkeyFromConfig(dir)
      expect(found.valkey).not.equals(undefined)
      await found.valkey?.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('the fault server’s log collector routes', function () {
  const READ_TOKEN = 'r'.repeat(48)
  const collectorConfig = {
    host: '127.0.0.1',
    port: 9700,
    spool: '/srv/e2e/logs/spool/rows.jsonl',
    origins: ['https://stack-03.example.test'],
    projects: {
      '101': { app: 'TS', environment: 'development' },
      '102': { app: 'TS web', environment: 'development' }
    },
    readToken: READ_TOKEN,
    search: { url: 'https://127.0.0.1:9701/', username: 'e2e', password: 'p' }
  }
  let dir: string
  before(function () {
    dir = mkdtempSync(join(tmpdir(), 'e2e-logs-'))
  })
  after(function () {
    rmSync(dir, { recursive: true, force: true })
  })

  const ask = async (
    method: string,
    route: string,
    logs?: CollectorLink,
    body = ''
  ): Promise<{ status: number; body: any }> => {
    const { controlRoutes } = await import('./server')
    const route_ = controlRoutes(
      () => {
        throw new Error('unused')
      },
      TOKEN,
      ...[undefined, undefined, undefined, undefined, undefined],
      ...[undefined, undefined, undefined, undefined],
      // The request rules and the chat recording.
      ...[undefined, undefined],
      logs
    )
    const req = Object.assign(new PassThrough(), {
      url: `/__e2e/${route}`,
      method,
      headers: { authorization: `Bearer ${TOKEN}` }
    })
    return await new Promise(resolve => {
      let status = 0
      const res = {
        writeHead: (code: number) => {
          status = code
        },
        end: (text: string) => {
          resolve({ status, body: JSON.parse(text) })
        }
      }
      route_(req as never, res as never)
      req.end(body)
    })
  }

  it('answers both 404 on a stack with no collector, which the rig reads as Blocked', async function () {
    const { collectorLink } = await import('./server')
    for (const logs of [undefined, collectorLink(join(dir, 'none'))]) {
      expect((await ask('GET', 'logs/collector', logs)).status).equals(404)
      const search = await ask('POST', 'logs/search', logs, '{}')
      expect(search.status).equals(404)
      expect(search.body.error).equals('this stack has no log collector')
    }
  })

  it('answers where the builds send, and the stored rows of a search, with the read token', async function () {
    const { collectorLink } = await import('./server')
    writeFileSync(join(dir, 'config.json'), JSON.stringify(collectorConfig))
    const sent: Array<[string, RequestInit | undefined]> = []
    const row = { D: '2026-12-08T00:00:00.000Z', A: 'TS', I: 'i' }
    const logs = collectorLink(dir, async (input, init) => {
      sent.push([input as string, init])
      return new Response(
        JSON.stringify({ hits: { hits: [{ _source: row }] } })
      )
    })
    expect(await ask('GET', 'logs/collector', logs)).deep.equals({
      status: 200,
      body: { origin: 'https://stack-03.example.test', project: '102' }
    })
    const query = { environment: 'development', app: 'TS' }
    expect(
      await ask('POST', 'logs/search', logs, JSON.stringify(query))
    ).deep.equals({ status: 200, body: { rows: [row] } })
    expect(sent).length(1)
    expect(sent[0][0]).equals('http://127.0.0.1:9700/search')
    expect(sent[0][1]?.method).equals('POST')
    expect(
      (sent[0][1]?.headers as Record<string, string>).authorization
    ).equals(`Bearer ${READ_TOKEN}`)
    expect(JSON.parse(sent[0][1]?.body as string)).deep.equals(query)
    expect((await ask('POST', 'logs/search', logs, 'not json')).status).equals(
      400
    )
  })

  it('answers the first project when none is the web builds’ (app TS web)', async function () {
    const { collectorLink } = await import('./server')
    const only = join(dir, 'only-apps')
    mkdirSync(only)
    writeFileSync(
      join(only, 'config.json'),
      JSON.stringify({
        ...collectorConfig,
        projects: { '101': { app: 'TS', environment: 'development' } }
      })
    )
    const logs = collectorLink(only, async () => new Response('{}'))
    expect(await ask('GET', 'logs/collector', logs)).deep.equals({
      status: 200,
      body: { origin: 'https://stack-03.example.test', project: '101' }
    })
  })

  it('answers 502 when the collector refuses or answers no hits, never rows', async function () {
    const { collectorLink } = await import('./server')
    writeFileSync(join(dir, 'config.json'), JSON.stringify(collectorConfig))
    const refusing = collectorLink(
      dir,
      async () =>
        new Response('{"error":"search_unavailable_or_invalid"}', {
          status: 400
        })
    )
    const refused = await ask('POST', 'logs/search', refusing, '{}')
    expect(refused.status).equals(502)
    expect(refused.body.error).includes('answered its search with 400')
    const empty = collectorLink(dir, async () => new Response('{}'))
    const none = await ask('POST', 'logs/search', empty, '{}')
    expect(none.status).equals(502)
    expect(none.body.error).includes('answered no hits')
    const down = collectorLink(
      dir,
      async () => await Promise.reject(new Error('fetch failed'))
    )
    expect((await ask('POST', 'logs/search', down, '{}')).body.error).equals(
      'fetch failed'
    )
  })

  it('answers 503, without its secrets, for a config it cannot read', async function () {
    const { collectorLink } = await import('./server')
    writeFileSync(join(dir, 'config.json'), `{"readToken":"${READ_TOKEN}"`)
    const broken = await ask('GET', 'logs/collector', collectorLink(dir))
    expect(broken.status).equals(503)
    expect(broken.body.error).includes('is not readable JSON')
    expect(broken.body.error).not.includes(READ_TOKEN)
    writeFileSync(
      join(dir, 'config.json'),
      JSON.stringify({ ...collectorConfig, origins: [] })
    )
    const partial = await ask('POST', 'logs/search', collectorLink(dir), '{}')
    expect(partial.status).equals(503)
    expect(partial.body.error).includes('names no host, port, origin')
    expect(partial.body.error).not.includes(READ_TOKEN)
  })

  it('runs the collector’s OpenSearch stand-in when its search.json is there', async function () {
    const { selfSignedCert } = await import('./selfSignedCert')
    const logs = mkdtempSync(join(tmpdir(), 'e2e-logs-standin-'))
    const { cert, key } = selfSignedCert()
    writeFileSync(join(logs, 'search.crt'), cert)
    writeFileSync(join(logs, 'search.key'), key)
    writeFileSync(
      join(logs, 'search.json'),
      JSON.stringify({
        listen: '127.0.0.1:0',
        cert: join(logs, 'search.crt'),
        key: join(logs, 'search.key'),
        username: 'e2e',
        password: 'p'.repeat(32),
        dir: join(logs, 'search')
      })
    )
    const options = {
      listen: { host: '127.0.0.1', port: 0 },
      target: 'http://127.0.0.1:9',
      token: TOKEN,
      logs
    }
    try {
      const started = await startFaultServer(options)
      expect(started.search?.url).matches(/^https:\/\/127\.0\.0\.1:\d+\/$/)
      await started.close()
      // A search.json it cannot use: the rest of the server still serves.
      writeFileSync(join(logs, 'search.json'), '{}')
      const errors: unknown[] = []
      const original = console.error
      console.error = (...args: unknown[]) => errors.push(args.join(' '))
      try {
        const without = await startFaultServer(options)
        expect(without.search).equals(undefined)
        await without.close()
      } finally {
        console.error = original
      }
      expect(String(errors[0])).includes('OpenSearch stand-in: not listening')
      // No logs directory at all: no stand-in, and the routes answer 404.
      const plain = await startFaultServer({ ...options, logs: undefined })
      expect(plain.search).equals(undefined)
      await plain.close()
    } finally {
      rmSync(logs, { recursive: true, force: true })
    }
  })
})
