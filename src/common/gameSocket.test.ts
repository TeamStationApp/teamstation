import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  type ChatSocketEvent,
  CONNECT_LIMITS_MS,
  CONNECT_SPREAD_MS,
  GAME_SOCKET_PROTOCOL,
  GameSocket,
  type GameSocketEvent,
  MINIMUM_GAME_SOCKET_PROTOCOL,
  MINIMUM_OVERRIDE_REPLAY_PROTOCOL,
  MINIMUM_SAVE_PROTOCOL,
  protocolOf,
  RECONNECT_DELAYS_MS,
  replaysCurrent,
  RESUBSCRIBE_DELAYS_MS,
  saveProtocolOf,
  type ScreenScopeEvent,
  socketUrl,
  TYPING_INTERVAL_MS,
  type UserTopicEvent,
  type WebSocketLike
} from './gameSocket'
import { ScreenScopeGate } from './screenScope'
import { userIdOfValue } from './userId'

/** A WebSocket the test opens, closes and talks through by hand. */
class FakeSocket implements WebSocketLike {
  static made: FakeSocket[] = []
  sent: unknown[] = []
  closedWith: number | undefined
  onopen: ((event: unknown) => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onclose: ((event: unknown) => void) | null = null
  onerror: ((event: unknown) => void) | null = null

  constructor(
    readonly url: string,
    readonly protocols?: string | string[],
    readonly options?: { headers: Record<string, string> }
  ) {
    FakeSocket.made.push(this)
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data))
  }

  close(code?: number): void {
    this.closedWith = code ?? 1005
  }

  open(): void {
    this.onopen?.({})
  }

  drop(code?: number): void {
    this.onclose?.(code == null ? {} : { code })
  }

  receive(frame: unknown): void {
    this.onmessage?.({
      data: typeof frame === 'string' ? frame : JSON.stringify(frame)
    })
  }
}

/**
 * Timers the test fires by hand, in the order they were set. A timer as long
 * as one of `CONNECT_LIMITS_MS` is a connection attempt's limit and is told
 * apart: no wait to retry is that long. The clock moves to each timer's end
 * as it fires.
 */
function manualTimers(): {
  delays: number[]
  fire: () => void
  pending: () => number
  limits: number[]
  passLimit: () => void
  pendingLimits: () => number
  now: () => number
  setTimer: (run: () => void, ms: number) => unknown
  clearTimer: (timer: unknown) => void
} {
  interface Waiting {
    run: () => void
    due: number
  }
  const waiting = new Map<number, Waiting>()
  const waitingLimits = new Map<number, Waiting>()
  const delays: number[] = []
  const limits: number[] = []
  let next = 1
  let clock = 0
  const fireFirst = (from: Map<number, Waiting>): void => {
    const [id, { run, due }] = [...from.entries()][0]
    from.delete(id)
    clock = Math.max(clock, due)
    run()
  }
  return {
    delays,
    fire: () => {
      fireFirst(waiting)
    },
    pending: () => waiting.size,
    limits,
    passLimit: () => {
      fireFirst(waitingLimits)
    },
    pendingLimits: () => waitingLimits.size,
    now: () => clock,
    setTimer: (run, ms) => {
      const limit = CONNECT_LIMITS_MS.includes(ms)
      const id = next++
      ;(limit ? limits : delays).push(ms)
      ;(limit ? waitingLimits : waiting).set(id, { run, due: clock + ms })
      return id
    },
    clearTimer: timer => {
      waiting.delete(timer as number)
      waitingLimits.delete(timer as number)
    }
  }
}

function makeSocket(
  options: {
    token?: string
    baseUrl?: string
    now?: () => number
    random?: () => number
  } = {}
): {
  socket: GameSocket
  timers: ReturnType<typeof manualTimers>
} {
  FakeSocket.made = []
  const timers = manualTimers()
  const socket = new GameSocket({
    baseUrl: options.baseUrl ?? 'http://api.test:9100/api/v1',
    token: options.token,
    WebSocketImpl: FakeSocket,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    now: options.now,
    random: options.random ?? (() => 0)
  })
  return { socket, timers }
}

const last = (): FakeSocket => FakeSocket.made[FakeSocket.made.length - 1]

/** U16: the shared client, against a fake WebSocket. */
describe('the protocol floors', function () {
  it('names protocol 9, and every save and every replay needs 7', function () {
    expect(GAME_SOCKET_PROTOCOL).equals(9)
    expect(MINIMUM_SAVE_PROTOCOL).equals(7)
    expect(MINIMUM_OVERRIDE_REPLAY_PROTOCOL).equals(7)
    // Following a game or a screen still takes only 3.
    expect(MINIMUM_GAME_SOCKET_PROTOCOL).equals(3)
  })

  it('lets a reader replay at 7 or newer, however the header names it', function () {
    expect(replaysCurrent('7')).equals(true)
    expect(replaysCurrent(7)).equals(true)
    expect(replaysCurrent('8')).equals(true)
    expect(replaysCurrent('6')).equals(false)
    expect(replaysCurrent(undefined)).equals(false)
    expect(replaysCurrent('abc')).equals(false)
    expect(replaysCurrent(' 7 ')).equals(true)
  })

  it('reads a protocol header as one whole number, else none', function () {
    expect(protocolOf('7')).equals(7)
    expect(protocolOf(' 12 ')).equals(12)
    expect(protocolOf(7)).equals(7)
    for (const header of [
      'Infinity',
      '7, 7',
      '7.5',
      '-7',
      '',
      'abc',
      7.5,
      -1,
      Infinity,
      NaN,
      undefined,
      null
    ])
      expect(protocolOf(header), String(header)).equals(undefined)
    expect(replaysCurrent('Infinity')).equals(false)
  })

  it('holds a save to 7, or a configured floor above it', function () {
    expect(saveProtocolOf(undefined)).equals(7)
    expect(saveProtocolOf(3)).equals(7)
    expect(saveProtocolOf(8)).equals(8)
  })
})

