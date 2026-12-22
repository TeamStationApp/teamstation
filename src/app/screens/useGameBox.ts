import { useCallback, useEffect, useRef, useState } from 'react'

import type { BoxScore, TeamStationClient } from '../../common/api'
import { useSceneReveals } from '../components/sceneShown'

/**
 * How long after a notice the box is read again. A post sends two notices, a
 * few ms apart, and one read answers both.
 */
const BOX_READ_WAIT_MS = 250

const NO_BOX: BoxScore = { batting: [], pitching: [], stats: undefined }

/**
 * A game's box score, for the page that draws it on one of its tabs: read
 * when that tab first opens, not with the game, since most people come to
 * watch and the box is a second query against every play.
 *
 * It is read again after a notice, or a name corrected on a screen pushed
 * over this one: a short wait after it while the tab is open, as the tab
 * opens otherwise. The box on show stays meanwhile. One read is out at a
 * time, and however much is heard during it, one more follows. A read that
 * fails is not tried again until the next notice, or until the tab opens
 * again.
 */
export function useGameBox(options: {
  client: TeamStationClient
  gameId: string
  /** Another with another game, whose box is another too. */
  game: unknown
  /** The box's tab is open, on a game whose box this person may read. */
  wanted: boolean
}): { box: BoxScore | undefined; hear: () => void } {
  const { client, gameId, game, wanted } = options
  const reveals = useSceneReveals()
  const [box, setBox] = useState<BoxScore | undefined>(undefined)
  /** What has been heard since the last read went out is still to be read. */
  const due = useRef(true)
  /** The read whose answer is awaited. */
  const reading = useRef<object | null>(null)
  const waiting = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Refs, so that a notice alone draws nothing: the page has other tabs.
  const latest = useRef({ client, gameId, wanted })

  const readIfDue = useCallback((): void => {
    const { client, gameId, wanted } = latest.current
    if (!wanted || !due.current) return
    if (reading.current != null || waiting.current != null) return
    due.current = false
    const mine = {}
    reading.current = mine
    client.boxScore(gameId).then(
      rows => {
        if (reading.current !== mine) return
        reading.current = null
        setBox(rows)
        readIfDue()
      },
      () => {
        if (reading.current !== mine) return
        reading.current = null
        setBox(shown => shown ?? NO_BOX)
        readIfDue()
        // Still to be read, but by whatever comes next, not at once.
        if (reading.current == null) due.current = true
      }
    )
  }, [])

  const stopWaiting = useCallback((): void => {
    if (waiting.current != null) clearTimeout(waiting.current)
    waiting.current = null
  }, [])
  useEffect(() => stopWaiting, [stopWaiting])

  const hear = useCallback((): void => {
    due.current = true
    if (!latest.current.wanted || waiting.current != null) return
    waiting.current = setTimeout(() => {
      waiting.current = null
      readIfDue()
    }, BOX_READ_WAIT_MS)
  }, [readIfDue])

  const held = useRef({ game, reveals })
  const [games, setGames] = useState(0)
  useEffect(() => {
    latest.current = { client, gameId, wanted }
    if (held.current.game !== game) {
      // An answer still on its way is the last game's, and is dropped. This
      // one's is read once the page has let the last game go.
      held.current = { game, reveals }
      stopWaiting()
      reading.current = null
      due.current = true
      setBox(undefined)
      setGames(count => count + 1)
      return
    }
    if (held.current.reveals !== reveals) due.current = true
    held.current = { game, reveals }
    readIfDue()
  }, [client, gameId, game, games, wanted, reveals, readIfDue, stopWaiting])

  return { box, hear }
}
