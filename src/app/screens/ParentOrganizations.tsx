import React, { useState } from 'react'
import { Text, View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type { PublicGroup } from '../../common/publicGroups'
import { SectionHeader } from '../components'
import { CardThemeScope } from '../components/ActionRow'
import { EasedSwap } from '../components/EasedSwap'
import { Expanding } from '../components/Expanding'
import { MotionListCard } from '../components/MotionListCard'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { GroupRelationshipRow } from './GroupRelationshipRow'
import { useBreakParent } from './useBreakParent'

export function ParentOrganizations({
  client,
  teamId,
  teamName,
  parents,
  gap,
  onLeft
}: {
  client: TeamStationClient
  teamId: string
  teamName: string
  parents: PublicGroup[]
  /** The gap its container puts between children, which it comes and goes with. */
  gap?: number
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
      <Expanding quiet open={parents.length > 0} gap={gap}>
        <View style={styles.section}>
          <SectionHeader title="Parent Organizations" />
          <CardThemeScope>
            <MotionListCard quiet>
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
          <EasedSwap
            id={breaker.error}
            open={breaker.error !== ''}
            gap={theme.rem(0.75)}
          >
            <Text accessibilityRole="alert" style={styles.error}>
              {breaker.error}
            </Text>
          </EasedSwap>
        </View>
      </Expanding>
      {breaker.sheet}
    </>
  )
}
const getStyles = cacheStyles((theme: Theme) => ({
  section: { gap: theme.rem(0.75) },
  card: { gap: theme.rem(0.75) },
  error: { color: theme.dangerColor }
}))
