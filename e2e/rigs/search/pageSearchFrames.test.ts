import { runInNewContext } from 'node:vm'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { CutDevice } from '../networkCut'
import { keepSearchFrames } from './pageSearchFrames'

const SEARCH = 'wss://stack.example.test/api/v1/search'

/** A socket of the page's, which hears what the test has it hear. */
class FakeSocket {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSING = 2
  static readonly CLOSED = 3
  readyState = 1
  onmessage: ((event: unknown) => void) | null = null
  readonly left: string[] = []
  private readonly listeners: Array<(event: unknown) => void> = []
  constructor(
    readonly url: string,
    readonly protocols?: string
  ) {}

  addEventListener(_type: string, listener: (event: unknown) => void): void {
    this.listeners.push(listener)
  }

  close(): void {
    this.readyState = 3
  }

  send(data: string): void {
    this.left.push(data)
  }

  hear(message: unknown): void {
    for (const listener of this.listeners)
      listener({ data: JSON.stringify(message) })
  }
}

/** A page, and the device that drives it. */
function page(): { m: CutDevice; window: any } {
  const vars: Record<string, string> = {}
  const window: any = { WebSocket: FakeSocket }
  const scope = { window, setTimeout, JSON, String, Object }
  return {
    window,
    m: {
      setNetworkConditions: async () => undefined,
      blockNetwork: async () => undefined,
      clearNetworkMocks: async () => undefined,
      evalBrowserScript: async ({ script, output }) => {
        const value = runInNewContext(`(() => { ${script} })()`, scope)
        if (output != null) vars[output] = String(value)
      },
      vars: async () => vars
    }
  }
}

const ask = (seq: number, text: string): string =>
  JSON.stringify({ type: 'search', seq, text })

describe('the search frames a page keeps', function () {
  it('tells what was asked and answered, socket by socket, and still sends and hears it', async function () {
    const { m, window } = page()
    const { frames, read } = await keepSearchFrames(m)
    const first: FakeSocket = new window.WebSocket(SEARCH)
    const heard: unknown[] = []
    first.onmessage = event => {
      heard.push(event)
    }
    first.send(ask(1, 'Max'))
    first.hear({ type: 'results', seq: 1, stage: 'lexicographic' })
    expect(first.left).deep.equals([ask(1, 'Max')])
    expect(heard).length(1)
    // Nothing is known until the page is read.
    expect(frames.lastSent()).equals(undefined)
    await read()
    expect(frames.lastSent()).includes({ seq: 1, text: 'Max' })
    expect(frames.answers(frames.lastSent()!)).deep.equals(['lexicographic'])

    // The next sheet's socket counts from 1 again: its answers are its own.
    const second: FakeSocket = new window.WebSocket(SEARCH, 'v1')
    expect(second.protocols).equals('v1')
    second.send(ask(1, 'Corbin'))
    await read()
    expect(frames.lastSent()).includes({ seq: 1, text: 'Corbin' })
    expect(frames.answers(frames.lastSent()!)).deep.equals([])
    expect(frames.sockets()).equals(2)
    // What was read once is not told again.
    await read()
    expect(frames.stages()).deep.equals(['lexicographic'])
  })

  it('leaves the page’s other sockets alone, and holds the search’s to be cut', async function () {
    const { m, window } = page()
    const { frames, read } = await keepSearchFrames(m)
    const game: FakeSocket = new window.WebSocket(
      'wss://stack.example.test/api/v1/games/1/live'
    )
    game.send(ask(7, 'not a search'))
    const search: FakeSocket = new window.WebSocket(SEARCH)
    await read()
    expect(frames.lastSent()).equals(undefined)
    window.__searchSockets.cut(true)
    expect([game.readyState, search.readyState]).deep.equals([1, 3])
    expect(window.WebSocket.CLOSED).equals(3)
  })

  it('is put in a page once, however often it is asked', async function () {
    const { m, window } = page()
    await keepSearchFrames(m)
    const kept = window.WebSocket
    const { frames, read } = await keepSearchFrames(m)
    expect(window.WebSocket).equals(kept)
    new window.WebSocket(SEARCH).send(ask(1, 'Max'))
    await read()
    expect(frames.lastSent()).includes({ text: 'Max' })
  })
})
