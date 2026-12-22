import { runInNewContext } from 'node:vm'

import { expect } from 'chai'

import { HarnessError } from '../core/result'
import {
  type CutDevice,
  cutNetwork,
  holdSearchSockets,
  networkIsCut,
  slowNetwork
} from './networkCut'

const SEARCH = 'wss://stack.example.test/api/v1/search'

/** A socket of the page's, which hears what the test sends it. */
class FakeSocket {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSING = 2
  static readonly CLOSED = 3
  readyState = 1
  /** The handler the browser itself calls, set only through the prototype. */
  private handler: ((event: unknown) => void) | null = null
  private readonly listeners: Array<(event: unknown) => void> = []
  constructor(
    readonly url: string,
    readonly protocols?: string
  ) {}

  get onmessage(): ((event: unknown) => void) | null {
    return this.handler
  }

  set onmessage(handler: ((event: unknown) => void) | null) {
    this.handler = handler
  }

  addEventListener(_type: string, listener: (event: unknown) => void): void {
    this.listeners.push(listener)
  }

  close(): void {
    this.readyState = 3
  }

  send(data: string): void {
    for (const listener of this.listeners) listener({ data })
    this.handler?.({ data })
  }
}

/** A page whose requests `answer` decides, and the device that drives it. */
function page(answer: () => Promise<{ status: number }>): {
  m: CutDevice
  window: any
  steps: string[]
} {
  const steps: string[] = []
  const vars: Record<string, string> = {}
  const window: any = { WebSocket: FakeSocket }
  const scope = { window, fetch: answer, setTimeout, JSON, String, Object }
  return {
    steps,
    window,
    m: {
      setNetworkConditions: async conditions => {
        steps.push(JSON.stringify(conditions))
      },
      blockNetwork: async ({ patterns }) => {
        steps.push(`block ${patterns.join()}`)
      },
      clearNetworkMocks: async () => {
        steps.push('clear')
      },
      evalBrowserScript: async ({ script, output }) => {
        const value = runInNewContext(`(() => { ${script} })()`, scope)
        if (output != null) vars[output] = String(value)
      },
      vars: async () => vars
    }
  }
}

const refused = async (): Promise<{ status: number }> => {
  throw new TypeError('Failed to fetch')
}

describe('networkCut', function () {
  it('slows what a search socket hears, and drops it once the app lets go', async function () {
    const { m, window, steps } = page(refused)
    await holdSearchSockets(m)
    await holdSearchSockets(m)
    const heard: string[] = []
    const hear = (event: any): void => {
      heard.push(event.data)
    }
    const socket = new window.WebSocket(SEARCH)
    socket.onmessage = hear
    expect(socket.onmessage).equals(hear)
    socket.send('at once')
    expect(heard).deep.equals(['at once'])

    await slowNetwork(m, 40)
    socket.send('late')
    expect(heard).deep.equals(['at once'])
    await new Promise(resolve => setTimeout(resolve, 80))
    expect(heard).deep.equals(['at once', 'late'])

    socket.send('let go')
    socket.onmessage = null
    await new Promise(resolve => setTimeout(resolve, 80))
    expect(heard).deep.equals(['at once', 'late'])
    await slowNetwork(m, 0)
    expect(steps).deep.equals(['{"latency":40}', '{"latency":0}'])
    expect(window.WebSocket.OPEN).equals(1)
  })

  it('cuts the open search sockets and the next ones, leaves others, and lets both by again', async function () {
    const { m, window, steps } = page(refused)
    await holdSearchSockets(m)
    const open = new window.WebSocket(SEARCH)
    const game = new window.WebSocket(
      'wss://stack.example.test/api/v1/games',
      'v1'
    )
    await cutNetwork(m, true)
    expect(open.readyState).equals(3)
    expect(new window.WebSocket(SEARCH, 'v1').readyState).equals(3)
    expect(game.readyState).equals(1)
    await cutNetwork(m, false)
    expect(new window.WebSocket(SEARCH).readyState).equals(1)
    expect(steps).deep.equals([
      'block */api/*',
      '{"offline":true}',
      'clear',
      '{"offline":false}'
    ])
  })

  it('fails when a request is still answered, or never settles', async function () {
    const failure = async (work: Promise<void>): Promise<unknown> =>
      await work.then(
        () => undefined,
        (error: unknown) => error
      )
    const answered = page(async () => ({ status: 401 }))
    await holdSearchSockets(answered.m)
    const error = await failure(cutNetwork(answered.m, true))
    expect(error).instanceOf(HarnessError)
    expect(String(error)).includes('answered 401')

    const silent = page(async () => await new Promise(() => {}))
    await holdSearchSockets(silent.m)
    expect(String(await failure(networkIsCut(silent.m, 50)))).includes(
      'no answer'
    )
  })
})
