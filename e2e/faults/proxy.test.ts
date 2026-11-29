import { EventEmitter } from 'node:events'
import {
  createServer,
  type IncomingMessage,
  type ServerResponse
} from 'node:http'
import { type AddressInfo, connect, type Socket } from 'node:net'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  EVENTS_ROUTE,
  eventsLogLine,
  type EventsRequest,
  startFaultProxy,
  watchEventsRequest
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

describe("the fault proxy's events log", function () {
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

  it("names a game's events route, and nothing else", function () {
    expect(EVENTS_ROUTE.test('/api/v1/games/gam_1/events')).equals(true)
    expect(EVENTS_ROUTE.test('/api/v1/games/gam_1/events/x')).equals(false)
    expect(EVENTS_ROUTE.test('/api/v1/games/gam_1/halves')).equals(false)
    expect(EVENTS_ROUTE.test('/api/v1/analytics/events')).equals(false)
  })

  it('logs each events request once it is answered or closes unanswered, with its status and time', function () {
    const rows: EventsRequest[] = []
    let clock = 1_000
    const now = (): number => clock
    const sent = exchange('POST', '/api/v1/games/gam_1/events?retry=1')
    watchEventsRequest(sent.req, sent.res, row => rows.push(row), now)
    clock += 42
    Object.assign(sent.res, { statusCode: 409, writableFinished: true })
    sent.res.emit('close')
    // Held, then dropped: unanswered.
    const held = exchange('POST', '/api/v1/games/gam_1/events')
    watchEventsRequest(held.req, held.res, row => rows.push(row), now)
    clock += 8
    held.res.emit('close')
    // Any other route is not logged.
    const other = exchange('GET', '/api/v1/teams')
    watchEventsRequest(other.req, other.res, row => rows.push(row), now)
    other.res.emit('close')
    expect(rows).deep.equals([
      {
        at: 1_000,
        method: 'POST',
        path: '/api/v1/games/gam_1/events',
        status: 409,
        ms: 42
      },
      {
        at: 1_042,
        method: 'POST',
        path: '/api/v1/games/gam_1/events',
        status: 0,
        ms: 8
      }
    ])
    expect(eventsLogLine(rows[0])).equals(
      'events POST /api/v1/games/gam_1/events 409 42ms at 1970-01-01T00:00:01.000Z'
    )
    expect(eventsLogLine(rows[1])).equals(
      'events POST /api/v1/games/gam_1/events unanswered 8ms at 1970-01-01T00:00:01.042Z'
    )
  })
})
