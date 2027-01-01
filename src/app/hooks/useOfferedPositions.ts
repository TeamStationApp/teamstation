import { useEffect, useState } from 'react'

import type { TeamStationClient } from '../../common/api'
import {
  PLAYER_POSITIONS,
  type PlayerPosition,
  playerPositionsFor
} from '../../common/playerSettings'

/**
 * The positions a coach may give a player of this team, by the team's own
 * rules: baseball's until they are read, and on any failure.
 */
export function useOfferedPositions(
  client: TeamStationClient,
  teamId: string
): readonly PlayerPosition[] {
  const [read, setRead] = useState<{
    teamId: string
    offered: readonly PlayerPosition[]
  }>()
  useEffect(() => {
    let live = true
    Promise.resolve()
      .then(async () => await client.teamRules(teamId))
      .then(
        ({ rules }) => {
          if (live) setRead({ teamId, offered: playerPositionsFor(rules) })
        },
        () => undefined
      )
    return () => {
      live = false
    }
  }, [client, teamId])
  return read?.teamId === teamId ? read.offered : PLAYER_POSITIONS
}