describe('GameSocket (U16)', function () {
  describe('its address', function () {
    it('turns http into ws and https into wss, on the same host and port', function () {
      expect(socketUrl('http://192.168.7.40:9100/api/v1')).equals(
        'ws://192.168.7.40:9100/socket'
      )
      expect(socketUrl('https://app.teamstation.app/api/v1/')).equals(
        'wss://app.teamstation.app/socket'
      )
    })

    it('resolves a relative base against the page', function () {
      expect(
        socketUrl('/api/v1', 'https://app.teamstation.app/games/g1?tab=watch')
      ).equals('wss://app.teamstation.app/socket')
      expect(socketUrl('/api/v1', 'http://localhost:8092/')).equals(
        'ws://localhost:8092/socket'
      )
    })

    it('throws for a relative base with no page, or a base that is not http', function () {
      expect(() => socketUrl('/api/v1')).throws(/relative/)
      expect(() => socketUrl('ftp://example.com/api')).throws(/not an http/)
      // Made, it fails only when it would connect, before keeping anything.
      const socket = new GameSocket({
        baseUrl: '/api/v1',
        pageHref: undefined,
        WebSocketImpl: FakeSocket
      })
      expect(() => socket.subscribe('g1', () => undefined)).throws(/relative/)
      expect(() => socket.url).throws(/relative/)
    })

    it('reads the page from location, and WebSocket from the platform', function () {
      const world = globalThis as {
        location?: unknown
        WebSocket?: unknown
      }
      const had = { location: world.location, WebSocket: world.WebSocket }
      try {
        Object.defineProperty(globalThis, 'location', {
          value: { href: 'https://app.teamstation.app/' },
          configurable: true,
          writable: true
        })
        Object.defineProperty(globalThis, 'WebSocket', {
          value: undefined,
          configurable: true,
          writable: true
        })
        const socket = new GameSocket({ baseUrl: '/api/v1' })
        expect(() => socket.subscribe('g1', () => undefined)).throws(
          /no WebSocket/
        )
        world.WebSocket = FakeSocket
        expect(socket.url).equals('wss://app.teamstation.app/socket')
        socket.subscribe('g1', () => undefined)
        expect(last().url).equals('wss://app.teamstation.app/socket')
        socket.close()
      } finally {
        world.location = had.location
        world.WebSocket = had.WebSocket
      }
    })
  })

  describe('connecting', function () {
    it('connects on the first subscribe, and sends the bearer header when it has a token', function () {
      const { socket } = makeSocket({ token: 'tok_phone' })
      expect(FakeSocket.made).lengthOf(0)
      socket.subscribe('g1', () => undefined)
      expect(FakeSocket.made).lengthOf(1)
      expect(last().options).deep.equals({
        headers: { Authorization: 'Bearer tok_phone' }
      })
      socket.close()
    })

    it('sends no headers on the web, where the cookie goes by itself', function () {
      const { socket } = makeSocket()
      socket.subscribe('g1', () => undefined)
      expect(last().options).equals(undefined)
      expect(last().protocols).equals(undefined)
      socket.close()
    })

    it('subscribes each game once it opens, and a later game at once', function () {
      const { socket } = makeSocket()
      socket.subscribe('g1', () => undefined)
      socket.subscribe('g1', () => undefined)
      expect(last().sent).deep.equals([])
      last().open()
      expect(socket.connected).equals(true)
      socket.subscribe('g2', () => undefined)
      expect(last().sent).deep.equals([
        {
          type: 'subscribe',
          gameId: 'g1',
          id: 'c1',
          protocol: GAME_SOCKET_PROTOCOL
        },
        {
          type: 'subscribe',
          gameId: 'g2',
          id: 'c2',
          protocol: GAME_SOCKET_PROTOCOL
        }
      ])
      socket.close()
    })
  })

  describe('reconnecting', function () {
    it('waits 1, 2, 4, 8 and then 15 seconds, and starts again after a success', function () {
      const { socket, timers } = makeSocket()
      socket.subscribe('g1', () => undefined)
      for (let i = 0; i < 6; i++) {
        last().drop()
        timers.fire()
      }
      expect(timers.delays).deep.equals([...RECONNECT_DELAYS_MS, 15000])
      expect(RECONNECT_DELAYS_MS).deep.equals([1000, 2000, 4000, 8000, 15000])
      last().open()
      last().drop()
      expect(timers.delays[timers.delays.length - 1]).equals(1000)
      socket.close()
      expect(timers.pending()).equals(0)
      expect(timers.pendingLimits()).equals(0)
    })

    it('treats an error as a drop', function () {
      const { socket, timers } = makeSocket()
      socket.subscribe('g1', () => undefined)
      const failed = last()
      failed.onerror?.({})
      expect(failed.closedWith).equals(1005)
      // The close that follows the error is the same drop, not a second one.
      failed.drop()
      expect(timers.delays).deep.equals([1000])
      socket.close()
    })

    it('resubscribes every game and tells every listener to resync', function () {
      const { socket, timers } = makeSocket()
      const heard: GameSocketEvent[] = []
      const statuses: boolean[] = []
      const stopStatus = socket.onStatus(connected => statuses.push(connected))
      socket.subscribe('g1', event => heard.push(event))
      socket.subscribe('g2', event => heard.push(event))
      last().open()
      expect(heard).deep.equals([])
      last().drop()
      expect(socket.connected).equals(false)
      timers.fire()
      last().open()
      expect(last().sent).deep.equals([
        {
          type: 'subscribe',
          gameId: 'g1',
          id: 'c3',
          protocol: GAME_SOCKET_PROTOCOL
        },
        {
          type: 'subscribe',
          gameId: 'g2',
          id: 'c4',
          protocol: GAME_SOCKET_PROTOCOL
        }
      ])
      expect(heard).deep.equals([
        { type: 'resync', gameId: 'g1' },
        { type: 'resync', gameId: 'g2' }
      ])
      expect(statuses).deep.equals([true, false, true])
      stopStatus()
      socket.close()
      expect(statuses).deep.equals([true, false, true])
    })

    it('resyncs when the first connection only succeeds on a retry', function () {
      const { socket, timers } = makeSocket()
      const heard: GameSocketEvent[] = []
      socket.subscribe('g1', event => heard.push(event))
      last().drop()
      timers.fire()
      last().open()
      expect(heard).deep.equals([{ type: 'resync', gameId: 'g1' }])
      socket.close()
    })
  })

  describe('a limit on each connection attempt', function () {
    /**
     * The attempt under way gets no answer: its limit passes and it is let
     * go. As in a browser, its `close` event follows.
     */
    const hang = (timers: ReturnType<typeof manualTimers>): void => {
      const hung = last()
      timers.passLimit()
      hung.drop()
    }

    /** When each attempt starts, in ms, when they end as `ends` says. */
    const startsOf = (
      ends: ReadonlyArray<'hung' | 'refused'>,
      random = 0
    ): number[] => {
      const { socket, timers } = makeSocket({ random: () => random })
      socket.subscribe('g1', () => undefined)
      const starts = [timers.now()]
      for (const end of ends) {
        if (end === 'hung') hang(timers)
        else last().drop()
        timers.fire()
        starts.push(timers.now())
      }
      expect(FakeSocket.made).lengthOf(ends.length + 1)
      socket.close()
      return starts
    }

    const HUNG = ['hung', 'hung', 'hung', 'hung', 'hung'] as const
    const REFUSED = [
      'refused',
      'refused',
      'refused',
      'refused',
      'refused'
    ] as const

    it('lets a first attempt go after 6 seconds and connects again at once, resyncing its games and chat', function () {
      const { socket, timers } = makeSocket()
      const game: GameSocketEvent[] = []
      const chat: ChatSocketEvent[] = []
      socket.subscribe('g1', event => game.push(event))
      socket.subscribe('g2', event => game.push(event))
      socket.onChat(event => chat.push(event))
      const hung = last()
      expect(timers.limits).deep.equals([6000])
      expect(hung.closedWith).equals(undefined)
      timers.passLimit()
      expect(hung.closedWith).equals(1000)
      expect(timers.delays).deep.equals([0])
      expect(FakeSocket.made, 'the retry waits for its timer').lengthOf(1)
      timers.fire()
      expect(FakeSocket.made).lengthOf(2)
      last().open()
      expect(socket.connected).equals(true)
      expect(
        last().sent.map(frame => (frame as { gameId?: string }).gameId)
      ).deep.equals(['g1', 'g2'])
      expect(game).deep.equals([
        { type: 'resync', gameId: 'g1' },
        { type: 'resync', gameId: 'g2' }
      ])
      expect(chat).deep.equals([{ type: 'resync' }])
      expect(timers.pendingLimits()).equals(0)
      socket.close()
    })

    it('spreads the retry after a limit over a second, and no other retry', function () {
      const { socket, timers } = makeSocket({ random: () => 0.5 })
      socket.subscribe('g1', () => undefined)
      hang(timers)
      expect(timers.delays).deep.equals([500])
      timers.fire()
      last().open()
      // An open socket that drops, and whose reconnect hangs.
      last().drop()
      expect(timers.delays.slice(1)).deep.equals([1000])
      timers.fire()
      expect(timers.limits.at(-1)).equals(6000)
      hang(timers)
      expect(timers.delays.slice(1)).deep.equals([1000, 500])
      socket.close()
    })

    it('takes its spread from Math.random unless given one', function () {
      const timers = manualTimers()
      const socket = new GameSocket({
        baseUrl: 'http://api.test:9100/api/v1',
        WebSocketImpl: FakeSocket,
        setTimer: timers.setTimer,
        clearTimer: timers.clearTimer
      })
      socket.subscribe('g1', () => undefined)
      hang(timers)
      expect(timers.delays[0]).within(0, CONNECT_SPREAD_MS)
      socket.close()
    })

    it('gives each attempt that follows a hung one longer: 6, 10, 20 and then 30 seconds', function () {
      expect(CONNECT_LIMITS_MS).deep.equals([6000, 10000, 20000, 30000])
      const { socket, timers } = makeSocket()
      const stop = socket.subscribe('g1', () => undefined)
      const twoHang = (): void => {
        hang(timers)
        timers.fire()
        hang(timers)
        timers.fire()
      }
      twoHang()
      twoHang()
      expect(timers.limits).deep.equals([6000, 10000, 20000, 30000, 30000])
      // From 6 again after a success,
      last().open()
      last().drop()
      timers.fire()
      expect(timers.limits.at(-1)).equals(6000)
      // after `reconnect`,
      twoHang()
      expect(timers.limits.at(-1)).equals(20000)
      socket.reconnect()
      expect(timers.limits.at(-1)).equals(6000)
      // and after the socket went idle.
      twoHang()
      expect(timers.limits.at(-1)).equals(20000)
      stop()
      expect(timers.pendingLimits()).equals(0)
      socket.subscribe('g1', () => undefined)
      expect(timers.limits.at(-1)).equals(6000)
      socket.close()
    })

    it('never connects more often than when every attempt is refused', function () {
      const refused = startsOf(REFUSED)
      expect(refused).deep.equals([0, 1000, 3000, 7000, 15000, 30000])
      const hung = startsOf(HUNG)
      expect(hung).deep.equals([0, 6000, 16000, 36000, 66000, 96000])
      for (const [n, start] of hung.entries())
        expect(start, `attempt ${n + 1}`).greaterThanOrEqual(refused[n])
      // With nearly the whole spread each time.
      expect(startsOf(HUNG, 0.999)).deep.equals([
        0, 6999, 17998, 38997, 69996, 100995
      ])
      // Whatever a refusal follows, it waits as long as it does today.
      expect(startsOf(REFUSED, 0.999)).deep.equals(refused)
      // Every mix of six attempts, hung or refused.
      for (let mix = 0; mix < 64; mix++) {
        const ends = Array.from({ length: 6 }, (_, n): 'hung' | 'refused' =>
          (mix >> n) % 2 === 1 ? 'hung' : 'refused'
        )
        const starts = startsOf(ends)
        for (const [n, end] of ends.entries()) {
          const today =
            RECONNECT_DELAYS_MS[Math.min(n, RECONNECT_DELAYS_MS.length - 1)]
          const gap = starts[n + 1] - starts[n]
          const what = `${ends.join(', ')}: the gap after attempt ${n + 1}`
          if (end === 'refused') expect(gap, what).equals(today)
          else expect(gap, what).greaterThanOrEqual(today)
        }
      }
    })

    /** What a slow handshake cost: every one takes `handshakeMs`. */
    const slowHandshake = async (
      handshakeMs: number
    ): Promise<{
      attempts: number
      scope: ScreenScopeEvent[]
      game: GameSocketEvent[]
      chat: ChatSocketEvent[]
      topic: UserTopicEvent[]
      loads: number
    }> => {
      const settle = async (): Promise<void> => {
        for (let i = 0; i < 5; i++)
          await new Promise(resolve => setImmediate(resolve))
      }
      const { socket, timers } = makeSocket({ token: 'tok' })
      const scope: ScreenScopeEvent[] = []
      const game: GameSocketEvent[] = []
      const chat: ChatSocketEvent[] = []
      const topic: UserTopicEvent[] = []
      let loads = 0
      const giveUps: Array<() => void> = []
      socket.subscribe('g1', event => game.push(event))
      socket.onChat(event => chat.push(event))
      socket.onUserChanged('badge', event => topic.push(event))
      const gate = new ScreenScopeGate({
        load: async () => {
          loads++
        },
        socket: {
          subscribeScope: (held, listener) =>
            socket.subscribeScope(held, event => {
              scope.push(event)
              listener(event)
            })
        },
        setTimer: run => {
          giveUps.push(run)
          return run
        },
        clearTimer: () => undefined,
        now: timers.now
      })
      gate.enter({ scope: 'event', gameId: 'g1' })
      // Every handshake here outlasts the gate's 3 s.
      giveUps[0]()
      await settle()
      expect(loads, 'the gate reads at its give-up').equals(1)
      while (timers.limits.at(-1)! < handshakeMs) {
        hang(timers)
        await settle()
        timers.fire()
      }
      last().open()
      for (const frame of last().sent as Array<Record<string, unknown>>) {
        const { type, id, topic: named, scope: asked, gameId } = frame
        expect(type).equals('subscribe')
        if (named != null)
          last().receive({ type: 'subscribed', topic: named, id })
        else if (asked != null)
          last().receive({ type: 'subscribed', scope: asked, gameId, id })
      }
      await settle()
      const attempts = FakeSocket.made.length
      gate.leave()
      socket.close()
      return { attempts, scope, game, chat, topic, loads }
    }

    for (const { handshakeMs, attempts, unreachable, loads } of [
      { handshakeMs: 8000, attempts: 2, unreachable: 0, loads: 2 },
      { handshakeMs: 15000, attempts: 3, unreachable: 1, loads: 3 },
      { handshakeMs: 25000, attempts: 4, unreachable: 2, loads: 3 }
    ])
      it(`connects in ${attempts} attempts when every handshake takes ${handshakeMs / 1000} seconds, and its screen reads ${loads} times`, async function () {
        const heard = await slowHandshake(handshakeMs)
        expect(heard.attempts).equals(attempts)
        const down = Array.from({ length: unreachable }, () => ({
          type: 'unreachable',
          outage: 1
        }))
        expect(heard.scope).deep.equals([...down, { type: 'subscribed' }])
        expect(heard.topic).deep.equals([
          ...down,
          { type: 'subscribed', afterGap: true }
        ])
        expect(heard.game).deep.equals([{ type: 'resync', gameId: 'g1' }])
        expect(heard.chat).deep.equals([{ type: 'resync' }])
        expect(heard.loads).equals(loads)
      })

    it('connects in one attempt when the handshake takes 5 seconds, with nothing to resync', async function () {
      const heard = await slowHandshake(5000)
      expect(heard.attempts).equals(1)
      expect(heard.scope).deep.equals([{ type: 'subscribed' }])
      expect(heard.topic).deep.equals([{ type: 'subscribed', afterGap: false }])
      expect(heard.game).deep.equals([])
      expect(heard.chat).deep.equals([])
      expect(heard.loads).equals(2)
    })

    for (const next of ['a limit', 'a refusal'])
      it(`keeps the first limit quiet, and says so at the next failure: ${next}`, function () {
        const { socket, timers } = makeSocket({ token: 'tok' })
        const heard: string[] = []
        const hear =
          (who: string) =>
          (event: { type: string; outage?: number }): void => {
            heard.push(`${who} ${event.type} ${String(event.outage)}`)
          }
        socket.subscribeScope({ scope: 'home' }, hear('home'))
        socket.onUserChanged('badge', hear('badge'))
        hang(timers)
        expect(socket.outage).equals(0)
        // Listeners who come while it waits, and while it tries again.
        socket.subscribeScope({ scope: 'schedule' }, hear('schedule'))
        timers.fire()
        socket.onUserChanged('tess', hear('tess'))
        expect(heard).deep.equals([])
        if (next === 'a limit') hang(timers)
        else last().drop()
        expect(socket.outage).equals(1)
        expect(heard).deep.equals([
          'schedule unreachable 1',
          'badge unreachable 1',
          'tess unreachable 1'
        ])
        // One who comes now hears so at once.
        socket.onUserChanged('offlineSet', hear('offlineSet'))
        expect(heard.at(-1)).equals('offlineSet unreachable 1')
        socket.close()
      })

    for (const first of ['a drop', 'a refusal'])
      it(`says so at once when a limit follows ${first}, with that outage’s number`, function () {
        const { socket, timers } = makeSocket()
        const heard: UserTopicEvent[] = []
        socket.onUserChanged('badge', event => heard.push(event))
        if (first === 'a drop') last().open()
        last().drop()
        timers.fire()
        hang(timers)
        expect(heard).deep.equals([
          { type: 'unreachable', outage: 1 },
          { type: 'unreachable', outage: 1 }
        ])
        // The refusal's or drop's 1 s, then 2 s that the 6 s limit covers.
        expect(timers.delays).deep.equals([1000, 0])
        socket.close()
      })

    it('counts three limits in a row as one outage', function () {
      const { socket, timers } = makeSocket()
      const scope: ScreenScopeEvent[] = []
      const topic: UserTopicEvent[] = []
      socket.subscribeScope({ scope: 'home' }, event => scope.push(event))
      socket.onUserChanged('badge', event => topic.push(event))
      for (let i = 0; i < 3; i++) {
        hang(timers)
        timers.fire()
      }
      const twice = [
        { type: 'unreachable', outage: 1 },
        { type: 'unreachable', outage: 1 }
      ]
      expect(scope).deep.equals(twice)
      expect(topic).deep.equals(twice)
      expect(socket.outage).equals(1)
      socket.close()
    })

    /** Three attempts let go with no `close` event, as on Android. */
    const threeLetGo = (): {
      socket: GameSocket
      timers: ReturnType<typeof manualTimers>
      letGo: FakeSocket[]
      stop: () => void
    } => {
      const { socket, timers } = makeSocket()
      const stop = socket.subscribe('g1', () => undefined)
      for (let i = 0; i < 3; i++) {
        timers.passLimit()
        timers.fire()
      }
      const letGo = FakeSocket.made.slice(0, 3)
      expect(letGo.map(one => one.closedWith)).deep.equals([1000, 1000, 1000])
      expect(FakeSocket.made).lengthOf(4)
      return { socket, timers, letGo, stop }
    }

    it('lets the fourth attempt run on while three let go are still pending', function () {
      const { socket, timers } = threeLetGo()
      const fourth = last()
      timers.passLimit()
      expect(fourth.closedWith).equals(undefined)
      expect(FakeSocket.made).lengthOf(4)
      expect(timers.pending()).equals(0)
      expect(timers.pendingLimits()).equals(0)
      fourth.open()
      expect(socket.connected).equals(true)
      expect(fourth.sent).lengthOf(1)
      // Opening forgets the three: the next outage lets three go again.
      fourth.drop()
      timers.fire()
      for (let i = 0; i < 3; i++) {
        const attempt = last()
        timers.passLimit()
        expect(attempt.closedWith, `attempt ${i + 1}`).equals(1000)
        timers.fire()
      }
      const eighth = last()
      timers.passLimit()
      expect(eighth.closedWith).equals(undefined)
      socket.close()
    })

    for (const { how, end } of [
      {
        how: 'opens',
        end: (one: FakeSocket) => {
          one.open()
        }
      },
      {
        how: 'closes',
        end: (one: FakeSocket) => {
          one.drop()
        }
      },
      {
        how: 'gives an error and then closes',
        end: (one: FakeSocket) => {
          one.onerror?.({})
          one.drop()
        }
      }
    ])
      it(`lets the overdue attempt go once one let go ${how}, and a fifth follows`, function () {
        const { socket, timers, letGo } = threeLetGo()
        const fourth = last()
        timers.passLimit()
        expect(fourth.closedWith, 'left to run on').equals(undefined)
        end(letGo[0])
        expect(fourth.closedWith, 'let go for the room').equals(1000)
        expect(FakeSocket.made, 'the retry goes by its timer').lengthOf(4)
        expect(timers.pending()).equals(1)
        timers.fire()
        expect(FakeSocket.made).lengthOf(5)
        // The room went to the fourth, so the fifth waits for the next end.
        const fifth = last()
        expect(timers.limits.at(-1)).equals(30000)
        timers.passLimit()
        expect(fifth.closedWith, 'room for only one').equals(undefined)
        expect(timers.pending()).equals(0)
        end(letGo[1])
        expect(fifth.closedWith).equals(1000)
        timers.fire()
        expect(FakeSocket.made).lengthOf(6)
        // Room before the limit passes: the sixth has its whole limit.
        const sixth = last()
        end(letGo[2])
        expect(sixth.closedWith).equals(undefined)
        timers.passLimit()
        expect(sixth.closedWith).equals(1000)
        socket.close()
      })

    it('leaves an overdue attempt that has opened alone when those let go end', function () {
      const { socket, timers, letGo } = threeLetGo()
      const fourth = last()
      timers.passLimit()
      fourth.open()
      letGo[0].open()
      letGo[1].drop()
      letGo[2].onerror?.({})
      expect(socket.connected).equals(true)
      expect(fourth.closedWith).equals(undefined)
      expect(timers.pending()).equals(0)
      expect(FakeSocket.made).lengthOf(4)
      socket.close()
    })

    it('leaves the attempt that replaced an overdue one its whole limit', function () {
      const { socket, timers, letGo } = threeLetGo()
      timers.passLimit()
      last().drop()
      // Nothing is running while the retry waits.
      letGo[0].drop()
      expect(timers.pending()).equals(1)
      timers.fire()
      const fifth = last()
      letGo[1].drop()
      expect(fifth.closedWith).equals(undefined)
      expect(timers.pendingLimits()).equals(1)
      expect(FakeSocket.made).lengthOf(5)
      socket.close()
    })

    it('makes no attempt when those let go end after the socket is closed for good', function () {
      const { socket, timers, letGo } = threeLetGo()
      timers.passLimit()
      socket.close()
      for (const one of letGo) one.drop()
      expect(timers.pending()).equals(0)
      expect(FakeSocket.made).lengthOf(4)
    })

    for (const { how, afresh } of [
      {
        how: 'reconnect()',
        afresh: (socket: GameSocket) => {
          socket.reconnect()
        }
      },
      {
        how: 'going idle and returning',
        afresh: (socket: GameSocket, stop: () => void) => {
          stop()
          socket.subscribe('g1', () => undefined)
        }
      }
    ])
      it(`forgets three let go that never ended on ${how}`, function () {
        const { socket, timers, letGo, stop } = threeLetGo()
        timers.passLimit()
        afresh(socket, stop)
        expect(FakeSocket.made).lengthOf(5)
        expect(timers.limits.at(-1)).equals(6000)
        const newer: FakeSocket[] = []
        for (let i = 0; i < 3; i++) {
          newer.push(last())
          timers.passLimit()
          expect(last().closedWith, `attempt ${i + 1}`).equals(1000)
          timers.fire()
        }
        // At the cap again: only the end of one of the newer three counts.
        const current = last()
        timers.passLimit()
        letGo[0].closedWith = undefined
        letGo[0].open()
        letGo[1].drop()
        expect(letGo[0].closedWith, 'closed when it opens late').equals(1000)
        expect(current.closedWith).equals(undefined)
        expect(timers.pending()).equals(0)
        newer[0].drop()
        expect(current.closedWith).equals(1000)
        socket.close()
      })

    it('closes an attempt that opens after its limit, and leaves the newer one alone', function () {
      const { socket, timers } = makeSocket()
      const heard: GameSocketEvent[] = []
      socket.subscribe('g1', event => heard.push(event))
      const late = last()
      timers.passLimit()
      timers.fire()
      const newer = last()
      late.closedWith = undefined
      late.open()
      expect(late.closedWith).equals(1000)
      expect(late.sent).deep.equals([])
      late.receive({ type: 'resync', gameId: 'g1' })
      expect(heard).deep.equals([])
      expect(socket.connected).equals(false)
      expect(newer.closedWith).equals(undefined)
      expect(timers.pendingLimits()).equals(1)
      newer.open()
      expect(socket.connected).equals(true)
      expect(newer.sent).lengthOf(1)
      socket.close()
    })

    it('hears one drop whether the close event comes from inside close() or later', function () {
      const { socket, timers } = makeSocket()
      socket.subscribe('g1', () => undefined)
      const inside = last()
      inside.close = code => {
        inside.closedWith = code
        inside.drop()
      }
      timers.passLimit()
      expect(timers.delays).deep.equals([0])
      expect(timers.pending()).equals(1)
      timers.fire()
      const later = last()
      timers.passLimit()
      timers.fire()
      later.drop()
      expect(timers.delays).deep.equals([0, 0])
      expect(timers.pending()).equals(0)
      expect(FakeSocket.made).lengthOf(3)
      socket.close()
    })

    it('leaves no limit behind once an attempt opens, drops, closes, goes idle or stops for a 401', function () {
      const ends: Record<string, (socket: GameSocket) => void> = {
        opens: () => {
          last().open()
        },
        drops: () => {
          last().drop()
        },
        closes: socket => {
          socket.close()
        }
      }
      for (const [how, end] of Object.entries(ends)) {
        const { socket, timers } = makeSocket()
        socket.subscribe('g1', () => undefined)
        expect(timers.pendingLimits(), how).equals(1)
        end(socket)
        expect(timers.pendingLimits(), how).equals(0)
        socket.close()
      }
      const idle = makeSocket()
      const stop = idle.socket.subscribe('g1', () => undefined)
      stop()
      expect(idle.timers.pendingLimits()).equals(0)
      idle.socket.close()
      const refused = makeSocket()
      refused.socket.subscribeScope({ scope: 'home' }, () => undefined)
      refused.socket.authFailed()
      expect(refused.timers.pendingLimits()).equals(0)
      refused.socket.close()
    })

    it('starts one new 6 second limit on a new token or reconnect(), and none with nothing listening', function () {
      const again: Record<string, (socket: GameSocket) => void> = {
        setToken: socket => {
          socket.setToken(`tok_${FakeSocket.made.length}`)
        },
        reconnect: socket => {
          socket.reconnect()
        }
      }
      for (const [how, act] of Object.entries(again)) {
        const { socket, timers } = makeSocket({ token: 'tok_old' })
        act(socket)
        expect(timers.limits, how).deep.equals([])
        socket.subscribe('g1', () => undefined)
        hang(timers)
        timers.fire()
        expect(timers.limits.at(-1), how).equals(10000)
        act(socket)
        expect(timers.limits.at(-1), how).equals(6000)
        expect(timers.pendingLimits(), how).equals(1)
        socket.close()
      }
    })
  })

  describe('listening', function () {
    it('hands each game its own changes', function () {
      const { socket } = makeSocket()
      const one: GameSocketEvent[] = []
      const two: GameSocketEvent[] = []
      socket.subscribe('g1', event => one.push(event))
      socket.subscribe('g2', event => two.push(event))
      last().open()
      const change = {
        type: 'change',
        gameId: 'g1',
        kind: 'game',
        at: '2026-09-28T00:00:00.000Z',
        data: { status: 'inProgress', awayScore: 1, homeScore: 0 }
      }
      last().receive(change)
      last().receive({ type: 'subscribed', gameId: 'g1', id: 'c1' })
      last().receive({ type: 'pong', id: 'c9' })
      // Nothing that does not read reaches anybody.
      last().receive('not json')
      last().receive(new Uint8Array([1]))
      last().onmessage?.({ data: 7 })
      last().receive({ type: 'change', gameId: 'g1', kind: 'weather' })
      last().receive({ kind: 'playEdits' })
      last().receive({ type: 'change', gameId: 'g1', kind: 'plays' })
      last().receive({ type: 'error', code: 'unknown', message: 'x' })
      last().receive({ ...change, gameId: 'g9' })
      expect(one).deep.equals([change, { type: 'subscribed', gameId: 'g1' }])
      expect(two).deep.equals([])
      socket.close()
    })

    it('keeps a game plan’s change, which names only the team and the inning', function () {
      const { socket } = makeSocket()
      const heard: GameSocketEvent[] = []
      socket.subscribe('g1', event => heard.push(event))
      last().open()
      const change = {
        type: 'change',
        gameId: 'g1',
        kind: 'plans',
        at: '2027-04-10T17:00:00.000Z',
        data: { teamId: 'tem_hawks', inning: 3 }
      }
      last().receive(change)
      expect(heard).deep.equals([change])
      socket.close()
    })

    it('keeps a recap’s change, which says nothing of it, and drops a kind it does not know', function () {
      const { socket } = makeSocket()
      const heard: GameSocketEvent[] = []
      socket.subscribe('g1', event => heard.push(event))
      last().open()
      const change = {
        type: 'change',
        gameId: 'g1',
        kind: 'recap',
        at: '2027-04-10T17:00:00.000Z',
        data: {}
      }
      last().receive({ ...change, kind: 'somethingNewer' })
      last().receive(change)
      expect(heard).deep.equals([change])
      socket.close()
    })

    it('passes on an older worker’s whole list of plays as the re-read form, with its digest', function () {
      const { socket } = makeSocket()
      const heard: GameSocketEvent[] = []
      socket.subscribe('g1', event => heard.push(event))
      last().open()
      const reread = (digest: string | null): GameSocketEvent => ({
        type: 'change',
        gameId: 'g1',
        kind: 'playEdits',
        at: '2026-09-28T00:00:00.000Z',
        data: {
          generation: -1,
          fromDigest: null,
          digest,
          namesDigest: null,
          edits: null
        }
      })
      const legacy = {
        type: 'change',
        gameId: 'g1',
        kind: 'plays',
        at: '2026-09-28T00:00:00.000Z',
        data: { plays: [{}], currentPlay: null, digest: 'd0' }
      }
      last().receive(legacy)
      // Without a digest, or with data that does not read, it still says
      // to read again.
      last().receive({ ...legacy, data: { plays: [] } })
      last().receive({ ...legacy, data: 'garbled' })
      last().receive({ ...legacy, data: { digest: 7 } })
      // A frame that is not a change, or names no game, is still dropped.
      last().receive({ ...legacy, gameId: 3 })
      last().receive({ ...legacy, at: undefined })
      expect(heard).deep.equals([
        reread('d0'),
        reread(null),
        reread(null),
        reread(null)
      ])
      socket.close()
    })

    it('keeps a game\u2019s other listener hearing when one goes, as DJ Game does when a replay of the same game closes', function () {
      const { socket } = makeSocket()
      const dj: GameSocketEvent[] = []
      const replay: GameSocketEvent[] = []
      socket.subscribe('g1', event => dj.push(event))
      const closeReplay = socket.subscribe('g1', event => replay.push(event))
      last().open()
      expect(last().sent).lengthOf(1)
      const plays = {
        type: 'change',
        gameId: 'g1',
        kind: 'playEdits',
        at: 'x',
        data: { generation: 0, fromDigest: null, digest: null, edits: null }
      }
      last().receive(plays)
      expect(dj).deep.equals([plays])
      expect(replay).deep.equals([plays])
      closeReplay()
      last().receive({ ...plays, at: 'y' })
      expect(dj).deep.equals([plays, { ...plays, at: 'y' }])
      expect(replay).deep.equals([plays])
      expect(last().sent).lengthOf(1)
      socket.close()
    })

    it('sends unsubscribe when the last listener of a game goes', function () {
      const { socket } = makeSocket()
      const heard: GameSocketEvent[] = []
      const first = socket.subscribe('g1', event => heard.push(event))
      const second = socket.subscribe('g1', () => undefined)
      last().open()
      first()
      first()
      expect(last().sent).lengthOf(1)
      second()
      expect(last().sent[1]).deep.equals({
        type: 'unsubscribe',
        gameId: 'g1',
        id: 'c2'
      })
      last().receive({
        type: 'change',
        gameId: 'g1',
        kind: 'playEdits',
        at: 'x',
        data: {}
      })
      expect(heard).deep.equals([])
      socket.close()
      second()
    })

    it('gives an error to the game it was about, or to every game', function () {
      const { socket } = makeSocket()
      const one: GameSocketEvent[] = []
      const two: GameSocketEvent[] = []
      socket.subscribe('g1', event => one.push(event))
      socket.subscribe('g2', event => two.push(event))
      last().open()
      // By the subscribe's id, as the server answers an unseen game.
      last().receive({
        type: 'error',
        id: 'c2',
        code: 'notFound',
        message: 'No such game'
      })
      last().receive({
        type: 'error',
        gameId: 'g1',
        code: 'tooMany',
        message: 'Too many'
      })
      last().receive({ type: 'error', code: 'malformed', message: 'Bad' })
      expect(one).deep.equals([
        { type: 'error', gameId: 'g1', code: 'tooMany', message: 'Too many' },
        { type: 'error', gameId: 'g1', code: 'malformed', message: 'Bad' }
      ])
      expect(two).deep.equals([
        {
          type: 'error',
          gameId: 'g2',
          code: 'notFound',
          message: 'No such game'
        },
        { type: 'error', gameId: 'g2', code: 'malformed', message: 'Bad' }
      ])
      socket.close()
    })

    it('gives the server failing (internal) to the game, and keeps going', function () {
      const { socket } = makeSocket()
      const heard: GameSocketEvent[] = []
      socket.subscribe('g1', event => heard.push(event))
      last().open()
      last().receive({
        type: 'error',
        id: 'c1',
        gameId: 'g1',
        code: 'internal',
        message: 'The server could not subscribe; try again'
      })
      last().receive({
        type: 'change',
        gameId: 'g1',
        kind: 'game',
        at: 'x',
        data: {}
      })
      expect(heard.map(event => event.type)).deep.equals(['error', 'change'])
      expect(heard[0]).deep.include({ gameId: 'g1', code: 'internal' })
      expect(socket.connected).equals(true)
      socket.close()
    })
  })

  describe('asking again after internal', function () {
    const internal = (id: string): unknown => ({
      type: 'error',
      id,
      gameId: 'g1',
      code: 'internal',
      message: 'The server could not subscribe; try again'
    })
    const subscribes = (): unknown[] =>
      last().sent.filter(
        frame => (frame as { type: string }).type === 'subscribe'
      )

    it('waits 1, 2, 4, 8 and then 15 seconds, and starts again after a success', function () {
      const { socket, timers } = makeSocket()
      const heard: GameSocketEvent[] = []
      socket.subscribe('g1', event => heard.push(event))
      last().open()
      for (let i = 1; i <= 6; i++) {
        last().receive(internal(`c${i}`))
        expect(timers.pending()).equals(1)
        timers.fire()
      }
      expect(timers.delays).deep.equals([...RESUBSCRIBE_DELAYS_MS, 15000])
      expect(RESUBSCRIBE_DELAYS_MS).deep.equals([1000, 2000, 4000, 8000, 15000])
      expect(subscribes()).deep.equals(
        [1, 2, 3, 4, 5, 6, 7].map(i => ({
          type: 'subscribe',
          gameId: 'g1',
          id: `c${i}`,
          protocol: GAME_SOCKET_PROTOCOL
        }))
      )
      last().receive({ type: 'subscribed', gameId: 'g1', id: 'c7' })
      expect(heard[heard.length - 1]).deep.equals({
        type: 'subscribed',
        gameId: 'g1'
      })
      expect(heard.filter(event => event.type === 'error').length).equals(6)
      expect(timers.pending()).equals(0)
      // A late refusal of a subscribe already answered asks nothing.
      last().receive(internal('c7'))
      expect(timers.pending()).equals(0)
      // Another game's failure starts from one second.
      socket.subscribe('g2', () => undefined)
      last().receive({ ...(internal('c8') as object), gameId: 'g2' })
      expect(timers.delays.slice(-1)).deep.equals([1000])
      socket.close()
      expect(timers.pending()).equals(0)
      expect(timers.pendingLimits()).equals(0)
    })

    it('stops asking once the game is no longer wanted', function () {
      const { socket, timers } = makeSocket()
      const stop = socket.subscribe('g1', () => undefined)
      last().open()
      last().receive(internal('c1'))
      expect(timers.pending()).equals(1)
      stop()
      expect(timers.pending()).equals(0)
      expect(timers.pendingLimits()).equals(0)
      expect(subscribes().length).equals(1)
      // Refused after it was dropped: nothing to ask again for.
      const again = socket.subscribe('g1', () => undefined)
      again()
      last().receive(internal('c3'))
      expect(timers.pending()).equals(0)
      socket.close()
    })

    it('leaves it to the reconnect when the socket drops, and to close', function () {
      const { socket, timers } = makeSocket()
      socket.subscribe('g1', () => undefined)
      last().open()
      last().receive(internal('c1'))
      last().drop()
      // Only the reconnect waits now.
      expect(timers.pending()).equals(1)
      timers.fire()
      last().open()
      expect(subscribes()).deep.equals([
        {
          type: 'subscribe',
          gameId: 'g1',
          id: 'c2',
          protocol: GAME_SOCKET_PROTOCOL
        }
      ])
      last().receive(internal('c2'))
      expect(timers.pending()).equals(1)
      socket.close()
      expect(timers.pending()).equals(0)
      expect(timers.pendingLimits()).equals(0)
    })

    it('asks once, when another subscribe for the game is already out', function () {
      const { socket, timers } = makeSocket()
      // Chat keeps the socket open while g1 has no listener.
      socket.onChat(() => undefined)
      const first = socket.subscribe('g1', () => undefined)
      last().open()
      first()
      socket.subscribe('g1', () => undefined)
      // c1 was the first subscribe, c3 the second, still unanswered.
      last().receive(internal('c1'))
      expect(timers.pending()).equals(0)
      last().receive(internal('c3'))
      expect(timers.pending()).equals(1)
      // A second refusal while waiting does not stack a second timer.
      last().receive(internal('c3'))
      expect(timers.pending()).equals(1)
      // An internal that answers no subscribe is only passed on.
      last().receive({ type: 'error', code: 'internal', message: 'x' })
      expect(timers.pending()).equals(1)
      socket.close()
    })
  })

  describe('an app older than the server reads', function () {
    const updateRequired = (id: string): Record<string, unknown> => ({
      type: 'error',
      id,
      code: 'forbidden',
      reason: 'updateRequired',
      message: 'Update TeamStation to keep following games.'
    })

    it('tells the game and onUpdateRequired once, and never asks for that game again', function () {
      const { socket, timers } = makeSocket()
      const heard: GameSocketEvent[] = []
      const other: GameSocketEvent[] = []
      let told = 0
      const stopHearing = socket.onUpdateRequired(() => {
        told++
      })
      socket.subscribe('g1', event => heard.push(event))
      socket.subscribe('g2', event => other.push(event))
      last().open()
      last().receive(updateRequired('c1'))
      // A second refusal of the same game, as a late duplicate, says nothing.
      last().receive(updateRequired('c1'))
      expect(heard).deep.equals([{ type: 'updateRequired', gameId: 'g1' }])
      expect(other).deep.equals([])
      expect(told).equals(1)
      expect(timers.pending()).equals(0)
      // A reconnect asks again only for the game that was not refused.
      last().drop()
      timers.fire()
      last().open()
      expect(last().sent).deep.equals([
        {
          type: 'subscribe',
          gameId: 'g2',
          id: 'c3',
          protocol: GAME_SOCKET_PROTOCOL
        }
      ])
      expect(heard.filter(event => event.type === 'updateRequired')).lengthOf(1)
      stopHearing()
      socket.close()
    })

    it('sends no unsubscribe for a refused game, and asks again for it once it is wanted anew', function () {
      const { socket } = makeSocket()
      const heard: GameSocketEvent[] = []
      const stop = socket.subscribe('g1', event => heard.push(event))
      const chat = socket.onChat(() => undefined)
      last().open()
      last().receive(updateRequired('c1'))
      stop()
      stop()
      expect(last().sent).lengthOf(1)
      socket.subscribe('g1', event => heard.push(event))
      expect(last().sent[1]).deep.equals({
        type: 'subscribe',
        gameId: 'g1',
        id: 'c2',
        protocol: GAME_SOCKET_PROTOCOL
      })
      last().receive(updateRequired('c2'))
      expect(heard).deep.equals([
        { type: 'updateRequired', gameId: 'g1' },
        { type: 'updateRequired', gameId: 'g1' }
      ])
      chat()
      socket.close()
    })

    it('closes the socket when the refused game was all it held', function () {
      const { socket } = makeSocket()
      const stop = socket.subscribe('g1', () => undefined)
      const socketOf = last()
      socketOf.open()
      socketOf.receive(updateRequired('c1'))
      stop()
      expect(socketOf.closedWith).equals(1000)
      expect(socketOf.sent).lengthOf(1)
    })

    it('passes on a forbidden refusal with no reason, or one it does not know, as any other error', function () {
      const { socket } = makeSocket()
      const heard: GameSocketEvent[] = []
      let told = 0
      socket.onUpdateRequired(() => {
        told++
      })
      socket.subscribe('g1', event => heard.push(event))
      last().open()
      last().receive({
        type: 'error',
        id: 'c1',
        code: 'forbidden',
        message: 'No'
      })
      socket.subscribe('g2', () => undefined)
      last().receive({
        type: 'error',
        id: 'c2',
        code: 'forbidden',
        reason: 'somethingNewer',
        message: 'Not yet'
      })
      expect(heard).deep.equals([
        { type: 'error', gameId: 'g1', code: 'forbidden', message: 'No' }
      ])
      expect(told).equals(0)
      socket.close()
    })

    it('ignores a refusal of a subscribe it did not send', function () {
      const { socket } = makeSocket()
      const heard: GameSocketEvent[] = []
      let told = 0
      socket.onUpdateRequired(() => {
        told++
      })
      socket.subscribe('g1', event => heard.push(event))
      last().open()
      last().receive(updateRequired('nobody'))
      last().receive({
        type: 'error',
        code: 'forbidden',
        reason: 'updateRequired',
        message: 'Update TeamStation to keep following games.'
      })
      expect(heard).deep.equals([])
      expect(told).equals(0)
      socket.close()
    })
  })

  describe('closing', function () {
    it('closes the socket, stops reconnecting, and refuses new subscriptions', function () {
      const { socket, timers } = makeSocket()
      socket.subscribe('g1', () => undefined)
      const open = last()
      open.open()
      socket.close()
      socket.close()
      expect(open.closedWith).equals(1000)
      expect(open.onclose).equals(null)
      expect(() => socket.subscribe('g2', () => undefined)).throws(/closed/)
      expect(timers.pending()).equals(0)
      expect(timers.pendingLimits()).equals(0)

      // Closed while waiting to reconnect.
      const waiting = makeSocket()
      waiting.socket.subscribe('g1', () => undefined)
      last().drop()
      expect(waiting.timers.pending()).equals(1)
      waiting.socket.close()
      expect(waiting.timers.pending()).equals(0)
      expect(waiting.timers.pendingLimits()).equals(0)
    })
  })

  describe('screen scopes', function () {
    it('connects on the first scope, and subscribes it once open', function () {
      const { socket } = makeSocket({ token: 'tok_phone' })
      const heard: ScreenScopeEvent[] = []
      socket.subscribeScope({ scope: 'home' }, event => heard.push(event))
      expect(FakeSocket.made).lengthOf(1)
      expect(last().options).deep.equals({
        headers: { Authorization: 'Bearer tok_phone' }
      })
      last().open()
      expect(last().sent).deep.equals([
        {
          type: 'subscribe',
          scope: 'home',
          id: 'c1',
          protocol: GAME_SOCKET_PROTOCOL
        }
      ])
      last().receive({
        type: 'subscribed',
        scope: 'home',
        id: 'c1'
      })
      expect(heard).deep.equals([{ type: 'subscribed' }])
      socket.close()
    })

    it('names the game of an event scope, and hears only that game', function () {
      const { socket } = makeSocket()
      const heard: ScreenScopeEvent[] = []
      last()
      socket.subscribeScope({ scope: 'event', gameId: 'g1' }, event =>
        heard.push(event)
      )
      last().open()
      expect(last().sent).deep.equals([
        {
          type: 'subscribe',
          scope: 'event',
          gameId: 'g1',
          id: 'c1',
          protocol: GAME_SOCKET_PROTOCOL
        }
      ])
      last().receive({
        type: 'changed',
        scope: 'event',
        gameId: 'g2'
      })
      last().receive({ type: 'changed', scope: 'home' })
      last().receive({ type: 'changed', scope: 'event' })
      last().receive({ type: 'changed', scope: 'nowhere' })
      last().receive({
        type: 'changed',
        scope: 'event',
        gameId: 'g1'
      })
      // A post's own notice says so, for the game's screen to let it pass.
      last().receive({
        type: 'changed',
        scope: 'event',
        gameId: 'g1',
        byPost: true
      })
      last().receive({
        type: 'changed',
        scope: 'event',
        gameId: 'g1',
        byPost: false
      })
      expect(heard).deep.equals([
        { type: 'changed', gameId: 'g1' },
        { type: 'changed', gameId: 'g1', byPost: true },
        { type: 'changed', gameId: 'g1' }
      ])
      socket.close()
    })

    it('keeps its answers away from game listeners, and game frames away from it (Scope frame, Game frames)', function () {
      const { socket } = makeSocket()
      const scope: ScreenScopeEvent[] = []
      const game: GameSocketEvent[] = []
      socket.subscribe('g1', event => game.push(event))
      socket.subscribeScope({ scope: 'event', gameId: 'g1' }, event =>
        scope.push(event)
      )
      last().open()
      expect(last().sent).deep.equals([
        {
          type: 'subscribe',
          gameId: 'g1',
          id: 'c1',
          protocol: GAME_SOCKET_PROTOCOL
        },
        {
          type: 'subscribe',
          scope: 'event',
          gameId: 'g1',
          id: 'c2',
          protocol: GAME_SOCKET_PROTOCOL
        }
      ])
      // The event scope refused: its error has no game, and still reaches
      // only the scope.
      last().receive({
        type: 'error',
        id: 'c2',
        code: 'notFound',
        message: 'No such game'
      })
      const change = {
        type: 'change',
        gameId: 'g1',
        kind: 'playEdits',
        at: '2026-10-21T00:00:00.000Z',
        data: {
          generation: 0,
          fromDigest: 'd0',
          digest: 'd1',
          edits: [],
          currentPlay: null
        }
      }
      last().receive(change)
      last().receive({ type: 'subscribed', gameId: 'g1', id: 'c1' })
      expect(scope).deep.equals([
        { type: 'error', code: 'notFound', message: 'No such game' }
      ])
      expect(game).deep.equals([change, { type: 'subscribed', gameId: 'g1' }])
      // An answer that does not read is nobody's.
      socket.subscribeScope({ scope: 'home' }, event => scope.push(event))
      last().receive({ type: 'error', id: 'c3' })
      last().receive({ type: 'unsubscribed', scope: 'home', id: 'c3' })
      expect(scope).lengthOf(1)
      expect(game).lengthOf(2)
      socket.close()
    })

    it('replaces the scope it holds, and drops the old one’s answers (Replaced scope)', function () {
      const { socket } = makeSocket()
      const home: ScreenScopeEvent[] = []
      const schedule: ScreenScopeEvent[] = []
      const leaveHome = socket.subscribeScope({ scope: 'home' }, event =>
        home.push(event)
      )
      last().open()
      const leaveSchedule = socket.subscribeScope(
        { scope: 'schedule' },
        event => schedule.push(event)
      )
      last().receive({
        type: 'subscribed',
        scope: 'home',
        id: 'c1'
      })
      last().receive({ type: 'changed', scope: 'home' })
      leaveHome()
      expect(last().sent).deep.equals([
        {
          type: 'subscribe',
          scope: 'home',
          id: 'c1',
          protocol: GAME_SOCKET_PROTOCOL
        },
        {
          type: 'subscribe',
          scope: 'schedule',
          id: 'c2',
          protocol: GAME_SOCKET_PROTOCOL
        }
      ])
      expect(home).deep.equals([])
      expect(schedule).deep.equals([])
      last().receive({
        type: 'subscribed',
        scope: 'schedule',
        id: 'c2'
      })
      expect(schedule).deep.equals([{ type: 'subscribed' }])
      leaveSchedule()
      leaveSchedule()
      expect(last().sent.slice(2)).deep.equals([
        { type: 'unsubscribe', scope: 'schedule', id: 'c3' }
      ])
      last().receive({ type: 'unsubscribed', scope: 'schedule', id: 'c3' })
      last().receive({ type: 'changed', scope: 'schedule' })
      expect(schedule).lengthOf(1)
      // Let go before it opened, nothing is sent.
      const quiet = makeSocket()
      quiet.socket.subscribeScope({ scope: 'home' }, () => undefined)()
      last().open()
      expect(last().sent).deep.equals([])
      quiet.socket.close()
      socket.close()
    })

    it('asks again and waits for a new ack after a server resync or a reconnect (Reconnect)', function () {
      const { socket, timers } = makeSocket()
      const heard: ScreenScopeEvent[] = []
      socket.subscribeScope({ scope: 'schedule' }, event => heard.push(event))
      last().open()
      last().receive({
        type: 'subscribed',
        scope: 'schedule',
        id: 'c1'
      })
      last().receive({ type: 'resync' })
      expect(last().sent[1]).deep.equals({
        type: 'subscribe',
        scope: 'schedule',
        id: 'c2',
        protocol: GAME_SOCKET_PROTOCOL
      })
      // The old subscribe's answer no longer counts.
      last().receive({
        type: 'subscribed',
        scope: 'schedule',
        id: 'c1'
      })
      last().receive({
        type: 'subscribed',
        scope: 'schedule',
        id: 'c2'
      })
      expect(heard).deep.equals([
        { type: 'subscribed' },
        { type: 'resync' },
        { type: 'subscribed' }
      ])
      // A dropped socket voids the ack, says it is down, and the reconnect
      // asks again.
      last().drop(1006)
      expect(heard.slice(-2)).deep.equals([
        { type: 'resync' },
        { type: 'unreachable', outage: 1 }
      ])
      expect(timers.delays).deep.equals([1000])
      timers.fire()
      last().open()
      expect(last().sent).deep.equals([
        {
          type: 'subscribe',
          scope: 'schedule',
          id: 'c3',
          protocol: GAME_SOCKET_PROTOCOL
        }
      ])
      last().receive({
        type: 'subscribed',
        scope: 'schedule',
        id: 'c3'
      })
      expect(heard.at(-1)).deep.equals({ type: 'subscribed' })
      expect(heard).lengthOf(6)
      // A resync with nothing held, or after the scope stopped, asks nothing.
      const idle = makeSocket()
      idle.socket.subscribe('g1', () => undefined)
      last().open()
      last().receive({ type: 'resync' })
      expect(last().sent).lengthOf(1)
      idle.socket.close()
      socket.close()
    })

    it('retries a close before open on the existing delays, even with 1008 (Reconnect)', function () {
      const { socket, timers } = makeSocket()
      const heard: ScreenScopeEvent[] = []
      socket.subscribeScope({ scope: 'home' }, event => heard.push(event))
      last().drop(1008)
      timers.fire()
      last().drop()
      timers.fire()
      expect(timers.delays).deep.equals([1000, 2000])
      // Each failed connect says the socket is down: the screen reads at
      // once, and both retries are the same outage.
      expect(heard).deep.equals([
        { type: 'unreachable', outage: 1 },
        { type: 'unreachable', outage: 1 }
      ])
      // A screen arriving while it waits to retry hears so at once too, and
      // one on a first connect on its way does not.
      const later: ScreenScopeEvent[] = []
      socket.subscribeScope({ scope: 'schedule' }, event => later.push(event))
      expect(later).deep.equals([{ type: 'unreachable', outage: 1 }])
      const retrying = last()
      const first = makeSocket()
      const fresh: ScreenScopeEvent[] = []
      first.socket.subscribeScope({ scope: 'home' }, event => fresh.push(event))
      expect(fresh).deep.equals([])
      first.socket.close()
      retrying.open()
      expect(retrying.sent).deep.equals([
        {
          type: 'subscribe',
          scope: 'schedule',
          id: 'c1',
          protocol: GAME_SOCKET_PROTOCOL
        }
      ])
      socket.close()
    })

    it('stops after a 1008 once open, until the token changes (Reconnect)', function () {
      const { socket, timers } = makeSocket({ token: 'tok_old' })
      const heard: ScreenScopeEvent[] = []
      socket.subscribeScope({ scope: 'home' }, event => heard.push(event))
      last().open()
      last().drop(1008)
      expect(heard).deep.equals([{ type: 'stopped' }])
      expect(timers.pending()).equals(0)
      // A new screen while stopped hears so at once, and nothing connects.
      socket.subscribeScope({ scope: 'schedule' }, event => heard.push(event))
      expect(heard.at(-1)).deep.equals({ type: 'stopped' })
      expect(FakeSocket.made).lengthOf(1)
      socket.setToken('tok_old')
      expect(FakeSocket.made).lengthOf(1)
      socket.setToken('tok_new')
      expect(FakeSocket.made).lengthOf(2)
      expect(last().options).deep.equals({
        headers: { Authorization: 'Bearer tok_new' }
      })
      last().open()
      expect(last().sent).deep.equals([
        {
          type: 'subscribe',
          scope: 'schedule',
          id: 'c2',
          protocol: GAME_SOCKET_PROTOCOL
        }
      ])
      socket.close()
    })

    it('reconnects at once on reconnect(), subscribing its games again, and not when idle or closed', function () {
      const { socket } = makeSocket()
      socket.reconnect()
      expect(FakeSocket.made).lengthOf(0)
      const stop = socket.onChat(() => undefined)
      socket.subscribe('g1', () => undefined)
      expect(FakeSocket.made).lengthOf(1)
      last().open()
      socket.reconnect()
      expect(FakeSocket.made).lengthOf(2)
      last().open()
      expect(last().sent).deep.equals([
        {
          type: 'subscribe',
          gameId: 'g1',
          id: 'c2',
          protocol: GAME_SOCKET_PROTOCOL
        }
      ])
      stop()
      socket.close()
      socket.reconnect()
      expect(FakeSocket.made).lengthOf(2)
    })

    it('keeps game subscriptions retrying after a 1008, without the scope', function () {
      const { socket, timers } = makeSocket()
      const heard: ScreenScopeEvent[] = []
      socket.subscribe('g1', () => undefined)
      socket.subscribeScope({ scope: 'home' }, event => heard.push(event))
      last().open()
      last().drop(1008)
      expect(heard).deep.equals([{ type: 'stopped' }])
      expect(timers.delays).deep.equals([1000])
      timers.fire()
      last().open()
      expect(last().sent).deep.equals([
        {
          type: 'subscribe',
          gameId: 'g1',
          id: 'c3',
          protocol: GAME_SOCKET_PROTOCOL
        }
      ])
      // The new token reconnects at once and asks for both.
      socket.setToken('tok_new')
      last().open()
      expect(last().sent).deep.equals([
        {
          type: 'subscribe',
          gameId: 'g1',
          id: 'c4',
          protocol: GAME_SOCKET_PROTOCOL
        },
        {
          type: 'subscribe',
          scope: 'home',
          id: 'c5',
          protocol: GAME_SOCKET_PROTOCOL
        }
      ])
      socket.close()
    })

    it('stops on a 401 from REST, and closes a socket that only held the scope (Reconnect)', function () {
      const { socket, timers } = makeSocket()
      const heard: ScreenScopeEvent[] = []
      socket.subscribeScope({ scope: 'home' }, event => heard.push(event))
      const first = last()
      first.open()
      first.receive({
        type: 'subscribed',
        scope: 'home',
        id: 'c1'
      })
      socket.authFailed()
      socket.authFailed()
      expect(first.sent.at(-1)).deep.equals({
        type: 'unsubscribe',
        scope: 'home',
        id: 'c2'
      })
      expect(first.closedWith).equals(1000)
      expect(socket.connected).equals(false)
      expect(timers.pending()).equals(0)
      expect(heard).deep.equals([{ type: 'subscribed' }, { type: 'stopped' }])
      // While waiting to reconnect, a 401 cancels the wait.
      const waiting = makeSocket()
      waiting.socket.subscribeScope({ scope: 'home' }, () => undefined)
      last().drop()
      expect(waiting.timers.pending()).equals(1)
      waiting.socket.authFailed()
      expect(waiting.timers.pending()).equals(0)
      // A token given before anything connects waits for a subscribe.
      waiting.socket.close()
      const fresh = makeSocket()
      fresh.socket.setToken('tok_later')
      expect(FakeSocket.made).lengthOf(0)
      fresh.socket.subscribeScope({ scope: 'home' }, () => undefined)
      expect(last().options).deep.equals({
        headers: { Authorization: 'Bearer tok_later' }
      })
      fresh.socket.close()
      fresh.socket.authFailed()
      fresh.socket.setToken('tok_after')
      expect(() =>
        fresh.socket.subscribeScope({ scope: 'home' }, () => undefined)
      ).throws(/closed/)
      socket.close()
    })

    it('tells onUpdateRequired of a scope refused as too old, and asks for no scope again', function () {
      const { socket, timers } = makeSocket()
      let told = 0
      socket.onUpdateRequired(() => {
        told++
      })
      const heard: ScreenScopeEvent[] = []
      socket.subscribe('g1', () => undefined)
      socket.subscribeScope({ scope: 'home' }, event => heard.push(event))
      last().open()
      expect(last().sent[1]).deep.equals({
        type: 'subscribe',
        scope: 'home',
        id: 'c2',
        protocol: GAME_SOCKET_PROTOCOL
      })
      last().receive({
        type: 'error',
        id: 'c2',
        code: 'forbidden',
        reason: 'updateRequired',
        message: 'Update TeamStation to keep following games.'
      })
      expect(told).equals(1)
      expect(heard).deep.equals([
        {
          type: 'error',
          code: 'forbidden',
          message: 'Update TeamStation to keep following games.'
        }
      ])
      // A screen after it hears so at once, and nothing is sent for it.
      socket.subscribeScope({ scope: 'schedule' }, event => heard.push(event))
      expect(heard.at(-1)).deep.equals({
        type: 'error',
        code: 'forbidden',
        message: 'Update TeamStation to keep following this screen.'
      })
      expect(last().sent).lengthOf(2)
      // A reconnect asks for the game again, and for no scope.
      last().drop(1006)
      expect(heard).lengthOf(2)
      timers.fire()
      last().open()
      expect(last().sent).deep.equals([
        {
          type: 'subscribe',
          gameId: 'g1',
          id: 'c3',
          protocol: GAME_SOCKET_PROTOCOL
        }
      ])
      expect(told).equals(1)
      socket.close()

      // A socket that held only the refused scope closes.
      const lone = makeSocket()
      lone.socket.subscribeScope({ scope: 'home' }, () => undefined)
      const only = last()
      only.open()
      only.receive({
        type: 'error',
        id: 'c1',
        code: 'forbidden',
        reason: 'updateRequired',
        message: 'Update TeamStation to keep following games.'
      })
      expect(only.closedWith).equals(1000)
      expect(lone.socket.connected).equals(false)
      lone.socket.close()
    })

    it('passes on the one game a home notice names, and whether a post made it', function () {
      const { socket } = makeSocket()
      const heard: ScreenScopeEvent[] = []
      socket.subscribeScope({ scope: 'home' }, event => heard.push(event))
      last().open()
      last().receive({
        type: 'changed',
        scope: 'home',
        gameId: 'g1'
      })
      last().receive({ type: 'changed', scope: 'home' })
      last().receive({
        type: 'changed',
        scope: 'home',
        gameId: 'g1',
        byPost: true
      })
      expect(heard).deep.equals([
        { type: 'changed', gameId: 'g1' },
        { type: 'changed' },
        { type: 'changed', gameId: 'g1', byPost: true }
      ])
      socket.close()
    })

    it('passes on that a division notice is of its games alone', function () {
      const { socket } = makeSocket()
      const heard: ScreenScopeEvent[] = []
      socket.subscribeScope(
        { scope: 'group', kind: 'division', id: 'd1' },
        event => heard.push(event)
      )
      last().open()
      const frame = { type: 'changed', scope: 'group', groupId: 'd1' }
      last().receive({ ...frame, ofGames: true })
      last().receive(frame)
      expect(heard).deep.equals([
        { type: 'changed', ofGames: true },
        { type: 'changed' }
      ])
      socket.close()
    })

    it('keeps a socket with games open on a 401, and lets the scope go on close', function () {
      const { socket } = makeSocket()
      const heard: ScreenScopeEvent[] = []
      socket.subscribe('g1', () => undefined)
      socket.subscribeScope({ scope: 'home' }, event => heard.push(event))
      socket.authFailed()
      expect(heard).deep.equals([{ type: 'stopped' }])
      last().open()
      expect(last().sent).deep.equals([
        {
          type: 'subscribe',
          gameId: 'g1',
          id: 'c1',
          protocol: GAME_SOCKET_PROTOCOL
        }
      ])
      expect(socket.connected).equals(true)
      socket.close()
      last().receive({ type: 'changed', scope: 'home' })
      expect(heard).lengthOf(1)
    })
  })
})

