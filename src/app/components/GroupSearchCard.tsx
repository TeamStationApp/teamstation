import React, { useId } from 'react'
import { View } from 'react-native'

import { localityLabel } from '../../common/locality'
import type { PublicGroup } from '../../common/publicGroups'
import { seasonPeriodLabel } from '../../common/seasonTimeFrames'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { Card } from './Card'
import { ListRow } from './ListRow'

/** Home's group row, in its own card for an unbounded search result list. */
export function GroupSearchCard({
  group,
  note,
  accessibilityLabel,
  disabled,
  onPress,
  action
}: {
  group: PublicGroup
  /** A last line of its own, for what choosing it does. */
  note?: string
  accessibilityLabel: string
  disabled?: boolean
  onPress: () => void
  action?: React.ReactNode
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const detailsId = useId()
  const details = [
    ...(group.parentNames.length === 0
      ? []
      : [`Parents: ${group.parentNames.join(', ')}`]),
    ...(group.locality == null ? [] : [localityLabel(group.locality)]),
    ...(group.kind === 'division'
      ? [seasonPeriodLabel(group.startsOn, group.endsOn)]
      : []),
    ...(group.external ? ['Placeholder team'] : []),
    note ?? ''
  ].filter(Boolean)
  return (
    <Card flush style={styles.card} testID="group-search-card">
      <View style={styles.identity}>
        <ListRow
          title={group.name}
          group={{
            kind: group.kind,
            id: group.id,
            leagueId: group.leagueId,
            name: group.name,
            uri: group.imageUrl,
            leagueUri: group.leaguePictureUrl
          }}
          subtitle={details.length === 0 ? undefined : details.join('\n')}
          subtitleNumberOfLines={0}
          accessibilityLabel={accessibilityLabel}
          // The name says what a press does; where the group belongs and its
          // dates tell it from one named alike.
          accessibilityHint={
            details.length === 0 ? undefined : details.join(', ')
          }
          subtitleID={detailsId}
          describedBy={details.length === 0 ? undefined : detailsId}
          disabled={disabled}
          onPress={onPress}
        />
      </View>
      {action != null && <View style={styles.action}>{action}</View>}
    </Card>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  card: { flexDirection: 'row', alignItems: 'center' },
  identity: { flex: 1, minWidth: 0 },
  action: { paddingRight: theme.rem(theme.cardContentInsetRem) }
}))
