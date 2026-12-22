import React, { useEffect, useRef } from 'react'

import type { TeamStationClient } from '../../common/api'
import type { PublicGroup } from '../../common/publicGroups'
import { SectionHeader } from '../components'
import { ActionList } from '../components/ActionRow'
import { useConfirmedAction } from '../components/useConfirmedAction'
import {
  GroupRelationshipRow,
  relationshipDetails
} from './GroupRelationshipRow'
import { participationExplanation } from './participationExplanation'

const itself = (list: React.ReactElement): React.ReactElement => list

export function ParticipationList({
  client,
  owner,
  groups,
  disabled = false,
  onLeft,
  around = itself
}: {
  client: TeamStationClient
  owner: { kind: 'division' | 'team'; id: string; name: string }
  groups: PublicGroup[]
  disabled?: boolean
  onLeft: () => void
  /**
   * What the list is drawn in, while there is one. The sheet that ended the
   * last participation is drawn beside it, and stays until it has left.
   */
  around?: (list: React.ReactElement) => React.ReactElement
}): React.ReactElement {
  const divisionSide = owner.kind === 'division'
  const confirmation = useConfirmedAction(
    client,
    `${owner.kind}:${owner.id}:${owner.name}:${disabled}:${groups.map(g => `${g.id}:${g.name}`).join('|')}`
  )
  // The list is read again after a participation ends for as long as this is
  // the same owner's, though what it shows, which the sheet stands on, changed
  // meanwhile.
  const shown = useRef({ client, kind: owner.kind, id: owner.id })
  shown.current = { client, kind: owner.kind, id: owner.id }
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const sameOwner = (): boolean =>
    mounted.current &&
    shown.current.client === client &&
    shown.current.kind === owner.kind &&
    shown.current.id === owner.id
  const list = (
    <>
      {divisionSide && <SectionHeader title="Participating teams" />}
      {/* Each side's collection is one shared card. */}
      <ActionList
        bounded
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
                run: async () => {
                  await client.endParticipation(division.id, team.id)
                  if (sameOwner()) onLeft()
                }
              })
            }}
          />
        ))}
      </ActionList>
    </>
  )
  return (
    <>
      {groups.length > 0 && around(list)}
      {confirmation.sheet}
    </>
  )
}
