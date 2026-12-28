import { once } from 'node:events'
import { Agent, createServer, get, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import { setHttpTimeouts } from './httpTimeouts'
import { type StoppableServer, stopWorker } from './stopWorker'

/**
 * Short enough that the suite stays quick, far enough apart that a slow
 * machine cannot mistake one deadline for the other.
 */
const CUT_MS = 20
const DEADLINE_MS = 60

const wait = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

interface Harness {
  server: StoppableServer
  /** Calls `close`'s callback, as a real server does once nothing is open. */
  finishClosing: () => void
  closedIdle: number
  closedAll: number
  exits: number[]
  logs: string[]
}

function makeHarness(): Harness {
  let done: (() => void) | undefined
  const harness: Harness = {
    server: {
      close: callback => {
        done = callback
      },
      closeIdleConnections: () => {
        harness.closedIdle++
      },
      closeAllConnections: () => {
        harness.closedAll++
      }
    },
    finishClosing: () => done?.(),
    closedIdle: 0,
    closedAll: 0,
    exits: [],
    logs: []
  }
  return harness
}

function stop(
  harness: Harness,
  destroyDatabase: () => Promise<unknown> = async () => {}
): void {
  stopWorker({
    server: harness.server,
    destroyDatabase,
    cutConnectionsMs: CUT_MS,
    deadlineMs: DEADLINE_MS,
    exit: code => harness.exits.push(code),
    log: message => harness.logs.push(message)
  })
}

describe('stopWorker', function () {
  it('closes idle connections first, so an idle worker goes at once', function () {
    const harness = makeHarness()
    stop(harness)

    expect(harness.closedIdle).equals(1)
    expect(harness.closedAll).equals(0)
  })

  it('exits zero once the server and the pool are closed', async function () {
    const harness = makeHarness()
    stop(harness)

    harness.finishClosing()
    await wait(1)

    expect(harness.exits).deep.equals([0])
    expect(harness.logs).deep.equals([])
  })

  it('cuts the connections under requests that outstay the budget', async function () {
    const harness = makeHarness()
    stop(harness)

    await wait(CUT_MS + 10)

    expect(harness.closedAll).equals(1)
  })

  /**
   * The production failure. `close` never called back, so the worker sat there
   * until the primary SIGKILLed it and exited 1, and a routine deploy was
   * logged as a failed service.
   */
  it('leaves on its own when the server never finishes closing', async function () {
    const harness = makeHarness()
    stop(harness)

    await wait(DEADLINE_MS + 20)

    expect(harness.exits).deep.equals([0])
    expect(harness.logs).deep.equals([
      'stop deadline passed while waiting for open requests; going anyway'
    ])
  })

  /**
   * The other half of it: a pool with a client still checked out never ends,
   * and `destroy` is the last thing a worker waits on.
   */
  it('leaves on its own when the database pool never closes', async function () {
    const harness = makeHarness()
    stop(harness, async () => await new Promise(() => {}))

    harness.finishClosing()
    await wait(DEADLINE_MS + 20)

    expect(harness.exits).deep.equals([0])
    expect(harness.logs).deep.equals([
      'stop deadline passed while closing the database; going anyway'
    ])
  })

  it('exits zero when the pool closes badly, and says so', async function () {
    const harness = makeHarness()
    stop(harness, async () => {
      throw new Error('pool is wedged')
    })

    harness.finishClosing()
    await wait(1)

    expect(harness.exits).deep.equals([0])
    expect(harness.logs).deep.equals([
      'the database pool did not close: Error: pool is wedged'
    ])
  })

  it('exits once, however many ways out arrive', async function () {
    const harness = makeHarness()
    stop(harness)

    harness.finishClosing()
    await wait(DEADLINE_MS + 20)

    expect(harness.exits).deep.equals([0])
  })

  /**
   * A real server, whose idle connections outlive any deploy's patience. The
   * budgets are far past the test's own limit, so a stop that waited for the
   * connection would not get here. Node's `close` closes idle connections too,
   * so the stop's own call is counted.
   */
  it('closes a real idle connection at once, however long it is kept', async function () {
    const server = createServer((req, res) => {
      res.end('ok')
    })
    setHttpTimeouts(server)
    const agent = new Agent({ keepAlive: true })
    let closedIdle = 0
    let closedAll = 0
    const logs: string[] = []
    try {
      server.listen(0, '127.0.0.1')
      await once(server, 'listening')
      const { port } = server.address() as AddressInfo
      const [answer] = (await once(
        get({ agent, host: '127.0.0.1', port }),
        'response'
      )) as [IncomingMessage]
      const { socket } = answer
      const closed = once(socket, 'close')
      answer.resume()
      await once(answer, 'end')
      expect(socket.destroyed).equals(false)

      const code = await new Promise<number>(resolve => {
        stopWorker({
          server: {
            close: done => {
              server.close(() => {
                done()
              })
            },
            closeIdleConnections: () => {
              closedIdle++
              server.closeIdleConnections()
            },
            closeAllConnections: () => {
              closedAll++
              server.closeAllConnections()
            }
          },
          destroyDatabase: async () => {},
          cutConnectionsMs: 60_000,
          deadlineMs: 60_000,
          exit: resolve,
          log: message => logs.push(message)
        })
      })
      await closed

      expect(code).equals(0)
      expect(closedIdle).equals(1)
      expect(closedAll).equals(0)
      expect(logs).deep.equals([])
    } finally {
      agent.destroy()
      server.closeAllConnections()
      server.close()
    }
  })
})
