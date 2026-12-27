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
const FADE_IN = {
  duration: 160,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}
const FADE_OUT = { ...FADE_IN, duration: 120 }

/**
 * A ring round the card the keyboard would choose, as the roster draws round
 * the row a dragged player would land on. A ring, not a fill: it stands 3:1
 * off the card in both themes and leaves the row's words as they are.
 */
function Highlight({ on }: { on: boolean }): React.ReactElement {
  const styles = getGroupSearchCardStyles(useTheme())
  const opacity = useSharedValue(on ? 1 : 0)
  useEffect(() => {
    opacity.value = withTiming(on ? 1 : 0, on ? FADE_IN : FADE_OUT)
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
  staff,
  staffTestID,
  testID,
  accessibilityLabel,
  selected,
  disabled,
  highlighted,
  muted,
  detail,
  detailLines = 0,
  onPress,
  action
}: {
  group: PublicGroup
  /** A last line of its own, for what choosing it does. */
  note?: string
  /** A line under those, cut to one: a team's staff. */
  staff?: string
  staffTestID?: string
  /** The row's, inside the card. */
  testID?: string
  accessibilityLabel: string
  /** The one chosen now. */
  selected?: boolean
  disabled?: boolean
  /** The one the keyboard would choose; left out, it can never be. */
  highlighted?: boolean
  /** One that cannot be chosen, in the muted words of such a row. */
  muted?: boolean
  /** What stands under the name, in place of what the group tells. */
  detail?: string
  /** How many lines of that are shown; all of them by default. */
  detailLines?: number
  onPress: () => void
  action?: React.ReactNode
}): React.ReactElement {
  const styles = getGroupSearchCardStyles(useTheme())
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
        <ListRow
          testID={testID}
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
          subtitleNumberOfLines={detailLines}
          detail={staff}
          detailTestID={staffTestID}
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
          selected={selected ?? highlighted}
          onPress={onPress}
        />
      </View>
      {action != null && action !== false && (
        <View style={styles.action}>{action}</View>
      )}
      {highlighted != null && <Highlight on={highlighted} />}
    </Card>
  )
}

/** The card’s styles; exported for its ring’s contrast test. */
export const getGroupSearchCardStyles = cacheStyles((theme: Theme) => ({
  card: { flexDirection: 'row', alignItems: 'center' },
  identity: { flex: 1, minWidth: 0 },
  highlight: {
    borderWidth: 2,
    borderColor: theme.scoringMenuActiveBackground,
    // The card's own corner, inside its hairline.
    borderRadius: theme.rem(theme.radiusRem) - 1,
    pointerEvents: 'none'
  },
  action: { paddingRight: theme.rem(theme.cardContentInsetRem) }
}))
