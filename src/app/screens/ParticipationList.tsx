import React from 'react'

import type { TeamStationClient } from '../../common/api'
import type { PublicGroup } from '../../common/publicGroups'
import { CardThemeScope } from '../components/ActionRow'
import { EasedHeader } from '../components/EasedHeader'
import { MotionListCard } from '../components/MotionListCard'
import { useConfirmedAction } from '../components/useConfirmedAction'
import {
  GroupRelationshipRow,
  relationshipDetails
} from './GroupRelationshipRow'
import { participationExplanation } from './participationExplanation'

export function ParticipationList({
  client,
  owner,
  groups,
  disabled = false,
  onLeft
}: {
  client: TeamStationClient
  owner: { kind: 'division' | 'team'; id: string; name: string }
  groups: PublicGroup[]
  disabled?: boolean
  onLeft: () => void
}): React.ReactElement | null {
  const divisionSide = owner.kind === 'division'
  const confirmation = useConfirmedAction(
    client,
    `${owner.kind}:${owner.id}:${owner.name}:${disabled}:${groups.map(g => `${g.id}:${g.name}`).join('|')}`,
    { keepDrawn: true }
  )
  if (groups.length === 0) return null
  return (
    <>
      {divisionSide && <EasedHeader title="Participating teams" />}
      {/* Each side's collection is one shared card. */}
      <CardThemeScope>
        <MotionListCard
          quiet
          testID={
            divisionSide
              ? 'participating-teams-list'
              : 'division-participations-card'
          }
        >
          {groups.map(group => (
            <GroupRelationshipRow
              key={group.id}
              group={group}
              action={divisionSide ? 'End' : 'Leave'}
              label={
                divisionSide
                  ? `End participation for ${group.name}`
                  : `Leave division ${group.name}`
              }
              detail={relationshipDetails(group)}
              disabled={disabled || confirmation.busy}
              onLeave={() => {
                const team = divisionSide ? group : owner
                const division = divisionSide ? owner : group
                confirmation.open({
                  title: divisionSide
                    ? `End participation for ${team.name} in ${division.name}?`
                    : `Leave ${division.name}?`,
                  detail: participationExplanation,
                  sheetLabel: divisionSide
                    ? 'End participation'
                    : 'Leave division',
                  dismissLabel: divisionSide
                    ? 'Cancel participation end'
                    : 'Cancel division departure',
                  fallback: 'Participation could not end. Retry.',
                  testID: divisionSide
                    ? 'confirm-participation-end'
                    : 'confirm-division-departure',
                  label: divisionSide
                    ? 'End participation'
                    : `Leave ${division.name}`,
                  accessibilityLabel: divisionSide
                    ? 'Confirm end participation'
                    : undefined,
                  run: async current => {
                    await client.endParticipation(division.id, team.id)
                    if (current()) onLeft()
                  }
                })
              }}
            />
          ))}
        </MotionListCard>
      </CardThemeScope>
      {confirmation.sheet}
    </>
  )
}
