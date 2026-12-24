import React, { useContext, useEffect, useState } from 'react'

import type { TeamStationClient } from '../../common/api'
import {
  SearchSocket,
  type SearchSocketOptions,
  searchSocketUrl
} from '../../common/searchSocket'

/** Makes a search socket: a real one, or a test's. */
export type SearchSocketFactory = (options: SearchSocketOptions) => SearchSocket

/** The app's own: a real socket. */
export const openSearchSocket: SearchSocketFactory = options =>
  new SearchSocket(options)

/**
 * How the screens below the app make their search sockets: the Search tab
 * and Add Existing Player share it. `App` provides its `searchSocketFactory`
 * prop, or `openSearchSocket`; a screen rendered on its own, with none
 * provided, has no socket to search over (Add Existing Player then asks
 * `GET /users?forTeam=`).
 */
export const SearchSocketFactoryContext = React.createContext<
  SearchSocketFactory | undefined
>(undefined)

/** The page's address, which a relative API address resolves against. */
export function pageHref(): string | undefined {
  const scope = globalThis as {
    location?: { href?: string }
    window?: { location?: { href?: string } }
  }
  return scope.location?.href ?? scope.window?.location?.href
}

/**
 * A socket for this client's server, made by `factory`: with the session's
 * token when `signedIn`, else searching signed out. Throws where there is
 * no address or no WebSocket to make one with.
 */
export function makeSearchSocket(
  factory: SearchSocketFactory,
  client: TeamStationClient,
  signedIn: boolean
): SearchSocket {
  return factory({
    url: searchSocketUrl(client.baseUrl, pageHref()),
    ...(signedIn ? { token: () => client.token ?? null } : {})
  })
}

/**
 * The signed-in search socket the app provides (`SearchSocketFactoryContext`)
 * for `client`, open while the screen is: undefined until it is made, and
 * null where none can be (no factory, address or WebSocket), where a screen
 * asks over HTTP instead. Add Existing Player and the league pool search
 * share it. With `enabled` false none is made, and the answer is null: a
 * screen that never searches over it opens no connection for the server to
 * warm.
 */
export function useSearchSocket(
  client: TeamStationClient,
  enabled = true
): SearchSocket | null | undefined {
  const factory = useContext(SearchSocketFactoryContext)
  const [socket, setSocket] = useState<SearchSocket | null | undefined>(
    factory == null || !enabled ? null : undefined
  )
  useEffect(() => {
    if (factory == null || !enabled) {
      setSocket(null)
      return
    }
    let made: SearchSocket
    try {
      made = makeSearchSocket(factory, client, true)
    } catch {
      // No address or no WebSocket here.
      setSocket(null)
      return
    }
    setSocket(made)
    return () => {
      made.close()
    }
  }, [factory, client, enabled])
  return enabled ? socket : null
}
