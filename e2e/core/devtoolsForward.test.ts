import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import { type WebSocket, WebSocketServer } from 'ws'

import { connectPage } from './devtoolsForward'

interface Call {
  id: number
  method: string
  params: unknown
}

interface Endpoint {
  address: string
  /** The paths the client opened a WebSocket on. */
  opened: string[]
}

/** The run's page, as the browser reports its address. */
const runs = async (): Promise<string> => 'https://stack.example.test/games/g1'

async function failure(work: Promise<unknown>): Promise<string> {
  return await work.then(
    () => 'no failure',
    (error: unknown) => (error as Error).message
  )
}

describe('the DevTools forward client', function () {
  const servers: Server[] = []

  /** A forward's local end: `pages` on `/json/list`, and `onCall` for each command a page gets. */
  async function endpoint(
    pages: () => Array<{ id: string; url: string; type?: string }>,
    onCall: (socket: WebSocket, call: Call) => void = () => {},
    status = 200
  ): Promise<Endpoint> {
    const opened: string[] = []
    const server = createServer((req, res) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify(
          pages().map(({ id, url, type = 'page' }) => ({
            id,
            url,
            type,
            webSocketDebuggerUrl: `ws://${req.headers.host}/devtools/page/${id}`
          }))
        )
      )
    })
    const sockets = new WebSocketServer({ server })
    sockets.on('connection', (socket, req) => {
      opened.push(req.url ?? '')
      socket.on('message', (data: Buffer) => {
        onCall(socket, JSON.parse(data.toString()) as Call)
      })
    })
    servers.push(server)
    await new Promise<void>(resolve => {
      server.listen(0, '127.0.0.1', resolve)
    })
    const { port } = server.address() as AddressInfo
    return { address: `127.0.0.1:${port}`, opened }
  }

  const RUN_PAGE = { id: 'run', url: 'https://stack.example.test/games/g1' }

  afterEach(function () {
    for (const server of servers.splice(0)) {
      server.closeAllConnections()
      server.close()
    }
  })

  it("U13 connects to the run's page among several, and matches answers to calls whatever their order", async function () {
    const calls: Call[] = []
    const { address, opened } = await endpoint(
      () => [
        { id: 'blank', url: 'about:blank' },
        { ...RUN_PAGE, id: 'worker', type: 'service_worker' },
        RUN_PAGE
      ],
      (socket, call) => {
        calls.push(call)
        if (calls.length < 2) return
        for (const { id, method } of [...calls].reverse()) {
          socket.send(JSON.stringify({ id, result: { method } }))
        }
      }
    )
    const page = await connectPage(address, runs)
    expect(
      await Promise.all([page.send('A.one', { x: 1 }), page.send('B.two')])
    ).deep.equals([{ method: 'A.one' }, { method: 'B.two' }])
    expect(opened).deep.equals(['/devtools/page/run'])
    expect(calls.map(call => call.params)).deep.equals([{ x: 1 }, {}])
    page.close()
  })

  it('U13 looks again for a page that is still being redirected', async function () {
    let looks = 0
    const { address, opened } = await endpoint(() => [
      ++looks < 3
        ? { id: 'run', url: 'https://stack.example.test/signin/token' }
        : RUN_PAGE
    ])
    const page = await connectPage(address, runs, { pollMs: 1 })
    expect(looks).equals(3)
    expect(opened).deep.equals(['/devtools/page/run'])
    page.close()
  })

  it("U13 fails without naming an address when no page is the run's, and when the list is refused", async function () {
    const other = await endpoint(() => [
      { id: 'other', url: 'https://stack.example.test/signin/token' }
    ])
    expect(
      await failure(connectPage(other.address, runs, { pollMs: 1 }))
    ).equals("none of the 1 pages the DevTools forward lists is the run's")
    const refused = await endpoint(() => [], undefined, 403)
    expect(await failure(connectPage(refused.address, runs))).equals(
      "the DevTools forward's page list answered 403"
    )
  })

  it('U13 fails a call Chrome refuses, and one it never answers', async function () {
    const { address } = await endpoint(
      () => [RUN_PAGE],
      (socket, { id, method }) => {
        if (method === 'No.such')
          socket.send(
            JSON.stringify({ id, error: { message: "wasn't found" } })
          )
        if (method === 'No.words')
          socket.send(JSON.stringify({ id, error: {} }))
      }
    )
    const page = await connectPage(address, runs, { timeoutMs: 200 })
    expect(await failure(page.send('No.such'))).equals("No.such: wasn't found")
    expect(await failure(page.send('No.words'))).equals(
      'No.words: unknown error'
    )
    expect(await failure(page.send('Never.answered'))).equals(
      'Never.answered: no answer within 200 ms'
    )
    page.close()
  })

  it('U13 rejects the calls still waiting when the socket closes, and any after it', async function () {
    const { address } = await endpoint(
      () => [RUN_PAGE],
      (socket, { method }) => {
        if (method === 'B.two') socket.close()
      }
    )
    const page = await connectPage(address, runs)
    expect(
      await Promise.all([
        failure(page.send('A.one')),
        failure(page.send('B.two'))
      ])
    ).deep.equals([
      'A.one: the DevTools connection closed',
      'B.two: the DevTools connection closed'
    ])
    expect(await failure(page.send('C.three'))).equals(
      'C.three: the DevTools connection closed'
    )
  })

  it('U13 rejects the calls still waiting when the connection breaks', async function () {
    const { address } = await endpoint(
      () => [RUN_PAGE],
      socket => {
        // Not a WebSocket frame: the client's side fails on it.
        ;(
          socket as unknown as { _socket: { write: (data: Buffer) => void } }
        )._socket.write(Buffer.from([0xff, 0xff, 0xff, 0xff]))
      }
    )
    const page = await connectPage(address, runs)
    expect(await failure(page.send('A.one'))).match(
      /^A\.one: the DevTools connection failed: /
    )
  })

  it("tells an event's listeners until each stops", async function () {
    const { address } = await endpoint(
      () => [RUN_PAGE],
      (socket, { id }) => {
        socket.send(JSON.stringify({ method: 'X.event', params: { id } }))
        socket.send(JSON.stringify({ method: 'Y.unheard', params: {} }))
        socket.send(JSON.stringify({ id, result: {} }))
      }
    )
    const page = await connectPage(address, runs)
    const heard: unknown[] = []
    const stop = page.on('X.event', params => heard.push(params))
    await page.send('A.one')
    stop()
    await page.send('A.two')
    expect(heard).deep.equals([{ id: 1 }])
    page.close()
  })
})
