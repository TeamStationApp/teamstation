import { EventEmitter } from 'node:events'
import {
  createServer,
  get as httpGet,
  type IncomingMessage,
  type ServerResponse
} from 'node:http'
import { type AddressInfo, connect, type Socket } from 'node:net'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import { ChatRecording } from './chatRecording'
import {
  type LoggedRequest,
  loggedRoute,
  MAX_RECORDED_REPLY_BYTES,
  requestLogLine,
  startFaultProxy,
  watchLoggedRequest
} from './proxy'
import { FAIL_MESSAGE, RequestRules } from './requestRules'
import { encodeFrame } from './socketFrames'

describe('the fault proxy', function () {
  it('closes both sides of an upgraded connection when it closes', async function () {
    let upstreamClosed!: () => void
    const closed = new Promise<void>(resolve => {
      upstreamClosed = resolve
    })
    const api = createServer()
    api.on('upgrade', (_req, socket: Socket) => {
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\nUpgrade: test\r\nConnection: Upgrade\r\n\r\n'
      )
      socket.on('end', upstreamClosed)
      socket.on('close', upstreamClosed)
    })
    await new Promise<void>(resolve => api.listen(0, '127.0.0.1', resolve))
    const { port } = api.address() as AddressInfo
    const proxy = await startFaultProxy({ target: `http://127.0.0.1:${port}` })
    const client = connect(proxy.port, '127.0.0.1')
    try {
      await new Promise<void>(resolve => client.once('connect', resolve))
      client.write(
        'GET /socket HTTP/1.1\r\nHost: x\r\nUpgrade: test\r\nConnection: Upgrade\r\n\r\n'
      )
      const reply = await new Promise<string>(resolve =>
        client.once('data', data => {
          resolve(String(data))
        })
      )
      expect(reply).includes('101')
      await proxy.close()
      const ended = await Promise.race([
        closed.then(() => true),
        new Promise<boolean>(resolve => {
          setTimeout(() => {
            resolve(false)
          }, 2000)
        })
      ])
      expect(ended).equals(true)
    } finally {
      client.destroy()
      api.closeAllConnections()
      api.close()
    }
  }).timeout(10000)

  it("forwards the request's own Host, which the server's app links answer by", async function () {
    const seen: Array<string | undefined> = []
    const api = createServer((req, res) => {
      seen.push(req.headers.host)
      res.end('ok')
    })
    await new Promise<void>(resolve => api.listen(0, '127.0.0.1', resolve))
    const { port } = api.address() as AddressInfo
    const proxy = await startFaultProxy({ target: `http://127.0.0.1:${port}` })
    try {
      await new Promise<void>((resolve, reject) => {
        const asked = httpGet(
          {
            host: '127.0.0.1',
            port: proxy.port,
            path: '/tv-login?code=x',
            headers: { host: 'e2e-17.teamstation.app' },
            agent: false
          },
          reply => {
            reply.resume()
            reply.on('end', resolve)
          }
        )
        asked.on('error', reject)
      })
      expect(seen).deep.equals(['e2e-17.teamstation.app'])
    } finally {
      await proxy.close()
      api.closeAllConnections()
      api.close()
    }
  }).timeout(10000)

  it('drops the sockets open when socket-drop is set, and refuses new ones until it is cleared', async function () {
    const api = createServer()
    api.on('upgrade', (_req, socket: Socket) => {
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\nUpgrade: test\r\nConnection: Upgrade\r\n\r\n'
      )
    })
    await new Promise<void>(resolve => api.listen(0, '127.0.0.1', resolve))
    const { port } = api.address() as AddressInfo
    const proxy = await startFaultProxy({ target: `http://127.0.0.1:${port}` })
    /** Opens a socket on `path`: whether it was upgraded, and the socket. */
    const open = async (
      path: string
    ): Promise<{ upgraded: boolean; client: Socket }> => {
      const client = connect(proxy.port, '127.0.0.1')
      await new Promise<void>(resolve => client.once('connect', resolve))
      client.write(
        `GET ${path} HTTP/1.1\r\nHost: x\r\nUpgrade: test\r\nConnection: Upgrade\r\n\r\n`
      )
      const upgraded = await new Promise<boolean>(resolve => {
        client.once('data', data => {
          resolve(String(data).includes('101'))
        })
        client.once('close', () => {
          resolve(false)
        })
      })
      return { upgraded, client }
    }
    const closed = async (client: Socket): Promise<boolean> =>
      await Promise.race([
        new Promise<boolean>(resolve => {
          if (client.destroyed) resolve(true)
          client.once('close', () => {
            resolve(true)
          })
        }),
        new Promise<boolean>(resolve => {
          setTimeout(() => {
            resolve(false)
          }, 2000)
        })
      ])
    const sockets: Socket[] = []
    try {
      const search = await open('/api/v1/search')
      const spared = await open('/api/v1/none/socket')
      sockets.push(search.client, spared.client)
      expect([search.upgraded, spared.upgraded]).deep.equals([true, true])

      proxy.setFault('socket-drop')
      expect(await closed(search.client)).equals(true)
      expect(spared.client.destroyed).equals(false)
      expect(proxy.injections.map(row => row.path)).deep.equals([
        '/api/v1/search'
      ])
      const refused = await open('/api/v1/search')
      sockets.push(refused.client)
      expect(refused.upgraded).equals(false)

      proxy.setFault(null)
      const again = await open('/api/v1/search')
      sockets.push(again.client)
      expect(again.upgraded).equals(true)
    } finally {
      for (const socket of sockets) socket.destroy()
      await proxy.close()
      api.closeAllConnections()
      api.close()
    }
  }).timeout(10000)

  it('reaches the server on a fresh connection for each request', async function () {
    let connections = 0
    const api = createServer((_req, res) => {
      res.end('ok')
    })
    api.on('connection', () => {
      connections += 1
    })
    await new Promise<void>(resolve => api.listen(0, '127.0.0.1', resolve))
    const { port } = api.address() as AddressInfo
    const proxy = await startFaultProxy({ target: `http://127.0.0.1:${port}` })
    try {
      for (const path of ['/api/v1/analytics/events', '/api/v1/teams']) {
        const reply = await fetch(`${proxy.url}${path}`, { method: 'POST' })
        expect(await reply.text()).equals('ok')
      }
      expect(connections).equals(2)
      expect(proxy.errors).deep.equals([])
    } finally {
      await proxy.close()
      api.closeAllConnections()
      api.close()
    }
  }).timeout(10000)

  it('records a 502 with the connection error when the server never answers', async function () {
    const api = createServer()
    await new Promise<void>(resolve => api.listen(0, '127.0.0.1', resolve))
    const { port } = api.address() as AddressInfo
    await new Promise<void>(resolve =>
      api.close(() => {
        resolve()
      })
    )
    const proxy = await startFaultProxy({ target: `http://127.0.0.1:${port}` })
    try {
      const reply = await fetch(`${proxy.url}/api/v1/analytics/events`, {
        method: 'POST'
      })
      expect(reply.status).equals(502)
      expect(proxy.errors.map(e => [e.status, e.method, e.cause])).deep.equals([
        [502, 'POST', 'ECONNREFUSED']
      ])
    } finally {
      await proxy.close()
    }
  }).timeout(10000)
})

