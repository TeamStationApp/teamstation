import React, { useEffect, useMemo, useRef } from 'react'

import type { TeamStationClient } from '../../common/api'
import type { PublicGroup } from '../../common/publicGroups'
import { SectionHeader } from '../components'
import { EasedHolds } from '../components/EasedHolds'
import { FieldRowsCard } from '../components/FieldRowsCard'
import { Reveal } from '../components/Reveal'
import { useConfirmedAction } from '../components/useConfirmedAction'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import {
  GroupRelationshipRow,
  relationshipDetails
} from './GroupRelationshipRow'
import { participationExplanation } from './participationExplanation'

const itself = (list: React.ReactElement): React.ReactElement => list

/**
 * The divisions a team plays in, or the teams that play in a division, one
 * card of rows. A row that ends collapses out of the card, and the last one
 * takes with it all the list is drawn in; one that comes grows in the same way.
 * Memoized: a letter typed over it draws no row.
 */
export const ParticipationList = React.memo(function ParticipationList({
  client,
  owner,
  groups,
  disabled = false,
  onLeft,
  gap = 0,
  around = itself
}: {
  client: TeamStationClient
  owner: { kind: 'division' | 'team'; id: string; name: string }
  groups: PublicGroup[]
  disabled?: boolean
  onLeft: () => void
  /** The gap the page leaves above the list, which comes and goes with it. */
  gap?: number
  /**
   * What the list is drawn in, while there is one and as it leaves. The sheet
   * that ended the last participation is drawn beside it, and stays until it
   * has left.
   */
  around?: (list: React.ReactElement) => React.ReactElement
}): React.ReactElement {
  const styles = getStyles(useTheme())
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
  // What the list goes on drawing as it leaves.
  const kept = useRef(groups)
  if (groups.length > 0) kept.current = groups
  const listed = kept.current
  const rows = useMemo(
    () => listed.map(group => ({ id: group.id, group })),
    [listed]
  )
  const list = (
    <>
      {divisionSide && <SectionHeader title="Participating teams" />}
      {/* Each side's collection is one shared card. */}
      <FieldRowsCard
        fields={rows}
        testID={
          divisionSide
            ? 'participating-teams-list'
            : 'division-participations-card'
        }
        row={({ group }) => (
          <GroupRelationshipRow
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
        )}
      />
    </>
  )
  return (
    <>
      {/* A row's action goes faint and comes back by easing while a write is out. */}
      <EasedHolds>
        <Reveal
          shown={groups.length > 0}
          gapBefore={gap}
          style={styles.section}
        >
          {around(list)}
        </Reveal>
      </EasedHolds>
      {confirmation.sheet}
    </>
  )
})

const getStyles = cacheStyles((theme: Theme) => ({
  section: { gap: theme.rem(0.75) }
}))
