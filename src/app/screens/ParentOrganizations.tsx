import React, { useEffect, useMemo, useState } from 'react'
import { Text } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type { PublicGroup } from '../../common/publicGroups'
import { SectionHeader } from '../components'
import { EasedHolds } from '../components/EasedHolds'
import { FieldRowsCard } from '../components/FieldRowsCard'
import { Reveal } from '../components/Reveal'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { GroupRelationshipRow } from './GroupRelationshipRow'
import { useBreakParent } from './useBreakParent'

/**
 * A team's leagues and the divisions that manage it, each left after a
 * review. The section closes with its last row; the review, outside it,
 * outlives that row.
 */
export function ParentOrganizations({
  client,
  teamId,
  teamName,
  parents,
  gapBefore,
  refused,
  onRefused,
  onLeft
}: {
  client: TeamStationClient
  teamId: string
  teamName: string
  parents: PublicGroup[]
  /** The gap its parent leaves before it. */
  gapBefore?: number
  /**
   * What `onRefused` last told, as the page draws it: with Reduce Motion it
   * takes the line inside a fade of its own, for the section not to jump.
   */
  refused?: string
  /** A review that could not be read: what it said, and nothing once asked again. */
  onRefused?: (message: string) => void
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
  useEffect(() => {
    onRefused?.(breaker.error)
  }, [onRefused, breaker.error])
  const error = refused ?? breaker.error
  // Leagues and divisions have ids of their own, which may be the same.
  const rows = useMemo(
    () =>
      parents.map(parent => ({ id: `${parent.kind}:${parent.id}`, parent })),
    [parents]
  )
  return (
    <>
      {/* Every Leave goes faint and comes back by easing around a review. */}
      <EasedHolds>
        <Reveal
          shown={parents.length > 0}
          gapBefore={gapBefore}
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
          <Reveal shown={error !== ''} gapBefore={theme.rem(SECTION_GAP_REM)}>
            <Text accessibilityRole="alert" style={styles.error}>
              {error}
            </Text>
          </Reveal>
        </Reveal>
      </EasedHolds>
      {breaker.sheet}
    </>
  )
}

/** The space between the section's heading, card and error line, in rem. */
const SECTION_GAP_REM = 0.75

const getStyles = cacheStyles((theme: Theme) => ({
  section: { gap: theme.rem(SECTION_GAP_REM) },
  error: { color: theme.dangerColor }
}))