describe("the fault proxy's request log", function () {
  /** A request and its answer, as far as the log reads them. */
  function exchange(
    method: string,
    url: string
  ): { req: IncomingMessage; res: ServerResponse & EventEmitter } {
    const res = Object.assign(new EventEmitter(), {
      statusCode: 200,
      writableFinished: false
    })
    const req: Partial<IncomingMessage> = { method, url }
    return {
      req: req as IncomingMessage,
      res: res as unknown as ServerResponse & EventEmitter
    }
  }

  it("names a game's events and tags and the analytics POST, and nothing else", function () {
    const name = (method: string, path: string): string | undefined =>
      loggedRoute(method, path)?.name
    expect(name('POST', '/api/v1/games/gam_1/events')).equals('events')
    expect(name('GET', '/api/v1/games/gam_1/events')).equals('events')
    expect(name('POST', '/api/v1/games/gam_1/events/x')).equals(undefined)
    expect(name('GET', '/api/v1/games/gam_1/halves')).equals(undefined)
    expect(name('PUT', '/api/v1/games/gam_1/tags/evt_1')).equals('tags')
    expect(name('DELETE', '/api/v1/games/gam_1/tags/evt_1')).equals('tags')
    expect(name('GET', '/api/v1/games/gam_1/tags')).equals('tags')
    expect(name('PUT', '/api/v1/games/gam_1/tags/evt_1/x')).equals(undefined)
    expect(name('POST', '/api/v1/analytics/events')).equals('analytics')
    expect(name('GET', '/api/v1/analytics/events')).equals(undefined)
    expect(name('GET', '/api/v1/tags')).equals(undefined)
  })

  it('logs each logged request once it is answered or closes unanswered, with its status and time', function () {
    const rows: LoggedRequest[] = []
    let clock = 1_000
    const now = (): number => clock
    const sent = exchange('POST', '/api/v1/games/gam_1/events?retry=1')
    watchLoggedRequest(sent.req, sent.res, row => rows.push(row), now)
    clock += 42
    Object.assign(sent.res, { statusCode: 409, writableFinished: true })
    sent.res.emit('close')
    // Held, then dropped: unanswered.
    const held = exchange('DELETE', '/api/v1/games/gam_1/tags/evt_1')
    watchLoggedRequest(held.req, held.res, row => rows.push(row), now)
    clock += 8
    held.res.emit('close')
    const analytics = exchange('POST', '/api/v1/analytics/events?b=1')
    watchLoggedRequest(analytics.req, analytics.res, row => rows.push(row), now)
    clock += 3
    Object.assign(analytics.res, { statusCode: 204, writableFinished: true })
    analytics.res.emit('close')
    // Any other route is not logged.
    const other = exchange('GET', '/api/v1/teams')
    watchLoggedRequest(other.req, other.res, row => rows.push(row), now)
    other.res.emit('close')
    expect(rows).deep.equals([
      {
        route: 'events',
        at: 1_000,
        method: 'POST',
        path: '/api/v1/games/gam_1/events',
        status: 409,
        ms: 42
      },
      {
        route: 'tags',
        at: 1_042,
        method: 'DELETE',
        path: '/api/v1/games/gam_1/tags/evt_1',
        status: 0,
        ms: 8
      },
      {
        route: 'analytics',
        at: 1_050,
        method: 'POST',
        path: '/api/v1/analytics/events',
        status: 204,
        ms: 3
      }
    ])
    expect(rows.map(requestLogLine)).deep.equals([
      'events POST /api/v1/games/gam_1/events 409 42ms at 1970-01-01T00:00:01.000Z',
      'tags DELETE /api/v1/games/gam_1/tags/evt_1 0 8ms at 1970-01-01T00:00:01.042Z',
      'analytics POST /api/v1/analytics/events 204 3ms at 1970-01-01T00:00:01.050Z'
    ])
  })
})

