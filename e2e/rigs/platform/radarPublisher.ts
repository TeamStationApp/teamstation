import { WebSocket } from 'ws'

/**
 * A radar gun on a game's scoreboard publish socket, as TS Watcher sends its
 * readings: one open socket, packets sent one at a time, each given a
 * moment to arrive before the scorer's next tap.
 */
export interface RadarPublisher {
  /** Sends one reading (`{ pitchSpeed, exitVelocity }`) and lets it land. */
  packet: (value: Record<string, number>) => Promise<void>
  /** What was sent, in order, for the run's notes. */
  sent: Array<Record<string, number>>
  close: () => void
}

/** The publish socket's address for `game` on the stack at `origin`. */
export function publishSocketUrl(origin: string, game: string): string {
  const url = new URL(origin)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  url.pathname = `/api/v1/scoreboard/${encodeURIComponent(game)}/publish`
  url.search = ''
  url.hash = ''
  return url.toString()
}

/** Opens the publish socket as the scorer whose API token is `token`. */
export async function openRadarPublisher(
  origin: string,
  game: string,
  token: string,
  settleMs = 200
): Promise<RadarPublisher> {
  const socket = new WebSocket(publishSocketUrl(origin, game), {
    headers: { authorization: `Bearer ${token}` }
  })
  await new Promise<void>((resolve, reject) => {
    socket.once('open', () => {
      resolve()
    })
    socket.once('error', reject)
  })
  const sent: Array<Record<string, number>> = []
  return {
    sent,
    packet: async value => {
      if (socket.readyState !== WebSocket.OPEN)
        throw new Error('the radar publish socket is closed')
      socket.send(JSON.stringify(value))
      sent.push(value)
      await new Promise(resolve => setTimeout(resolve, settleMs))
    },
    close: () => {
      socket.close()
    }
  }
}
