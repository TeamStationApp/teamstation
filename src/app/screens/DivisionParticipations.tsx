import React from 'react'
import { Text, View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type { PublicGroup } from '../../common/publicGroups'
import { SectionHeader } from '../components'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { participationExplanation } from './participationExplanation'
import { ParticipationList } from './ParticipationList'

export { participationExplanation } from './participationExplanation'

/**
 * Competition membership is independent of the team's management parents.
 * Memoized: a letter typed over it draws no row.
 */
export const DivisionParticipations = React.memo(
  function DivisionParticipations({
    client,
    teamId,
    divisions,
    disabled = false,
    gap,
    onLeft
  }: {
    client: TeamStationClient
    teamId: string
    divisions: PublicGroup[]
    disabled?: boolean
    /** The gap the page leaves above the section, which comes and goes with it. */
    gap?: number
    onLeft: () => void
  }): React.ReactElement {
    const styles = getStyles(useTheme())
    return (
      <ParticipationList
        client={client}
        owner={{ kind: 'team', id: teamId, name: '' }}
        groups={divisions}
        disabled={disabled}
        gap={gap}
        onLeft={onLeft}
        around={list => (
          <View style={styles.section} testID="division-participations">
            <SectionHeader title="Division Participations" />
            <Text style={styles.hint}>{participationExplanation}</Text>
            {list}
          </View>
        )}
      />
    )
  }
)
const getStyles = cacheStyles((theme: Theme) => ({
  section: { gap: theme.rem(0.75) },
  hint: {
    fontSize: theme.rem(0.875),
    lineHeight: theme.rem(1.35),
    color: theme.secondaryTextColor
  }
}))