describe("the fault proxy's request rules", function () {
  const SEND = '/api/v1/chat/conversations/cnv_1/messages'

  /**
   * An upstream that answers `/api/v1/auth/me` per bearer token after 50 ms,
   * echoes every other request's method, path and body, and takes socket
   * upgrades, keeping what each sent.
   */
  async function upstream(): Promise<{
    port: number
    requests: Array<{ method: string; url: string; body: string }>
    upgrades: Array<{ url: string; auth?: string; data: string }>
    close: () => void
  }> {
    const requests: Array<{ method: string; url: string; body: string }> = []
    const upgrades: Array<{ url: string; auth?: string; data: string }> = []
    const api = createServer((req, res) => {
      if (req.url === '/api/v1/auth/me') {
        const token = /^Bearer (\w+)$/.exec(
          req.headers.authorization ?? ''
        )?.[1]
        setTimeout(() => {
          if (token == null) {
            res.writeHead(401)
            res.end()
            return
          }
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ id: `usr_${token}` }))
        }, 50)
        return
      }
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer) => chunks.push(chunk))
      req.on('end', () => {
        const body = Buffer.concat(chunks).toString()
        requests.push({ method: req.method ?? '', url: req.url ?? '', body })
        res.writeHead(201, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ echoed: body }))
      })
    })
    api.on('upgrade', (req, socket: Socket, head: Buffer) => {
      const row = {
        url: req.url ?? '',
        ...(req.headers.authorization == null
          ? {}
          : { auth: req.headers.authorization }),
        data: String(head)
      }
      upgrades.push(row)
      socket.on('data', chunk => {
        row.data += String(chunk)
      })
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\nUpgrade: test\r\nConnection: Upgrade\r\n\r\n'
      )
    })
    await new Promise<void>(resolve => api.listen(0, '127.0.0.1', resolve))
    return {
      port: (api.address() as AddressInfo).port,
      requests,
      upgrades,
      close: () => {
        api.closeAllConnections()
        api.close()
      }
    }
  }

  /** Asks for a socket upgrade; what the client read until the proxy closed it or 101 came. */
  async function upgrade(
    port: number,
    token?: string,
    after?: string
  ): Promise<{ text: string; closed: boolean; client: Socket }> {
    const client = connect(port, '127.0.0.1')
    await new Promise<void>(resolve => client.once('connect', resolve))
    const auth = token == null ? '' : `Authorization: Bearer ${token}\r\n`
    client.write(
      `GET /socket HTTP/1.1\r\nHost: x\r\n${auth}Upgrade: test\r\nConnection: Upgrade\r\n\r\n${after ?? ''}`
    )
    let text = ''
    const closed = await new Promise<boolean>(resolve => {
      client.on('data', data => {
        text += String(data)
        if (text.includes('101')) resolve(false)
      })
      client.once('close', () => {
        resolve(true)
      })
    })
    return { text, closed, client }
  }

  const waitFor = async (check: () => boolean): Promise<void> => {
    for (let i = 0; i < 100 && !check(); i++)
      await new Promise(resolve => setTimeout(resolve, 10))
  }

  it('answers a claimed request by its action, and forwards an unclaimed one unchanged', async function () {
    const api = await upstream()
    const rules = new RequestRules()
    const proxy = await startFaultProxy({
      target: `http://127.0.0.1:${api.port}`,
      rules
    })
    try {
      rules.install({ class: 'send', action: 'fail', times: 1 })
      rules.install({
        class: 'send',
        action: 'fail',
        person: 'usr_a',
        code: 'forbidden',
        status: 403
      })
      const failed = await fetch(`${proxy.url}${SEND}`, {
        method: 'POST',
        body: 'one'
      })
      expect([failed.status, await failed.json()]).deep.equals([
        503,
        { code: 'internal', message: FAIL_MESSAGE }
      ])
      const asA = await fetch(`${proxy.url}${SEND}`, {
        method: 'POST',
        body: 'two',
        headers: { authorization: 'Bearer a' }
      })
      expect(asA.status).equals(403)
      const asB = await fetch(`${proxy.url}${SEND}?x=1`, {
        method: 'POST',
        body: 'three',
        headers: { authorization: 'Bearer b' }
      })
      expect([asB.status, await asB.json()]).deep.equals([
        201,
        { echoed: 'three' }
      ])
      const other = await fetch(`${proxy.url}/api/v1/teams`)
      expect(other.status).equals(201)
      expect(api.requests).deep.equals([
        { method: 'POST', url: `${SEND}?x=1`, body: 'three' },
        { method: 'GET', url: '/api/v1/teams', body: '' }
      ])
    } finally {
      await proxy.close()
      api.close()
    }
  }).timeout(10000)

  it('answers a read without the fields a rule leaves out, whole and with no tag to ask by, then as it came', async function () {
    const asked: Array<string | undefined> = []
    const season = { id: 'sea_1', canManage: true, canOpenDrafts: true }
    const api = createServer((req, res) => {
      asked.push(req.headers['if-none-match'])
      res.writeHead(200, { 'content-type': 'application/json', etag: '"v1"' })
      res.end(JSON.stringify(season))
    })
    await new Promise<void>(resolve => api.listen(0, '127.0.0.1', resolve))
    const rules = new RequestRules()
    const proxy = await startFaultProxy({
      target: `http://127.0.0.1:${(api.address() as AddressInfo).port}`,
      rules
    })
    try {
      rules.install({
        class: 'season-read',
        action: 'without',
        fields: ['canOpenDrafts'],
        times: 1
      })
      const read = async (): Promise<Response> =>
        await fetch(`${proxy.url}/api/v1/seasons/sea_1`, {
          headers: { 'if-none-match': '"v1"' }
        })
      const short = await read()
      expect(await short.json()).deep.equals({ id: 'sea_1', canManage: true })
      expect(short.headers.get('etag')).equals(null)
      const whole = await read()
      expect(await whole.json()).deep.equals(season)
      expect(whole.headers.get('etag')).equals('"v1"')
      expect(asked).deep.equals([undefined, '"v1"'])
      expect(proxy.injections, 'no fault was named').deep.equals([])
    } finally {
      await proxy.close()
      api.closeAllConnections()
      api.close()
    }
  }).timeout(10000)

  it('fails a file’s part by its size, and lets a larger one through', async function () {
    const api = await upstream()
    const rules = new RequestRules()
    const proxy = await startFaultProxy({
      target: `http://127.0.0.1:${api.port}`,
      rules
    })
    try {
      rules.install({
        class: 'attachment-part',
        action: 'fail',
        bytesAtMost: 4
      })
      const put = async (body: string): Promise<number> => {
        const answer = await fetch(
          `${proxy.url}/api/v1/chat/attachments/a/parts/0`,
          { method: 'PUT', body }
        )
        await answer.arrayBuffer()
        return answer.status
      }
      expect([await put('four'), await put('fives')]).deep.equals([503, 201])
      expect(api.requests.map(({ body }) => body)).deep.equals(['fives'])
    } finally {
      await proxy.close()
      api.close()
    }
  }).timeout(10000)

  it('leaves a request whose client closes while its person is looked up', async function () {
    const api = await upstream()
    const rules = new RequestRules()
    const proxy = await startFaultProxy({
      target: `http://127.0.0.1:${api.port}`,
      rules
    })
    try {
      rules.install({ class: 'send', action: 'fail', person: 'usr_a' })
      const gone = new AbortController()
      const asked = fetch(`${proxy.url}${SEND}`, {
        method: 'POST',
        body: 'x',
        headers: { authorization: 'Bearer a' },
        signal: gone.signal
      }).catch(() => null)
      await new Promise(resolve => setTimeout(resolve, 15))
      gone.abort()
      await asked
      await new Promise(resolve => setTimeout(resolve, 100))
      expect(rules.list()[0].matched).equals(0)
      expect(api.requests).deep.equals([])
    } finally {
      await proxy.close()
      api.close()
    }
  }).timeout(10000)

  it('runs the rules after a gate and before the delay, and on what a gate lets through', async function () {
    const api = await upstream()
    const rules = new RequestRules()
    const order: string[] = []
    let resumeHeld: (() => void) | undefined
    const proxy = await startFaultProxy({
      target: `http://127.0.0.1:${api.port}`,
      rules,
      gate: (req, _res, resume) => {
        order.push(`gate ${req.url}`)
        if (!String(req.url).includes('gated')) return false
        resumeHeld = resume
        return true
      },
      delay: path => {
        order.push(`delay ${path}`)
        return 1
      }
    })
    try {
      rules.install({ class: 'history', action: 'empty' })
      const plain = await fetch(
        `${proxy.url}/api/v1/chat/conversations/cnv_1/messages`
      )
      expect(await plain.json()).deep.equals([])
      const gated = fetch(
        `${proxy.url}/api/v1/chat/conversations/cnv_1/messages?gated=1`
      )
      await waitFor(() => resumeHeld != null)
      resumeHeld!()
      expect(await (await gated).json()).deep.equals([])
      const team = await fetch(`${proxy.url}/api/v1/teams`)
      expect(team.status).equals(201)
      // The empty answers never reached the delay; the forwarded one did.
      expect(order).deep.equals([
        'gate /api/v1/chat/conversations/cnv_1/messages',
        'gate /api/v1/chat/conversations/cnv_1/messages?gated=1',
        'gate /api/v1/teams',
        'delay /api/v1/teams'
      ])
      expect(rules.list()[0].matched).equals(2)
    } finally {
      await proxy.close()
      api.close()
    }
  }).timeout(10000)

  it('refuses a socket upgrade a rule fails, without asking the upstream', async function () {
    const api = await upstream()
    const rules = new RequestRules()
    const proxy = await startFaultProxy({
      target: `http://127.0.0.1:${api.port}`,
      rules
    })
    const clients: Socket[] = []
    try {
      rules.install({ class: 'socket', action: 'fail', status: 503 })
      const refused = await upgrade(proxy.port, 'a')
      clients.push(refused.client)
      expect(refused.closed).equals(true)
      expect(refused.text.split('\r\n')[0]).equals(
        'HTTP/1.1 503 Service Unavailable'
      )
      expect(refused.text).includes('connection: close')
      expect(JSON.parse(refused.text.split('\r\n\r\n')[1])).deep.equals({
        code: 'internal',
        message: FAIL_MESSAGE
      })
      expect(api.upgrades).deep.equals([])
    } finally {
      for (const client of clients) client.destroy()
      await proxy.close()
      api.close()
    }
  }).timeout(10000)

  it("refuses only the named person's upgrade, as often as times says", async function () {
    const api = await upstream()
    const rules = new RequestRules()
    const proxy = await startFaultProxy({
      target: `http://127.0.0.1:${api.port}`,
      rules
    })
    const clients: Socket[] = []
    try {
      rules.install({
        class: 'socket',
        action: 'fail',
        person: 'usr_a',
        status: 503
      })
      const a = await upgrade(proxy.port, 'a')
      const b = await upgrade(proxy.port, 'b')
      const nobody = await upgrade(proxy.port)
      clients.push(a.client, b.client, nobody.client)
      expect([a.closed, a.text.split('\r\n')[0]]).deep.equals([
        true,
        'HTTP/1.1 503 Service Unavailable'
      ])
      expect([b.closed, nobody.closed]).deep.equals([false, false])
      expect(b.text).includes('101')
      expect(nobody.text).includes('101')
      expect(api.upgrades.map(row => row.auth)).deep.equals([
        'Bearer b',
        undefined
      ])
      expect(rules.list()[0].matched).equals(1)

      rules.clear()
      rules.install({
        class: 'socket',
        action: 'fail',
        person: 'usr_a',
        times: 1
      })
      const first = await upgrade(proxy.port, 'a')
      const second = await upgrade(proxy.port, 'a')
      clients.push(first.client, second.client)
      expect([first.closed, second.closed]).deep.equals([true, false])
      expect(second.text).includes('101')
    } finally {
      for (const client of clients) client.destroy()
      await proxy.close()
      api.close()
    }
  }).timeout(10000)

  it('sends the upstream the frames a client sent while it was looked up, unchanged', async function () {
    const api = await upstream()
    const rules = new RequestRules()
    const proxy = await startFaultProxy({
      target: `http://127.0.0.1:${api.port}`,
      rules
    })
    let client: Socket | undefined
    try {
      rules.install({ class: 'socket', action: 'fail', person: 'usr_a' })
      client = connect(proxy.port, '127.0.0.1')
      await new Promise<void>(resolve => client!.once('connect', resolve))
      let text = ''
      client.on('data', data => {
        text += String(data)
      })
      client.write(
        'GET /socket HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer b\r\nUpgrade: test\r\nConnection: Upgrade\r\n\r\nearly'
      )
      // Sent while the 50 ms lookup is pending.
      await new Promise(resolve => setTimeout(resolve, 15))
      expect(api.upgrades).deep.equals([])
      client.write('-mid')
      await waitFor(() => text.includes('101'))
      client.write('-later')
      await waitFor(() => api.upgrades[0]?.data === 'early-mid-later')
      expect(api.upgrades[0].data).equals('early-mid-later')
    } finally {
      client?.destroy()
      await proxy.close()
      api.close()
    }
  }).timeout(10000)

  it('claims nothing and connects nothing for a client that closes while it is looked up', async function () {
    const api = await upstream()
    const rules = new RequestRules()
    const proxy = await startFaultProxy({
      target: `http://127.0.0.1:${api.port}`,
      rules
    })
    try {
      rules.install({ class: 'socket', action: 'fail', person: 'usr_a' })
      const client = connect(proxy.port, '127.0.0.1')
      await new Promise<void>(resolve => client.once('connect', resolve))
      client.write(
        'GET /socket HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer a\r\nUpgrade: test\r\nConnection: Upgrade\r\n\r\n'
      )
      await new Promise(resolve => setTimeout(resolve, 15))
      client.end()
      await new Promise(resolve => setTimeout(resolve, 150))
      client.destroy()
      expect(rules.list()[0].matched).equals(0)
      expect(api.upgrades).deep.equals([])
    } finally {
      await proxy.close()
      api.close()
    }
  }).timeout(10000)

  /** Sends a socket upgrade without waiting for its answer. */
  async function ask(
    port: number,
    token: string,
    after = ''
  ): Promise<{ client: Socket; text: () => string }> {
    const client = connect(port, '127.0.0.1')
    await new Promise<void>(resolve => client.once('connect', resolve))
    let text = ''
    client.on('data', data => {
      text += String(data)
    })
    client.write(
      `GET /socket HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer ${token}\r\nUpgrade: test\r\nConnection: Upgrade\r\n\r\n${after}`
    )
    return { client, text: () => text }
  }

  it('holds an upgrade from the upstream until its rule is released, then sends what the client sent meanwhile in order', async function () {
    const api = await upstream()
    const rules = new RequestRules()
    const proxy = await startFaultProxy({
      target: `http://127.0.0.1:${api.port}`,
      rules
    })
    const clients: Socket[] = []
    try {
      // One rule names nobody, so no lookup comes before its hold; one does.
      for (const person of [undefined, 'usr_a']) {
        api.upgrades.length = 0
        const { id } = rules.install({
          class: 'socket',
          action: 'defer',
          ...(person == null ? {} : { person })
        })
        const held = await ask(proxy.port, 'a', 'early')
        clients.push(held.client)
        const isHeld = (): boolean =>
          rules.list().some(rule => rule.id === id && rule.held === 1)
        await waitFor(isHeld)
        expect(isHeld()).equals(true)
        held.client.write('-mid')
        await new Promise(resolve => setTimeout(resolve, 100))
        expect([api.upgrades, held.text()]).deep.equals([[], ''])
        expect(rules.release(id)).equals(1)
        await waitFor(() => held.text().includes('101'))
        held.client.write('-later')
        await waitFor(() => api.upgrades[0]?.data === 'early-mid-later')
        expect(api.upgrades.map(row => row.data)).deep.equals([
          'early-mid-later'
        ])
        rules.clear(id)
      }
    } finally {
      for (const client of clients) client.destroy()
      await proxy.close()
      api.close()
    }
  }).timeout(10000)

  it("holds only the named person's upgrade, and with times 1 lets their next one straight through", async function () {
    const api = await upstream()
    const rules = new RequestRules()
    const proxy = await startFaultProxy({
      target: `http://127.0.0.1:${api.port}`,
      rules
    })
    const clients: Socket[] = []
    try {
      rules.install({
        class: 'socket',
        action: 'defer',
        person: 'usr_a',
        times: 1
      })
      const held = await ask(proxy.port, 'a')
      clients.push(held.client)
      await waitFor(() => rules.list()[0].held === 1)
      const other = await upgrade(proxy.port, 'b')
      const next = await upgrade(proxy.port, 'a')
      clients.push(other.client, next.client)
      expect(other.text).includes('101')
      expect(next.text).includes('101')
      expect(held.text()).equals('')
      expect(rules.list()[0]).includes({ matched: 1, held: 1 })
      expect(api.upgrades.map(row => row.auth)).deep.equals([
        'Bearer b',
        'Bearer a'
      ])
    } finally {
      for (const client of clients) client.destroy()
      await proxy.close()
      api.close()
    }
  }).timeout(10000)

  for (const leaving of ['end', 'destroy'] as const)
    it(`never connects a held upgrade whose client leaves by ${leaving}, and records it closed`, async function () {
      const api = await upstream()
      const recording = new ChatRecording()
      const rules = new RequestRules({
        onEvent: event => {
          recording.rule(event)
        }
      })
      const proxy = await startFaultProxy({
        target: `http://127.0.0.1:${api.port}`,
        rules,
        recording
      })
      let client: Socket | undefined
      try {
        rules.install({ class: 'socket', action: 'defer', person: 'usr_a' })
        const held = await ask(proxy.port, 'a')
        client = held.client
        await waitFor(() => rules.list()[0].held === 1)
        expect(rules.list()[0].held).equals(1)
        const closed = new Promise(resolve => client!.once('close', resolve))
        client[leaving]()
        // The proxy closes its side too, or an ended client would stay open.
        await closed
        await waitFor(() => rules.list()[0].held === 0)
        expect(rules.release('r1')).equals(0)
        await new Promise(resolve => setTimeout(resolve, 50))
        expect(api.upgrades).deep.equals([])
        expect(recording.sockets()).deep.equals([])
        const events = recording.events().events
        expect(events.map(event => [event.type, event.actorId])).deep.equals([
          ['rule-matched', 'usr_a'],
          ['rule-settled', 'usr_a']
        ])
        expect(events[1]).includes({ by: 'closed', outcome: 'closed' })
      } finally {
        client?.destroy()
        await proxy.close()
        api.close()
      }
    }).timeout(10000)
})