/** U9: chat on the same socket, against a fake WebSocket. */
describe('GameSocket chat (U9)', function () {
  const hint = {
    type: 'chat',
    conversationId: 'cnv_1',
    kind: 'message',
    seq: 4,
    at: '2027-04-10T12:00:00.000Z'
  }

  it('opens the socket with no game subscribed, and closes it when the last listener of either kind goes', function () {
    const { socket } = makeSocket({ token: 'tok_phone' })
    expect(FakeSocket.made).lengthOf(0)
    const statuses: boolean[] = []
    socket.onStatus(connected => statuses.push(connected))
    const stopChat = socket.onChat(() => undefined)
    expect(FakeSocket.made).lengthOf(1)
    expect(last().options).deep.equals({
      headers: { Authorization: 'Bearer tok_phone' }
    })
    last().open()
    expect(socket.connected).equals(true)
    // A game too, then the chat listener goes: still open for the game.
    const stopGame = socket.subscribe('g1', () => undefined)
    const second = socket.onChat(() => undefined)
    stopChat()
    stopChat()
    second()
    expect(last().closedWith).equals(undefined)
    expect(socket.connected).equals(true)
    // The game goes last: it is unsubscribed, then the socket closes.
    stopGame()
    expect(last().sent.slice(-1)).deep.equals([
      { type: 'unsubscribe', gameId: 'g1', id: 'c2' }
    ])
    expect(last().closedWith).equals(1000)
    expect(last().onmessage).equals(null)
    expect(socket.connected).equals(false)
    expect(statuses).deep.equals([true, false])
    // A new listener opens a new socket, with nothing to resync.
    const heard: ChatSocketEvent[] = []
    const again = socket.onChat(event => heard.push(event))
    expect(FakeSocket.made).lengthOf(2)
    last().open()
    expect(heard).deep.equals([])
    again()
    socket.close()
  })

  it('stops waiting to reconnect when the last listener goes', function () {
    const { socket, timers } = makeSocket()
    const stop = socket.onChat(() => undefined)
    last().drop()
    expect(timers.pending()).equals(1)
    stop()
    expect(timers.pending()).equals(0)
    expect(timers.pendingLimits()).equals(0)
    // Nobody missed anything, so the next connection does not resync.
    const heard: ChatSocketEvent[] = []
    socket.onChat(event => heard.push(event))
    expect(FakeSocket.made).lengthOf(2)
    last().open()
    expect(heard).deep.equals([])
    socket.close()
  })

  it('hands chat frames to chat listeners only, and game frames to games only', function () {
    const { socket } = makeSocket()
    const chat: ChatSocketEvent[] = []
    const game: GameSocketEvent[] = []
    socket.onChat(event => chat.push(event))
    socket.subscribe('g1', event => game.push(event))
    last().open()
    const { seq: _seq, ...noSeq } = hint
    const frames = [
      hint,
      { ...noSeq, kind: 'members' },
      { type: 'chatUser', kind: 'devices' },
      {
        type: 'chatTyping',
        conversationId: 'cnv_1',
        userId: userIdOfValue((1n << 127n) + 7n)
      },
      { type: 'resync' }
    ]
    for (const frame of frames) last().receive(frame)
    // Frames that do not read reach nobody.
    last().receive({ ...hint, kind: 'weather' })
    last().receive({ ...hint, seq: 'four' })
    last().receive({ type: 'chatUser', kind: 'everything' })
    last().receive({ type: 'chatTyping', conversationId: 'cnv_1' })
    last().receive({ type: 'chatTyping', conversationId: 'cnv_1', userId: 7 })
    last().receive({ type: 'chatTyping', conversationId: 'cnv_1', userId: '7' })
    last().receive({ type: 'typed', conversationId: 'cnv_1', id: 'c9' })
    last().receive({ type: 'typed', conversationId: 'cnv_1' })
    expect(chat).deep.equals(frames)
    expect(Object.keys(chat[1])).not.include('seq')
    expect(game).deep.equals([])
    const change = {
      type: 'change',
      gameId: 'g1',
      kind: 'game',
      at: 'x',
      data: {}
    }
    last().receive(change)
    expect(game).deep.equals([change])
    expect(chat).lengthOf(frames.length)
    socket.close()
  })

  it('tells chat listeners to resync after a reconnect, and not on the first connection', function () {
    const { socket, timers } = makeSocket()
    const heard: ChatSocketEvent[] = []
    const games: GameSocketEvent[] = []
    socket.onChat(event => heard.push(event))
    socket.subscribe('g1', event => games.push(event))
    last().open()
    expect(heard).deep.equals([])
    last().drop()
    timers.fire()
    last().open()
    expect(heard).deep.equals([{ type: 'resync' }])
    expect(games).deep.equals([{ type: 'resync', gameId: 'g1' }])
    socket.close()
  })

  it('sends typing only while open, at most once every three seconds', function () {
    let now = 50_000
    const { socket } = makeSocket({ now: () => now })
    const heard: ChatSocketEvent[] = []
    socket.onChat(event => heard.push(event))
    expect(socket.sendTyping('cnv_1')).equals(false)
    last().open()
    expect(TYPING_INTERVAL_MS).equals(3000)
    expect(socket.sendTyping('cnv_1')).equals(true)
    now += TYPING_INTERVAL_MS - 1
    expect(socket.sendTyping('cnv_2')).equals(false)
    now += 1
    expect(socket.sendTyping('cnv_2')).equals(true)
    expect(last().sent).deep.equals([
      { type: 'typing', conversationId: 'cnv_1', id: 'c1' },
      { type: 'typing', conversationId: 'cnv_2', id: 'c2' }
    ])
    last().receive({ type: 'typed', conversationId: 'cnv_1', id: 'c1' })
    expect(heard).deep.equals([])
    socket.close()
    expect(socket.sendTyping('cnv_1')).equals(false)
    expect(() => socket.onChat(() => undefined)).throws(/closed/)
  })

  it('gives a refused typing hint to chat listeners, never to every game', function () {
    let now = 0
    const { socket } = makeSocket({ now: () => now })
    const chat: ChatSocketEvent[] = []
    const game: GameSocketEvent[] = []
    socket.onChat(event => chat.push(event))
    socket.subscribe('g1', event => game.push(event))
    last().open()
    socket.sendTyping('cnv_1')
    // By its id alone.
    last().receive({
      type: 'error',
      id: 'c2',
      code: 'forbidden',
      message: 'Only those who may post here may type'
    })
    // By the conversation it names.
    last().receive({
      type: 'error',
      conversationId: 'cnv_2',
      code: 'notFound',
      message: 'No such conversation'
    })
    // The id has been answered: a repeat is anybody's error, as before.
    last().receive({ type: 'error', id: 'c2', code: 'tooMany', message: 'x' })
    expect(chat).deep.equals([
      {
        type: 'error',
        conversationId: 'cnv_1',
        code: 'forbidden',
        message: 'Only those who may post here may type'
      },
      {
        type: 'error',
        conversationId: 'cnv_2',
        code: 'notFound',
        message: 'No such conversation'
      }
    ])
    expect(game).deep.equals([
      { type: 'error', gameId: 'g1', code: 'tooMany', message: 'x' }
    ])
    now += TYPING_INTERVAL_MS
    socket.close()
  })

  it('throws for a relative base with no page before listening', function () {
    const socket = new GameSocket({
      baseUrl: '/api/v1',
      pageHref: undefined,
      WebSocketImpl: FakeSocket
    })
    expect(() => socket.onChat(() => undefined)).throws(/relative/)
  })
})

