import React, { useMemo, useRef, useState } from 'react'
import { Text } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type { PublicGroup } from '../../common/publicGroups'
import { SectionHeader } from '../components'
import { EasedHolds } from '../components/EasedHolds'
import { FieldRowsCard } from '../components/FieldRowsCard'
import { useMovedBy } from '../components/Moved'
import { Reveal } from '../components/Reveal'
import { HeldSheet } from '../scoring/useHeldSheet'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { GroupRelationshipRow } from './GroupRelationshipRow'
import { useBreakParent } from './useBreakParent'

/** Between the section's header, its card and the line under that. */
const SECTION_GAP_REM = 0.75

/** Leagues and divisions have ids of their own, which may be the same. */
const keyOf = ({ kind, id }: PublicGroup): string => `${kind}:${id}`

/**
 * The organizations whose administrators manage a team, one card of rows. A
 * parent left collapses out of the card, and the last one takes the section
 * with it; one that comes grows in the same way. Memoized: a letter typed over
 * it draws no row.
 */
export const ParentOrganizations = React.memo(function ParentOrganizations({
  client,
  teamId,
  teamName,
  parents,
  gap = 0,
  above = '',
  onLeft
}: {
  client: TeamStationClient
  teamId: string
  teamName: string
  parents: PublicGroup[]
  /** The gap the page leaves above the section, which comes and goes with it. */
  gap?: number
  /** Names what comes and goes above the section on its page. */
  above?: string
  onLeft: () => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const [selected, setSelected] = useState<PublicGroup>()
  const parentName = selected?.name ?? ''
  const breaker = useBreakParent(client, onLeft, {
    title: `Leave ${parentName}?`,
    warning: `Administrators of ${parentName} will no longer manage ${teamName}: they lose access to its settings, people and games through ${parentName}.`,
    confirmLabel: `Leave ${parentName}`,
    cancelLabel: 'Cancel',
    danger: true
  })
  // What the section goes on drawing as it leaves.
  const kept = useRef(parents)
  if (parents.length > 0) kept.current = parents
  const listed = kept.current
  const rows = useMemo(
    () => listed.map(parent => ({ id: keyOf(parent), parent })),
    [listed]
  )
  const shown = parents.length > 0
  // With Reduce Motion on, each fades to the place a change over it gives it.
  // The section carries its line along when both would move.
  const sectionMoved = useMovedBy(above)
  const lineMoved = useMovedBy(parents.map(keyOf).join(' '))
  return (
    <>
      {/* Every Leave goes faint and comes back by easing around a review. */}
      <EasedHolds>
        <Reveal
          shown={shown}
          gapBefore={gap}
          layout={shown ? sectionMoved : undefined}
          style={styles.section}
          testID="parent-organizations"
        >
          <SectionHeader title="Parent Organizations" />
          <FieldRowsCard
            fields={rows}
            testID="parent-organizations-card"
            row={({ parent }) => (
              <GroupRelationshipRow
                group={parent}
                label={`Leave ${parent.name}`}
                disabled={breaker.busy}
                onLeave={() => {
                  setSelected(parent)
                  breaker.review(
                    { kind: 'team', id: teamId },
                    { kind: parent.kind, id: parent.id }
                  )
                }}
              />
            )}
          />
          <Reveal
            shown={breaker.error !== ''}
            gapBefore={theme.rem(SECTION_GAP_REM)}
            layout={sectionMoved == null ? lineMoved : undefined}
          >
            <Text accessibilityRole="alert" style={styles.error}>
              {breaker.error}
            </Text>
          </Reveal>
        </Reveal>
      </EasedHolds>
      <HeldSheet>
        {React.isValidElement(breaker.sheet) ? breaker.sheet : null}
      </HeldSheet>
    </>
  )
})
const getStyles = cacheStyles((theme: Theme) => ({
  section: { gap: theme.rem(SECTION_GAP_REM) },
  error: { color: theme.dangerColor }
}))
