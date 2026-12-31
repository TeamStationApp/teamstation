import React from 'react'
import {
  Pressable,
  Text,
  type TextStyle,
  View,
  type ViewStyle
} from 'react-native'
import Animated, { useAnimatedStyle } from 'react-native-reanimated'

import { useEased, usePressedFill } from '../components/useEased'
import type { Theme } from '../theme/types'
import { useScoringSheetTheme } from './scoringSheetTheme'

const AnimatedPressable = Animated.createAnimatedComponent(Pressable)

/** Shared by selectable player cards and cards hosted by a roster drag target. */
export function scoringPlayerCardStyle(
  theme: Theme,
  active = false
): ViewStyle {
  return {
    minHeight: 48,
    paddingHorizontal: 8,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: theme.scoringSurface.divider,
    backgroundColor: active
      ? theme.scoringSurface.active
      : theme.scoringSurface.idle
  }
}

/** A card's own words, for one that draws them as its children. */
export const scoringPlayerCardText = (theme: Theme): TextStyle => ({
  color: theme.scoringSurface.text,
  fontFamily: theme.semiBoldTextFont,
  fontSize: 13
})

export function ScoringPlayerCard({
  label,
  name,
  selected = false,
  disabled = false,
  onPress,
  children,
  trailing,
  width
}: {
  label: string
  name?: string
  selected?: boolean
  disabled?: boolean
  onPress: () => void
  children?: React.ReactNode
  trailing?: React.ReactNode
  width?: ViewStyle['width']
}): React.ReactElement {
  const theme = useScoringSheetTheme()
  const { idle, active } = theme.scoringSurface
  // Over the box of a card with a trailing control, in that box's own fill.
  const { press, fill } = usePressedFill(selected, [idle, active])
  const box = usePressedFill(selected, [idle, active]).fill
  const enabled = useEased(!disabled)
  const lit = useAnimatedStyle(() => ({ opacity: 0.4 + 0.6 * enabled.value }))
  const card = (
    <AnimatedPressable
      {...press}
      accessibilityRole="button"
      accessibilityLabel={label}
      aria-selected={selected}
      accessibilityState={{ selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[
        scoringPlayerCardStyle(theme),
        trailing == null ? { width } : { flex: 1, minWidth: 0, borderWidth: 0 },
        fill,
        lit
      ]}
    >
      {children ?? (
        <Text style={[{ flex: 1, minWidth: 0 }, scoringPlayerCardText(theme)]}>
          {name ?? label}
        </Text>
      )}
    </AnimatedPressable>
  )
  return trailing == null ? (
    card
  ) : (
    <Animated.View
      testID={`Player card ${label}`}
      style={[
        {
          ...scoringPlayerCardStyle(theme),
          width,
          paddingHorizontal: 0,
          paddingVertical: 0,
          gap: 0,
          overflow: 'hidden'
        },
        box
      ]}
    >
      {card}
      <View
        style={{
          minHeight: 48,
          paddingHorizontal: 8,
          justifyContent: 'center',
          alignItems: 'center',
          flexShrink: 0
        }}
      >
        {trailing}
      </View>
    </Animated.View>
  )
}