describe('GameSocket user topics, outages and team and group scopes', function () {
  it('subscribes a topic once however many listen, keeps the socket open for it, and asks again on each connection', function () {
    const { socket, timers } = makeSocket({ token: 'tok' })
    const a: UserTopicEvent[] = []
    const b: UserTopicEvent[] = []
    const stopA = socket.onUserChanged('badge', event => a.push(event))
    const stopB = socket.onUserChanged('badge', event => b.push(event))
    last().open()
    expect(last().sent).deep.equals([
      {
        type: 'subscribe',
        topic: 'badge',
        id: 'c1',
        protocol: GAME_SOCKET_PROTOCOL
      }
    ])
    last().receive({ type: 'subscribed', topic: 'badge', id: 'c1' })
    expect(a).deep.equals([{ type: 'subscribed', afterGap: false }])
    last().receive({ type: 'userChanged', topic: 'badge' })
    last().receive({ type: 'userChanged', topic: 'tess' })
    last().receive({ type: 'userResync', topics: ['badge', 'mystery'] })
    expect(b.slice(1)).deep.equals([{ type: 'changed' }, { type: 'resync' }])
    // Lost: every retry is the same outage, and the next connection asks
    // again and says notices may have been missed.
    last().drop(1006)
    timers.fire()
    last().drop(1006)
    expect(a.filter(event => event.type === 'unreachable')).deep.equals([
      { type: 'unreachable', outage: 1 },
      { type: 'unreachable', outage: 1 }
    ])
    expect(socket.outage).equals(1)
    timers.fire()
    last().open()
    expect(last().sent).deep.equals([
      {
        type: 'subscribe',
        topic: 'badge',
        id: 'c2',
        protocol: GAME_SOCKET_PROTOCOL
      }
    ])
    last().receive({ type: 'subscribed', topic: 'badge', id: 'c2' })
    expect(a.at(-1)).deep.equals({ type: 'subscribed', afterGap: true })
    // A later outage is another.
    last().drop(1006)
    expect(a.at(-1)).deep.equals({ type: 'unreachable', outage: 2 })
    timers.fire()
    last().open()
    last().receive({ type: 'subscribed', topic: 'badge', id: 'c3' })
    stopA()
    expect(last().closedWith).equals(undefined)
    stopB()
    expect(last().sent.at(-1)).deep.include({
      type: 'unsubscribe',
      topic: 'badge'
    })
    expect(last().closedWith, 'nothing left holds it').equals(1000)
    socket.close()
  })

  it('lets go of a topic released while its subscribe was unanswered, once the server holds it', function () {
    const { socket } = makeSocket({ token: 'tok' })
    // The bell keeps the socket open.
    const stopBell = socket.onUserChanged('badge', () => undefined)
    last().open()
    const stopSet = socket.onUserChanged('offlineSet', () => undefined)
    const asked = last().sent.find(
      frame => (frame as { topic?: string }).topic === 'offlineSet'
    ) as { id: string }
    stopSet()
    expect(
      last().sent.filter(
        frame => (frame as { type?: string }).type === 'unsubscribe'
      ),
      'nothing to let go of yet'
    ).deep.equals([])
    last().receive({ type: 'subscribed', topic: 'offlineSet', id: asked.id })
    expect(last().sent.at(-1)).deep.include({
      type: 'unsubscribe',
      topic: 'offlineSet'
    })
    stopBell()
    socket.close()
  })

  it('hears an older server refuse topics as unsupported, and asks again on each connection, which a newer one holds', function () {
    const { socket, timers } = makeSocket({ token: 'tok' })
    const heard: UserTopicEvent[] = []
    socket.onUserChanged('offlineSet', event => heard.push(event))
    last().open()
    last().receive({
      type: 'error',
      id: 'c1',
      code: 'malformed',
      message: 'Every frame is a JSON object with a type'
    })
    expect(heard).deep.equals([{ type: 'unsupported' }])
    const late: UserTopicEvent[] = []
    socket.onUserChanged('offlineSet', event => late.push(event))
    expect(late).deep.equals([{ type: 'unsupported' }])
    // Another older worker refuses it again.
    last().drop(1006)
    timers.fire()
    last().open()
    const again = last().sent.find(
      frame => (frame as { type?: string }).type === 'subscribe'
    ) as { id: string; topic: string } | undefined
    expect(again?.topic, 'asked again').equals('offlineSet')
    last().receive({
      type: 'error',
      id: again!.id,
      code: 'malformed',
      message: 'Every frame is a JSON object with a type'
    })
    expect(heard.filter(event => event.type === 'unsupported')).length(2)
    // A rolling deploy reaches a newer worker: the topic is held.
    last().drop(1006)
    timers.fire()
    last().open()
    const newer = last().sent.find(
      frame => (frame as { type?: string }).type === 'subscribe'
    ) as { id: string; topic: string } | undefined
    expect(newer?.topic).equals('offlineSet')
    last().receive({ type: 'subscribed', topic: 'offlineSet', id: newer!.id })
    expect(heard.at(-1)).deep.include({ type: 'subscribed' })
    last().receive({ type: 'userChanged', topic: 'offlineSet' })
    expect(heard.at(-1)).deep.equals({ type: 'changed' })
    // Its own failure is asked again on the next connection.
    const other = makeSocket({ token: 'tok' })
    const failed: UserTopicEvent[] = []
    other.socket.onUserChanged('tess', event => failed.push(event))
    last().open()
    last().receive({ type: 'error', id: 'c1', code: 'internal', message: 'x' })
    expect(failed).deep.equals([])
    other.socket.close()
    socket.close()
  })

  it('holds a team or a group scope and hears only its own notices', function () {
    const { socket } = makeSocket()
    const heard: ScreenScopeEvent[] = []
    socket.subscribeScope({ scope: 'team', teamId: 't1' }, event =>
      heard.push(event)
    )
    last().open()
    expect(last().sent).deep.equals([
      {
        type: 'subscribe',
        scope: 'team',
        teamId: 't1',
        id: 'c1',
        protocol: GAME_SOCKET_PROTOCOL
      }
    ])
    last().receive({ type: 'subscribed', scope: 'team', id: 'c1' })
    last().receive({ type: 'changed', scope: 'team', teamId: 't2' })
    last().receive({
      type: 'changed',
      scope: 'team',
      teamId: 't1',
      gameId: 'g1'
    })
    expect(heard).deep.equals([
      { type: 'subscribed' },
      { type: 'changed', gameId: 'g1' }
    ])
    const group: ScreenScopeEvent[] = []
    socket.subscribeScope({ scope: 'group', kind: 'league', id: 'l1' }, event =>
      group.push(event)
    )
    expect(last().sent.at(-1)).deep.equals({
      type: 'subscribe',
      scope: 'group',
      kind: 'league',
      groupId: 'l1',
      id: 'c2',
      protocol: GAME_SOCKET_PROTOCOL
    })
    last().receive({ type: 'subscribed', scope: 'group', id: 'c2' })
    last().receive({ type: 'changed', scope: 'group', groupId: 'l2' })
    last().receive({ type: 'changed', scope: 'group', groupId: 'l1' })
    expect(group).deep.equals([{ type: 'subscribed' }, { type: 'changed' }])
    socket.close()
  })

  it('passes a game its roster and default lineup changes', function () {
    const { socket } = makeSocket()
    const heard: GameSocketEvent[] = []
    socket.subscribe('g1', event => heard.push(event))
    last().open()
    const at = new Date(0).toISOString()
    last().receive({
      type: 'change',
      gameId: 'g1',
      kind: 'roster',
      at,
      data: { teamId: 't1' }
    })
    last().receive({
      type: 'change',
      gameId: 'g1',
      kind: 'defaultLineup',
      at,
      data: { teamId: 't2' }
    })
    expect(heard.map(event => (event as { kind?: string }).kind)).deep.equals([
      'roster',
      'defaultLineup'
    ])
    socket.close()
  })
})
