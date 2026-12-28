import { once } from 'node:events'
import { Agent, createServer, get, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import { KEEP_ALIVE_TIMEOUT_MS, setHttpTimeouts } from './httpTimeouts'

/** How long a reverse proxy commonly keeps an idle connection. */
const PROXY_IDLE_MS = 120_000

describe('the HTTP timeouts', function () {
  it('keep an idle connection longer than a reverse proxy does', function () {
    expect(KEEP_ALIVE_TIMEOUT_MS).greaterThan(PROXY_IDLE_MS)
  })

  it('allow headers longer than an idle connection, and leave the limit on a whole request', function () {
    const server = createServer()
    const nodeRequestTimeout = server.requestTimeout
    setHttpTimeouts(server)

    expect(server.keepAliveTimeout).equals(KEEP_ALIVE_TIMEOUT_MS)
    expect(server.headersTimeout).greaterThan(server.keepAliveTimeout)
    expect(server.requestTimeout).greaterThan(server.headersTimeout)
    expect(server.requestTimeout).equals(nodeRequestTimeout)
  })

  it('are what the server tells a client that keeps its connection', async function () {
    const server = createServer((req, res) => {
      res.end('ok')
    })
    setHttpTimeouts(server)
    const agent = new Agent({ keepAlive: true })
    try {
      server.listen(0, '127.0.0.1')
      await once(server, 'listening')
      const { port } = server.address() as AddressInfo
      const [answer] = (await once(
        get({ agent, host: '127.0.0.1', port }),
        'response'
      )) as [IncomingMessage]
      answer.resume()
      await once(answer, 'end')

      expect(answer.headers['keep-alive']).equals('timeout=150')
    } finally {
      agent.destroy()
      server.closeAllConnections()
      server.close()
    }
  })
})
