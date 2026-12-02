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

import {
  type LoggedRequest,
  loggedRoute,
  requestLogLine,
  startFaultProxy,
  watchLoggedRequest
} from './proxy'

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
