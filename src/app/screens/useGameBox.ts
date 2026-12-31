import { useCallback, useEffect, useRef, useState } from 'react'

import type { BoxScore, TeamStationClient } from '../../common/api'
import { HttpError } from '../../common/errors'
import { useSceneReveals } from '../components/sceneShown'
import { REREAD_FIRST_MS, REREAD_MAX_MS } from '../plays/usePlays'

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
 * fails, or finds the server still working its figures out, which it does not
 * say when it has, is tried again after a wait that grows, at the next notice
 * or as the tab opens again, whichever comes first. One refused, for a game
 * that has gone or is no longer the viewer's to see, has no such wait.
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
  /** The wait for the next try, and how many came before it. */
  const trying = useRef<ReturnType<typeof setTimeout> | null>(null)
  const tries = useRef(0)
  // Refs, so that a notice alone draws nothing: the page has other tabs.
  const latest = useRef({ client, gameId, wanted })

  const stopTrying = useCallback((): void => {
    if (trying.current != null) clearTimeout(trying.current)
    trying.current = null
  }, [])

  const readIfDue = useCallback((): void => {
    const { client, gameId, wanted } = latest.current
    if (!wanted || !due.current) return
    if (reading.current != null || waiting.current != null) return
    due.current = false
    stopTrying()
    const mine = {}
    reading.current = mine
    /** What was heard meanwhile is read now, and this again after a wait. */
    const settle = (outcome: 'read' | 'again' | 'refused'): void => {
      reading.current = null
      readIfDue()
      if (outcome === 'read') tries.current = 0
      else if (reading.current == null) {
        due.current = true
        if (outcome === 'refused') return
        trying.current = setTimeout(
          () => {
            trying.current = null
            readIfDue()
          },
          Math.min(REREAD_FIRST_MS * 2 ** tries.current, REREAD_MAX_MS)
        )
        tries.current++
      }
    }
    client.boxScore(gameId).then(
      rows => {
        if (reading.current !== mine) return
        setBox(rows)
        settle(rows.stats?.status === 'pending' ? 'again' : 'read')
      },
      (error: unknown) => {
        if (reading.current !== mine) return
        setBox(shown => shown ?? NO_BOX)
        settle(
          error instanceof HttpError &&
            (error.code === 'forbidden' || error.code === 'notFound')
            ? 'refused'
            : 'again'
        )
      }
    )
  }, [stopTrying])

  const stopWaiting = useCallback((): void => {
    if (waiting.current != null) clearTimeout(waiting.current)
    waiting.current = null
    stopTrying()
    tries.current = 0
  }, [stopTrying])
  useEffect(
    () => () => {
      // An answer still on its way asks for nothing more.
      reading.current = null
      stopWaiting()
    },
    [stopWaiting]
  )

  const hear = useCallback((): void => {
    due.current = true
    tries.current = 0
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
