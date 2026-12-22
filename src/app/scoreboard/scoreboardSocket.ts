import {
  asScoreboardState,
  type ScoreboardState
} from '../../common/scoreboard'

/**
 * A scoreboard socket that keeps coming back.
 *
 * A board on a ball field loses its signal as a matter of course, and the
 * server restarts on every deploy. Every close is therefore followed by
 * another try 3 s later, except the closes that say trying again cannot
 * help: the board has closed (4404) or, for the dashboard, the caller is
 * signed out (4401) or does not run the game (4403).
 */
export const RECONNECT_MS = 3000

/** The one member of a WebSocket each client needs, so a test can fake it. */
export interface SocketLike {
  onopen: ((event: unknown) => void) | null
  onmessage: ((event: { data: unknown }) => void) | null
  onclose: ((event: { code: number }) => void) | null
  onerror: ((event: unknown) => void) | null
  readyState: number
  send: (data: string) => void
  close: (code?: number) => void
}
/**
 * A WebSocket's constructor. The third argument is React Native's, which
 * sends headers on the handshake; a browser takes two and ignores it.
 */
export type SocketConstructor = new (
  url: string,
  protocols?: string | string[],
  options?: { headers: Record<string, string> }
) => SocketLike

/** Runs `run` after `ms`, and returns how to call that off. */
export type Schedule = (run: () => void, ms: number) => () => void

export const realSchedule: Schedule = (run, ms) => {
  const timer = setTimeout(run, ms)
  return () => {
    clearTimeout(timer)
  }
}

function realSocket(): SocketConstructor {
  return globalThis.WebSocket as unknown as SocketConstructor
}

const OPEN = 1

/**
 * How a caller looks after its socket, where a try every `RECONNECT_MS` and
 * nothing sent will not do: a TV, which is left on for a whole game with
 * nobody to reload it.
 */
export interface SocketUpkeep {
  /**
   * How long to wait before the next try, after `tries` of them since a
   * socket last stayed open for `steadyMs`. Opening alone counts for nothing:
   * a server without its Redis accepts every try, and then closes it.
   */
  retryMs: (tries: number) => number
  steadyMs: number
  /**
   * How often `ALIVE` is sent over an open socket. A connection that a router
   * has forgotten is closed by nobody, and a client that only listens never
   * learns of it. One that sends gets a reset, or no answer at all, and
   * either way its system closes the socket.
   */
  aliveMs: number
}

/** The server ignores whatever a viewer's socket sends. */
export const ALIVE = '{"type":"alive"}'

export interface ReconnectingSocket {
  /** Sends now when the socket is open; reports whether it went. */
  send: (data: string) => boolean
  /** Closes for good: no more tries, no more callbacks. */
  close: () => void
}

/**
 * Opens `url` and reopens it 3 s after any close whose code is not in
 * `stopOn`, or when `upkeep` says. A socket that could not even be constructed
 * counts as a close.
 */
export function openReconnecting(options: {
  url: string
  stopOn: readonly number[]
  onOpen?: () => void
  /**
   * Every close of an open or opening socket, before it is tried again or
   * stopped: how a caller that polls while it has no socket knows it has
   * none.
   */
  onClose?: (code: number) => void
  onMessage: (data: unknown) => void
  onStop: (code: number) => void
  /**
   * The session, sent as `Authorization` on the handshake. A phone has no
   * cookie jar, so this is how it is signed in; a browser sends its cookie
   * by itself and ignores the header.
   */
  token?: string
  upkeep?: SocketUpkeep
  WebSocketImpl?: SocketConstructor
  schedule?: Schedule
}): ReconnectingSocket {
  const Impl = options.WebSocketImpl ?? realSocket()
  const schedule = options.schedule ?? realSchedule
  const { upkeep } = options
  let socket: SocketLike | undefined
  let cancel: (() => void) | undefined
  let done = false
  let tries = 0
  let steady: (() => void) | undefined
  let beat: (() => void) | undefined

  const retry = (): void => {
    cancel = schedule(
      () => {
        cancel = undefined
        connect()
      },
      upkeep == null ? RECONNECT_MS : upkeep.retryMs(tries++)
    )
  }
  const lookAfter = (held: SocketLike, by: SocketUpkeep): void => {
    steady = schedule(() => {
      tries = 0
    }, by.steadyMs)
    const beatLater = (): void => {
      beat = schedule(() => {
        beatLater()
        if (held.readyState === OPEN) held.send(ALIVE)
      }, by.aliveMs)
    }
    beatLater()
  }
  const letBe = (): void => {
    steady?.()
    beat?.()
    steady = undefined
    beat = undefined
  }
  const connect = (): void => {
    if (done) return
    let next: SocketLike
    try {
      next =
        options.token == null || options.token === ''
          ? new Impl(options.url)
          : new Impl(options.url, undefined, {
              headers: { Authorization: `Bearer ${options.token}` }
            })
    } catch {
      retry()
      return
    }
    socket = next
    next.onopen = () => {
      if (done) return
      if (upkeep != null) lookAfter(next, upkeep)
      options.onOpen?.()
    }
    next.onmessage = event => {
      if (!done) options.onMessage(event.data)
    }
    next.onerror = () => undefined
    next.onclose = event => {
      if (done || socket !== next) return
      socket = undefined
      letBe()
      options.onClose?.(event.code)
      if (options.stopOn.includes(event.code)) {
        done = true
        options.onStop(event.code)
        return
      }
      retry()
    }
  }
  connect()

  return {
    send: data => {
      if (socket?.readyState !== OPEN) return false
      socket.send(data)
      return true
    },
    close: () => {
      done = true
      cancel?.()
      cancel = undefined
      letBe()
      const held = socket
      socket = undefined
      held?.close(1000)
    }
  }
}

/**
 * The viewer socket: every state the board should show, from the first one
 * the server sends on open, until the board closes (4404).
 */
export function connectScoreboard(options: {
  url: string
  onState: (state: ScoreboardState) => void
  onClosed: () => void
  WebSocketImpl?: SocketConstructor
  schedule?: Schedule
}): { close: () => void } {
  const socket = openReconnecting({
    url: options.url,
    stopOn: [4404],
    WebSocketImpl: options.WebSocketImpl,
    schedule: options.schedule,
    onMessage: data => {
      let state: ScoreboardState
      try {
        state = asScoreboardState(JSON.parse(String(data)))
      } catch {
        // A message this page cannot read changes nothing on the board.
        return
      }
      options.onState(state)
    },
    onStop: () => {
      options.onClosed()
    }
  })
  return { close: socket.close }
}