describe("the fault proxy's recording", function () {
  const HISTORY = '/api/v1/chat/conversations/cnv_1/messages'
  /** A history page with its own spacing, so a re-serialised copy would differ. */
  const PAGE =
    '[ {"id":"msg_1", "seq":3,"kind":"post"},\n{"id":"msg_2","seq":4,"kind":"reaction"} ]'
  const CHAT = JSON.stringify({
    type: 'chat',
    conversationId: 'cnv_1',
    seq: 9,
    kind: 'post'
  })
  const FROM_SERVER = Buffer.concat([
    encodeFrame(1, CHAT),
    encodeFrame(9, 'ping'),
    encodeFrame(2, Buffer.alloc(30, 7))
  ])
  const FROM_CLIENT = Buffer.concat([
    encodeFrame(1, 'hello', { mask: Buffer.from([4, 3, 2, 1]) }),
    encodeFrame(10, '', { mask: Buffer.from([4, 3, 2, 1]) })
  ])

  /**
   * An upstream that answers `/api/v1/auth/me` per bearer token after 50 ms,
   * a history page (plain JSON, text with `?text`, over 2 MiB with `?big`,
   * 304 with no body to a conditional request),
   * and socket upgrades: 101 then `FROM_SERVER`, or 400 with `x-refuse`.
   */
  async function upstream(): Promise<{
    port: number
    received: Buffer[]
    close: () => void
  }> {
    const received: Buffer[] = []
    const api = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://x')
      if (url.pathname === '/api/v1/auth/me') {
        const token = /^Bearer (\w+)$/.exec(
          req.headers.authorization ?? ''
        )?.[1]
        setTimeout(() => {
          res.writeHead(token == null ? 401 : 200, {
            'content-type': 'application/json'
          })
          res.end(token == null ? '{}' : JSON.stringify({ id: `usr_${token}` }))
        }, 50)
        return
      }
      if (url.searchParams.has('text')) {
        res.writeHead(200, { 'content-type': 'text/plain' })
        res.end(PAGE)
        return
      }
      if (url.searchParams.has('big')) {
        res.writeHead(200, { 'content-type': 'application/json' })
        // Chunked, so only its length read so far says it is too long.
        res.write('[')
        res.write(`"${'b'.repeat(MAX_RECORDED_REPLY_BYTES)}"`)
        res.end(']')
        return
      }
      if (
        req.headers['if-none-match'] != null ||
        req.headers['if-modified-since'] != null
      ) {
        // As Express answers an unchanged page: no type, no body.
        res.writeHead(304, { etag: 'W/"page"' })
        res.end()
        return
      }
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      res.end(PAGE)
    })
    api.on('upgrade', (req, socket: Socket, head: Buffer) => {
      received.push(head)
      socket.on('data', (chunk: Buffer) => received.push(chunk))
      if (req.headers['x-refuse'] != null) {
        socket.end(
          'HTTP/1.1 400 Bad Request\r\ncontent-length: 7\r\nconnection: close\r\n\r\nrefused'
        )
        return
      }
      socket.write(
        Buffer.concat([
          Buffer.from(
            'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'
          ),
          FROM_SERVER
        ])
      )
    })
    await new Promise<void>(resolve => api.listen(0, '127.0.0.1', resolve))
    return {
      port: (api.address() as AddressInfo).port,
      received,
      close: () => {
        api.closeAllConnections()
        api.close()
      }
    }
  }

  /** Opens a socket through the proxy, sending `FROM_CLIENT` behind the request; what came back. */
  async function openSocket(
    port: number,
    headers: string
  ): Promise<{ client: Socket; read: () => Buffer }> {
    const client = connect(port, '127.0.0.1')
    await new Promise<void>(resolve => client.once('connect', resolve))
    const chunks: Buffer[] = []
    client.on('data', (chunk: Buffer) => chunks.push(chunk))
    client.write(
      Buffer.concat([
        Buffer.from(
          `GET /socket HTTP/1.1\r\nHost: x\r\n${headers}Upgrade: websocket\r\nConnection: Upgrade\r\n\r\n`
        ),
        FROM_CLIENT
      ])
    )
    return { client, read: () => Buffer.concat(chunks) }
  }

  const waitFor = async (check: () => boolean): Promise<void> => {
    for (let i = 0; i < 200 && !check(); i++)
      await new Promise(resolve => setTimeout(resolve, 10))
  }

  it('sends a history reply on byte for byte and records it as its person asked it', async function () {
    const api = await upstream()
    const recording = new ChatRecording()
    const proxy = await startFaultProxy({
      target: `http://127.0.0.1:${api.port}`,
      recording
    })
    try {
      const reply = await fetch(`${proxy.url}${HISTORY}?before=12&limit=2`, {
        headers: { authorization: 'Bearer a' }
      })
      expect(await reply.text()).equals(PAGE)
      const attachment = await fetch(
        `${proxy.url}/api/v1/chat/attachments/att_1?size=s`
      )
      expect(attachment.status).equals(200)
      const other = await fetch(`${proxy.url}/api/v1/teams`)
      expect(await other.text()).equals(PAGE)
      expect(
        recording.events().events.map(event => {
          const { at: _at, ...rest } = event
          return rest
        })
      ).deep.equals([
        {
          event: 1,
          actorId: 'usr_a',
          conversationId: 'cnv_1',
          type: 'history-page',
          query: { before: 12, limit: 2 },
          status: 200,
          rows: [
            { id: 'msg_1', seq: 3, kind: 'post' },
            { id: 'msg_2', seq: 4, kind: 'reaction' }
          ],
          empty: false,
          operationsOnly: false,
          injected: false
        },
        {
          event: 2,
          actorId: null,
          type: 'media-request',
          method: 'GET',
          path: '/api/v1/chat/attachments/att_1'
        }
      ])
    } finally {
      await proxy.close()
      api.close()
    }
  }).timeout(10000)

  it('records a failed person lookup with the request it was for', async function () {
    const api = await upstream()
    const recording = new ChatRecording()
    const proxy = await startFaultProxy({
      target: `http://127.0.0.1:${api.port}`,
      recording
    })
    try {
      const reply = await fetch(`${proxy.url}${HISTORY}?limit=2`, {
        headers: { authorization: 'Bearer not-a-token' }
      })
      expect(await reply.text()).equals(PAGE)
      expect(
        recording
          .events({ conversation: 'cnv_1', type: 'person-lookup-failed' })
          .events.map(event => {
            const { at: _at, ...rest } = event
            return rest
          })
      ).deep.equals([
        {
          event: 1,
          actorId: null,
          conversationId: 'cnv_1',
          type: 'person-lookup-failed',
          status: 401,
          reason: 'status 401',
          class: 'history',
          method: 'GET',
          path: HISTORY
        }
      ])
    } finally {
      await proxy.close()
      api.close()
    }
  }).timeout(10000)

  it('asks the API for a full history page even when the client asks conditionally', async function () {
    const api = await upstream()
    const recording = new ChatRecording()
    const proxy = await startFaultProxy({
      target: `http://127.0.0.1:${api.port}`,
      recording
    })
    try {
      const conditional = {
        authorization: 'Bearer a',
        'if-none-match': 'W/"page"',
        'if-modified-since': 'Tue, 01 Dec 2026 00:00:00 GMT'
      }
      const reply = await fetch(`${proxy.url}${HISTORY}?before=12`, {
        headers: conditional
      })
      expect([reply.status, await reply.text()]).deep.equals([200, PAGE])
      // A request the recording does not read keeps its conditions.
      const other = await fetch(`${proxy.url}/api/v1/teams`, {
        headers: conditional
      })
      expect(other.status).equals(304)
      expect(
        recording
          .events()
          .events.map(event =>
            event.type === 'history-page'
              ? [event.type, event.status, event.rows?.length]
              : [event.type]
          )
      ).deep.equals([['history-page', 200, 2]])
    } finally {
      await proxy.close()
      api.close()
    }
  }).timeout(10000)

  it('streams a non-JSON reply and one over 2 MiB through unrecorded', async function () {
    const api = await upstream()
    const recording = new ChatRecording()
    const proxy = await startFaultProxy({
      target: `http://127.0.0.1:${api.port}`,
      recording
    })
    try {
      const text = await fetch(`${proxy.url}${HISTORY}?text=1`)
      expect(await text.text()).equals(PAGE)
      const big = await fetch(`${proxy.url}${HISTORY}?big=1`)
      expect((await big.text()).length).equals(MAX_RECORDED_REPLY_BYTES + 4)
      expect(recording.events().events).deep.equals([])
    } finally {
      await proxy.close()
      api.close()
    }
  }).timeout(10000)

  it("records a rule's match and its empty page, with the person who asked", async function () {
    const api = await upstream()
    const recording = new ChatRecording()
    const rules = new RequestRules({
      onEvent: event => {
        recording.rule(event)
      }
    })
    const proxy = await startFaultProxy({
      target: `http://127.0.0.1:${api.port}`,
      rules,
      recording
    })
    try {
      rules.install({ class: 'history-page', action: 'empty', times: 1 })
      rules.install({ class: 'send', action: 'fail', times: 1 })
      const emptied = await fetch(`${proxy.url}${HISTORY}?before=5`, {
        headers: { authorization: 'Bearer a' }
      })
      expect(await emptied.json()).deep.equals([])
      const failed = await fetch(`${proxy.url}${HISTORY}`, {
        method: 'POST',
        headers: { authorization: 'Bearer b' },
        body: '{}'
      })
      expect(failed.status).equals(503)
      expect(
        recording
          .events()
          .events.map(event => [
            event.type,
            event.actorId,
            event.type === 'history-page' ? event.injected : null
          ])
      ).deep.equals([
        ['rule-matched', 'usr_a', null],
        ['history-page', 'usr_a', true],
        ['rule-matched', 'usr_b', null]
      ])
    } finally {
      await proxy.close()
      api.close()
    }
  }).timeout(10000)

  it('records a socket with its person, status, payload bytes both ways and chat hints, and changes no byte', async function () {
    const api = await upstream()
    const recording = new ChatRecording()
    const proxy = await startFaultProxy({
      target: `http://127.0.0.1:${api.port}`,
      recording
    })
    const clients: Socket[] = []
    try {
      const a = await openSocket(proxy.port, 'Authorization: Bearer a\r\n')
      clients.push(a.client)
      await waitFor(() => a.read().includes(FROM_SERVER))
      const nobody = await openSocket(proxy.port, '')
      clients.push(nobody.client)
      await waitFor(() => nobody.read().includes(FROM_SERVER))
      const head = a.read().subarray(0, a.read().indexOf('\r\n\r\n') + 4)
      expect(Buffer.concat([head, FROM_SERVER]).equals(a.read())).equals(true)
      await waitFor(() => Buffer.concat(api.received).indexOf(FROM_CLIENT) >= 0)
      const sockets = recording.sockets()
      expect(
        sockets.map(row => [
          row.connectionId,
          row.actorId,
          row.path,
          row.status,
          row.clientPayloadBytes,
          row.serverPayloadBytes,
          row.chatMessageHints.map(hint => [hint.conversationId, hint.seq])
        ])
      ).deep.equals([
        ['s1', 'usr_a', '/socket', 101, 5, CHAT.length + 30, [['cnv_1', 9]]],
        ['s2', null, '/socket', 101, 5, CHAT.length + 30, [['cnv_1', 9]]]
      ])
      a.client.destroy()
      await waitFor(() => recording.sockets().length === 1)
      expect(recording.sockets('usr_a')).deep.equals([])
    } finally {
      for (const client of clients) client.destroy()
      await proxy.close()
      api.close()
    }
  }).timeout(10000)

  it('records an upgrade the upstream refuses with its status and no bytes, and passes the refusal on unchanged', async function () {
    const api = await upstream()
    const recording = new ChatRecording()
    const proxy = await startFaultProxy({
      target: `http://127.0.0.1:${api.port}`,
      recording
    })
    let client: Socket | undefined
    try {
      const refused = await openSocket(proxy.port, 'x-refuse: 1\r\n')
      client = refused.client
      await new Promise(resolve => refused.client.once('close', resolve))
      expect(String(refused.read())).equals(
        'HTTP/1.1 400 Bad Request\r\ncontent-length: 7\r\nconnection: close\r\n\r\nrefused'
      )
      await waitFor(() => recording.closedSockets().length === 1)
      const [row] = recording.closedSockets()
      expect([
        row.status,
        row.clientPayloadBytes,
        row.serverPayloadBytes,
        row.chatMessageHints
      ]).deep.equals([400, 0, 0, []])
    } finally {
      client?.destroy()
      await proxy.close()
      api.close()
    }
  }).timeout(10000)

  it('opens no socket record for an upgrade a rule refuses, and names the person the delayed lookup answered', async function () {
    const api = await upstream()
    const recording = new ChatRecording()
    const rules = new RequestRules({
      onEvent: event => {
        recording.rule(event)
      }
    })
    const proxy = await startFaultProxy({
      target: `http://127.0.0.1:${api.port}`,
      rules,
      recording
    })
    const clients: Socket[] = []
    try {
      rules.install({ class: 'socket', action: 'fail', person: 'usr_a' })
      const a = await openSocket(proxy.port, 'Authorization: Bearer a\r\n')
      const b = await openSocket(proxy.port, 'Authorization: Bearer b\r\n')
      clients.push(a.client, b.client)
      await new Promise(resolve => a.client.once('close', resolve))
      expect(String(a.read()).split('\r\n')[0]).equals(
        'HTTP/1.1 503 Service Unavailable'
      )
      await waitFor(() => b.read().includes(FROM_SERVER))
      expect(recording.sockets().map(row => row.actorId)).deep.equals(['usr_b'])
      expect(recording.closedSockets()).deep.equals([])
      expect(
        recording.events().events.map(event => [event.type, event.actorId])
      ).deep.equals([['rule-matched', 'usr_a']])
    } finally {
      for (const client of clients) client.destroy()
      await proxy.close()
      api.close()
    }
  }).timeout(10000)
})

