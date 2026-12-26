import React from 'react'
import { View } from 'react-native'
import Animated, {
  type SharedValue,
  useAnimatedStyle,
  useSharedValue
} from 'react-native-reanimated'

import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { Badge } from './Badge'
import { type Follow, FollowButton } from './FollowButton'
import { KindPill } from './KindPill'
import { SettingsGear } from './SettingsGear'
import { SlideSlot } from './SlideSlot'

/** `SettingsGear`'s press target, and the disc drawn at its top right. */
const TARGET_REM = 3
const DISC_REM = 2

export interface HeroGear {
  /** Whether this viewer has the gear now: off, it slides away. */
  shown: boolean
  label: string
  onPress?: () => void
  testID?: string
}

export interface HeroControlsProps {
  kind: React.ComponentProps<typeof KindPill>['label']
  /** Where it stands in its standings, as worded: "1st Place". */
  place?: string
  /** The place goes before the kind pill, rather than under it. */
  placeBeside?: boolean
  /** Follow, for a visitor (`useFollowing`). */
  follow?: Follow
  /** Always given: `shown` alone opens and closes its slot. */
  gear: HeroGear
  testID?: string
}

/**
 * What a hero card holds at its top right: the place, the kind pill, then the
 * settings gear, their top edges level, with one gap between two pills and
 * between the last pill and the gear's disc. Under the kind pill go the place,
 * for somebody with no gear, and a visitor's Follow: beside it they would leave
 * a long name too little room on a phone.
 *
 * The name beside it is laid out once for each change. The row takes its
 * settled width in the render that shows or hides the gear, and moves inside
 * that width as the gear's slot slides.
 */
export function HeroControls({
  kind,
  place,
  placeBeside = false,
  follow,
  gear,
  testID
}: HeroControlsProps): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const gap = theme.rem(theme.spaceSmRem)
  // What an open gear adds to the row: its disc and the gap before it.
  const room = theme.rem(DISC_REM) + gap
  const progress = useSharedValue(gear.shown ? 1 : 0)
  // The slot adds `room * progress`; this takes as much away on each frame, so
  // the row is as wide as its padding made it all along.
  const settled = useAnimatedStyle(() => ({
    marginLeft: -room * progress.value
  }))
  return (
    <Animated.View
      testID={testID}
      // At rest its padding lies over the name's end, and takes no press.
      pointerEvents="box-none"
      style={[styles.row, { paddingLeft: gear.shown ? room : 0 }, settled]}
    >
      {placeBeside && place != null && (
        <View style={styles.beside}>
          <Badge label={place} tone="honour" />
        </View>
      )}
      <View testID="hero-stack" style={styles.stack}>
        <KindPill label={kind} />
        {!placeBeside && place != null && (
          <View style={styles.under}>
            <Badge label={place} tone="honour" />
          </View>
        )}
        {follow?.shown === true && follow.following != null && (
          <View style={styles.under}>
            <FollowButton follow={follow} />
          </View>
        )}
      </View>
      <GearSlot gear={gear} gap={gap} progress={progress} />
    </Animated.View>
  )
}

/**
 * The gear in a slot that slides open and closed. The slot is as large as the
 * gear's whole target, and lies over the end of the pill before it by what the
 * target's empty left part has over the gap, so what shows between the pill and
 * the disc is the gap.
 */
function GearSlot({
  gear,
  gap,
  progress
}: {
  gear: HeroGear
  gap: number
  progress: SharedValue<number>
}): React.ReactElement {
  const theme = useTheme()
  const target = theme.rem(TARGET_REM)
  return (
    <SlideSlot
      shown={gear.shown}
      width={target}
      height={target}
      openMargin={gap - (target - theme.rem(DISC_REM))}
      alignSelf="flex-start"
      progress={progress}
    >
      <View testID={gear.testID}>
        <SettingsGear
          label={gear.label}
          onPress={() => {
            gear.onPress?.()
          }}
        />
      </View>
    </SlideSlot>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    alignSelf: 'flex-start',
    flexShrink: 0
  },
  // Each piece holds its own gap, so one that is absent leaves none.
  beside: { paddingRight: theme.rem(theme.spaceSmRem) },
  stack: { alignItems: 'flex-end' },
  under: { alignSelf: 'flex-end', paddingTop: theme.rem(theme.spaceXsRem) }
}))
