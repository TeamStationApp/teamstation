import { useEffect, useReducer } from 'react'

import type { GoogleSignInHealth, TeamStationClient } from '../../common/api'
import { whenBack } from '../sync/whenBack'

/** What each server last answered, for a form drawn again to open with. */
const known = new WeakMap<TeamStationClient, GoogleSignInHealth>()

/**
 * Where this server offers Google sign-in, from its health; undefined until
 * it has answered once. A failed check is asked again once the network or the
 * app comes back (`whenBack`), never on a timer.
 */
export function useGoogleHealth(
  client: TeamStationClient
): GoogleSignInHealth | undefined {
  const [, redraw] = useReducer((draws: number) => draws + 1, 0)
  useEffect(() => {
    let live = true
    let waiting: (() => void) | undefined
    const ask = (): void => {
      client.health().then(
        ({ googleSignIn }) => {
          if (googleSignIn == null) known.delete(client)
          else known.set(client, googleSignIn)
          if (live) redraw()
        },
        () => {
          if (live) waiting = whenBack(ask)
        }
      )
    }
    ask()
    return () => {
      live = false
      waiting?.()
    }
  }, [client])
  return known.get(client)
}
