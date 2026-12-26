import React from 'react'

import type { TeamStationClient } from '../../common/api'
import type { PublicGroup } from '../../common/publicGroups'
import {
  managedParticipationHint,
  participationExplanation
} from './participationExplanation'
import { ParticipationList } from './ParticipationList'

export { participationExplanation } from './participationExplanation'

/** The divisions a team plays in, and what leaving one of them ends. */
export function DivisionParticipations({
  client,
  teamId,
  teamName,
  divisions,
  managedIds,
  gapBefore,
  disabled = false,
  onLeft
}: {
  client: TeamStationClient
  teamId: string
  teamName: string
  divisions: PublicGroup[]
  /** The divisions that manage the team. */
  managedIds: ReadonlySet<string>
  /** The gap its parent leaves before it. */
  gapBefore?: number
  disabled?: boolean
  onLeft: () => void
}): React.ReactElement {
  return (
    <ParticipationList
      client={client}
      owner={{ kind: 'team', id: teamId, name: teamName }}
      groups={divisions}
      managedIds={managedIds}
      hint={
        divisions.some(division => managedIds.has(division.id))
          ? managedParticipationHint
          : participationExplanation
      }
      gapBefore={gapBefore}
      disabled={disabled}
      onLeft={onLeft}
    />
  )
}
