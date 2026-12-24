import { Client } from 'pg'

import {
  GAME_CHANGES_CHANNEL,
  type GameChangePayload
} from '../server/socket/gameChanges'
import { until } from './scoreboardKit'

export interface GameNotices {
  /**
   * What was announced of this game since it was last asked, in order. Every
   * notice committed before the call is in it, so an empty answer means
   * nothing was sent.
   */
  take: (gameId: string) => Promise<GameChangePayload[]>
  /** What was announced of this game and not yet taken, as heard so far. */
  heard: (gameId: string) => GameChangePayload[]
  close: () => Promise<void>
}

/**
 * Listens to `game_changes` on a connection of its own. `onNotice` runs as
 * each notice is heard.
 */
export async function listenToGames(
  databaseUrl: string,
  onNotice: (notice: GameChangePayload) => void = () => undefined
): Promise<GameNotices> {
  const client = new Client({ connectionString: databaseUrl })
  await client.connect()
  let notices: GameChangePayload[] = []
  let barriers = 0
  let passed = 0
  client.on('notification', ({ payload }) => {
    const raw = JSON.parse(payload ?? 'null')
    if (typeof raw.barrier === 'number') {
      passed = raw.barrier
      return
    }
    notices.push(raw)
    onNotice(raw)
  })
  await client.query(`listen ${GAME_CHANGES_CHANNEL}`)
  const heard = (gameId: string): GameChangePayload[] =>
    notices.filter(notice => 'game' in notice && notice.game === gameId)
  return {
    heard,
    take: async gameId => {
      // Notices are heard in the order they commit, so once this one is
      // heard, so is every one before it.
      const barrier = ++barriers
      await client.query('select pg_notify($1, $2)', [
        GAME_CHANGES_CHANNEL,
        JSON.stringify({ barrier })
      ])
      await until('the notices so far', () => passed >= barrier)
      const taken = heard(gameId)
      notices = notices.filter(notice => !taken.includes(notice))
      return taken
    },
    close: async () => {
      await client.end()
    }
  }
}
