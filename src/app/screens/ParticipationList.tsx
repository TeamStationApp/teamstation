import React, { useEffect, useRef } from 'react'
import { Text } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type { PublicGroup } from '../../common/publicGroups'
import { SectionHeader } from '../components'
import { CardThemeScope } from '../components/ActionRow'
import { EasedHolds } from '../components/EasedHolds'
import { InPlaceFade } from '../components/InPlaceFade'
import { MotionListCard } from '../components/MotionListCard'
import { Reveal } from '../components/Reveal'
import { useConfirmedAction } from '../components/useConfirmedAction'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import {
  GroupRelationshipRow,
  relationshipDetails
} from './GroupRelationshipRow'
import {
  managementEnds,
  participationExplanation
} from './participationExplanation'

/**
 * The teams that play in a division, or the divisions a team plays in, each
 * ended after a confirmation. The section comes and goes with its rows: the
 * last one to go closes it, while the confirmation, outside it, slides away.
 */
export function ParticipationList({
  client,
  owner,
  groups,
  managedIds,
  hint,
  gapBefore,
  disabled = false,
  onLeft
}: {
  client: TeamStationClient
  owner: { kind: 'division' | 'team'; id: string; name: string }
  groups: PublicGroup[]
  /**
   * Those of `groups` that the division's management joins to `owner`: ending
   * one's participation ends the management too, and its confirmation says so.
   */
  managedIds: ReadonlySet<string>
  /** Below the heading. New words cross-fade in the old ones' place. */
  hint?: string
  /** The gap its parent leaves before it. */
  gapBefore?: number
  disabled?: boolean
  onLeft: () => void
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const divisionSide = owner.kind === 'division'
  const confirmation = useConfirmedAction(
    client,
    `${owner.kind}:${owner.id}:${owner.name}:${disabled}:${groups.map(g => `${g.id}:${g.name}:${managedIds.has(g.id)}`).join('|')}`,
    { keepDrawn: true }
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
  return (
    <>
      {/* A row's action goes faint and comes back by easing while a write is out. */}
      <EasedHolds>
        <Reveal
          shown={groups.length > 0}
          gapBefore={gapBefore}
          style={styles.section}
          testID={
            divisionSide ? 'participating-teams' : 'division-participations'
          }
        >
          <SectionHeader
            title={
              divisionSide ? 'Participating teams' : 'Division Participations'
            }
          />
          {hint != null && (
            // The two hints may take another number of lines.
            <Reveal resizes>
              <InPlaceFade id={hint}>
                <Text style={styles.hint}>{hint}</Text>
              </InPlaceFade>
            </Reveal>
          )}
          {/* Each side's collection is one shared card. */}
          <CardThemeScope>
            <MotionListCard
              inert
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
                      detail: managedIds.has(group.id)
                        ? managementEnds(division.name, team.name)
                        : participationExplanation,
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
            </MotionListCard>
          </CardThemeScope>
        </Reveal>
      </EasedHolds>
      {confirmation.sheet}
    </>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  section: { gap: theme.rem(0.75) },
  hint: {
    fontSize: theme.rem(0.875),
    lineHeight: theme.rem(1.35),
    color: theme.secondaryTextColor
  }
}))
