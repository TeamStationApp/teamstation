import React, { useEffect, useId } from 'react'
import { StyleSheet, View } from 'react-native'
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import { localityLabel } from '../../common/locality'
import type { PublicGroup } from '../../common/publicGroups'
import { seasonPeriodLabel } from '../../common/seasonTimeFrames'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { Card } from './Card'
import { ListRow } from './ListRow'
import { EASE_OUT } from './presenceMotion'

/** The highlight's fade, in and out: opacity only, so Reduce Motion keeps it. */
const FILL_IN = {
  duration: 160,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}
const FILL_OUT = { ...FILL_IN, duration: 120 }

/** A pressed row's fill behind the row the keyboard would choose. */
function Highlight({ on }: { on: boolean }): React.ReactElement {
  const styles = getStyles(useTheme())
  const opacity = useSharedValue(on ? 1 : 0)
  useEffect(() => {
    opacity.value = withTiming(on ? 1 : 0, on ? FILL_IN : FILL_OUT)
  }, [on, opacity])
  const fill = useAnimatedStyle(() => ({ opacity: opacity.value }))
  return (
    <Animated.View
      testID="group-search-highlight"
      style={[StyleSheet.absoluteFill, styles.highlight, fill]}
    />
  )
}

/** Home's group row, in its own card for an unbounded search result list. */
export function GroupSearchCard({
  group,
  note,
  accessibilityLabel,
  disabled,
  highlighted,
  muted,
  detail,
  onPress,
  action
}: {
  group: PublicGroup
  /** A last line of its own, for what choosing it does. */
  note?: string
  accessibilityLabel: string
  disabled?: boolean
  /** The one the keyboard would choose; left out, it can never be. */
  highlighted?: boolean
  /** One that cannot be chosen, in the muted words of such a row. */
  muted?: boolean
  /** What stands under the name, in place of what the group tells. */
  detail?: string
  onPress: () => void
  action?: React.ReactNode
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const detailsId = useId()
  const told = [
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
  const details = detail == null ? told : [detail].filter(Boolean)
  return (
    <Card flush style={styles.card} testID="group-search-card">
      <View style={styles.identity}>
        {highlighted != null && <Highlight on={highlighted} />}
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
          muted={muted}
          selected={highlighted}
          onPress={onPress}
        />
      </View>
      {action != null && action !== false && (
        <View style={styles.action}>{action}</View>
      )}
    </Card>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  card: { flexDirection: 'row', alignItems: 'center' },
  identity: { flex: 1, minWidth: 0 },
  highlight: {
    backgroundColor: theme.highlightRowActiveBackground,
    pointerEvents: 'none'
  },
  action: { paddingRight: theme.rem(theme.cardContentInsetRem) }
}))
