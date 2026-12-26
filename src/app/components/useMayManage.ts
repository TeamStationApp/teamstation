import { useEffect, useState } from 'react'

import type { TeamStationClient } from '../../common/api'

export type ManagedScope = 'league' | 'division' | 'team'

/**
 * Whether the server lets this person manage a group: its scope invitation
 * permission, asked for only while `ask`. False until the server says yes, and
 * for a permission that is refused, fails, or was another group's.
 */
export function useMayManage(
  client: TeamStationClient,
  scopeType: ManagedScope,
  scopeId: string,
  ask: boolean
): boolean {
  const [permission, setPermission] = useState<{
    client: TeamStationClient
    scopeType: ManagedScope
    scopeId: string
    may: boolean
  }>()

  useEffect(() => {
    if (!ask) {
      // Asked for again, it is asked of the server again.
      setPermission(undefined)
      return
    }
    let live = true
    client
      .invites(scopeType, scopeId)
      .then(answer => {
        if (live)
          setPermission({ client, scopeType, scopeId, may: answer.canInvite })
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [ask, client, scopeId, scopeType])

  return (
    ask &&
    permission?.client === client &&
    permission.scopeType === scopeType &&
    permission.scopeId === scopeId &&
    permission.may
  )
}