describe('the fault proxy’s stream hook', function () {
  const startApi = async (): Promise<{ url: string; close: () => void }> => {
    const api = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{"name":"Hawks"}')
    })
    await new Promise<void>(resolve => api.listen(0, '127.0.0.1', resolve))
    const { port } = api.address() as AddressInfo
    return { url: `http://127.0.0.1:${port}`, close: () => api.close() }
  }
  const body = async (url: string): Promise<[number, string]> => {
    const reply = await fetch(url)
    return [reply.status, await reply.text()]
  }

  it('offers a matched GET under a fault to the hook, which records through recordInjection and keeps the request', async function () {
    const api = await startApi()
    const asked: Array<{ path: string; fault: string }> = []
    const told: Array<string | null> = []
    const proxy = await startFaultProxy({
      target: api.url,
      stream: {
        answer: (_req, res, path, fault, record) => {
          asked.push({ path, fault })
          if (!path.endsWith('.m3u8')) return false
          record(path)
          res.end('#EXTM3U\n')
          return true
        },
        setFault: next => told.push(next)
      }
    })
    try {
      // No fault set: the hook is never asked.
      expect(
        await body(`${proxy.url}/api/v1/videos/v/hls/index.m3u8?t=tok`)
      ).deep.equals([200, '{"name":"Hawks"}'])
      expect(asked).deep.equals([])
      proxy.setFault('frozen-video')
      expect(told).deep.equals(['frozen-video'])
      expect(
        await body(`${proxy.url}/api/v1/videos/v/hls/index.m3u8?t=tok`)
      ).deep.equals([200, '#EXTM3U\n'])
      expect(asked).deep.equals([
        { path: '/api/v1/videos/v/hls/index.m3u8', fault: 'frozen-video' }
      ])
      expect(proxy.injections.map(row => [row.fault, row.path])).deep.equals([
        ['frozen-video', '/api/v1/videos/v/hls/index.m3u8']
      ])
      expect(proxy.errors).deep.equals([])
      // A POST is never offered.
      await fetch(`${proxy.url}/api/v1/videos/v/hls/index.m3u8`, {
        method: 'POST'
      })
      expect(asked.length).equals(1)
      proxy.setFault(null)
      expect(told).deep.equals(['frozen-video', null])
    } finally {
      await proxy.close()
      api.close()
    }
  })

  it('leaves a proxy fault to act as before when the hook declines it', async function () {
    const api = await startApi()
    let asked = 0
    const proxy = await startFaultProxy({
      target: api.url,
      stream: {
        answer: () => {
          asked++
          return false
        },
        setFault: () => undefined
      }
    })
    try {
      proxy.setFault('api-500')
      expect(await body(`${proxy.url}/api/v1/teams`)).deep.equals([
        500,
        '{"error":"injected"}'
      ])
      proxy.setFault('wrong-data')
      expect(await body(`${proxy.url}/api/v1/teams`)).deep.equals([
        200,
        '{"name":"Corrupted"}'
      ])
      expect(asked).equals(2)
      expect(proxy.injections.map(row => row.fault)).deep.equals([
        'api-500',
        'wrong-data'
      ])
      expect(proxy.errors.map(row => row.status)).deep.equals([500])
    } finally {
      await proxy.close()
      api.close()
    }
  })
})
