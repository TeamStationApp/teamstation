import React, { useState } from 'react'
import { Text } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type { PublicGroup } from '../../common/publicGroups'
import { SectionHeader } from '../components'
import { CardThemeScope } from '../components/ActionRow'
import { MotionListCard } from '../components/MotionListCard'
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
  onLeft
}: {
  client: TeamStationClient
  teamId: string
  teamName: string
  parents: PublicGroup[]
  /** The gap its parent leaves before it. */
  gapBefore?: number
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
  return (
    <>
      <Reveal
        shown={parents.length > 0}
        gapBefore={gapBefore}
        style={styles.section}
        testID="parent-organizations"
      >
        <SectionHeader title="Parent Organizations" />
        <CardThemeScope>
          <MotionListCard testID="parent-organizations-card">
            {parents.map(parent => (
              <GroupRelationshipRow
                key={`${parent.kind}:${parent.id}`}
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
            ))}
          </MotionListCard>
        </CardThemeScope>
        <Reveal
          shown={breaker.error !== ''}
          gapBefore={theme.rem(SECTION_GAP_REM)}
        >
          <Text accessibilityRole="alert" style={styles.error}>
            {breaker.error}
          </Text>
        </Reveal>
      </Reveal>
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
