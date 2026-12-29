import { useCallback, useEffect, useState } from 'react'

import type { Guardian, TeamStationClient } from '../../common/api'
import { isUnmade, readPlayerWithRetry } from './useOffline'

/** The changes made here to one player's guardians. */
interface Changes {
  /** How many were sent, and the newest of them that was answered. */
  sent: number
  answered: number
  /** The screens that show the list: each drops its read, and takes one. */
  screens: Set<(list?: Guardian[]) => void>
}

const changesByClient = new WeakMap<TeamStationClient, Map<string, Changes>>()

function changesOf(
  client: TeamStationClient,
  teamId: string,
  playerId: string
): Changes {
  const players = changesByClient.get(client) ?? new Map<string, Changes>()
  changesByClient.set(client, players)
  const key = `${teamId} ${playerId}`
  const changes = players.get(key) ?? {
    sent: 0,
    answered: 0,
    screens: new Set()
  }
  players.set(key, changes)
  return changes
}

/** A player's guardians, as far as a screen knows them. */
export interface Guardians {
  /** The newest list there is. */
  list?: Guardian[]
  /** Whether the read failed, and no change has told the list since. */
  failed: boolean
  /** Until the first read once a player this phone made has landed. */
  waiting: boolean
  /** How many changes this screen has been told of. */
  changes: number
}

/**
 * The player's guardians, read once, and `change`, to call as a change of
 * them is sent: it gives what to call with the list the server answered.
 * Every screen that shows the player hears that list, whichever of them sent
 * it. It is newer than any read still out, which is dropped, its failure too.
 * Where the change is `done` and only its list is still to come, every answer
 * to what was sent before it is dropped at once.
 * The answer to a change sent before one already answered is dropped, and
 * after two that were out together the list is read again.
 *
 * `onTold` is called in the step that draws what the screen is told.
 */
export function useGuardians(
  client: TeamStationClient,
  teamId: string,
  playerId: string,
  onTold?: () => void
): Guardians & { change: (done?: boolean) => (list: Guardian[]) => void } {
  const [guardians, setGuardians] = useState<Guardians>(() => ({
    failed: false,
    waiting: isUnmade(client, playerId),
    changes: 0
  }))
  useEffect(() => {
    const stop = readPlayerWithRetry(
      client,
      playerId,
      async id => await client.guardians(teamId, id),
      {
        loaded: list => {
          setGuardians(({ changes }) => ({
            list,
            failed: false,
            waiting: false,
            changes
          }))
          onTold?.()
        },
        failed: (_error, unmade) => {
          setGuardians(now => ({ ...now, failed: true, waiting: unmade }))
          onTold?.()
        }
      },
      { once: true }
    )
    const { screens } = changesOf(client, teamId, playerId)
    const hear = (list?: Guardian[]): void => {
      stop()
      if (list == null) return
      setGuardians(({ changes }) => ({
        list,
        failed: false,
        waiting: false,
        changes: changes + 1
      }))
      onTold?.()
    }
    screens.add(hear)
    return () => {
      screens.delete(hear)
      stop()
    }
  }, [client, teamId, playerId, onTold])

  const change = useCallback(
    (done = false) => {
      const changes = changesOf(client, teamId, playerId)
      /** Takes a number, and gives whether a later one was taken since. */
      const send = (): ((list: Guardian[]) => boolean) => {
        const sent = ++changes.sent
        return (list: Guardian[]): boolean => {
          if (sent > changes.answered) {
            changes.answered = sent
            for (const hear of changes.screens) hear(list)
          }
          return sent < changes.sent
        }
      }
      const answered = send()
      if (done) {
        changes.answered = changes.sent - 1
        for (const hear of changes.screens) hear()
      }
      return (list: Guardian[]): void => {
        if (!answered(list)) return
        // Which of the two the server did first is not known.
        client.guardians(teamId, playerId).then(send(), () => undefined)
      }
    },
    [client, teamId, playerId]
  )
  return { ...guardians, change }
}
