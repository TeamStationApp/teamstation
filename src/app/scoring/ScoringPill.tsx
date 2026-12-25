import React, { useEffect, useState } from 'react'
import { Pressable } from 'react-native'
import Animated, {
  interpolateColor,
  useAnimatedStyle,
  useSharedValue
} from 'react-native-reanimated'

import { useStateMotion } from '../components/stateMotion'
import { useScoringSheetTheme } from './scoringSheetTheme'

const AnimatedPressable = Animated.createAnimatedComponent(Pressable)

/** Content-sized pills wrap in their parent's flex row without shortening text. Its colours ease as it turns on or off. */
export function ScoringPill({
  label,
  accessibilityLabel = label,
  selected = false,
  disabled = false,
  size,
  onPress
}: {
  label: string
  accessibilityLabel?: string
  selected?: boolean
  disabled?: boolean
  size?: number
  onPress: () => void
}): React.ReactElement {
  const theme = useScoringSheetTheme()
  const surface = theme.scoringSurface
  const badge = surface.badges.green
  const motion = useStateMotion()
  const on = useSharedValue(selected ? 1 : 0)
  useEffect(() => {
    on.value = motion.timing(selected ? 1 : 0)
  }, [on, selected, motion])
  const [pressed, setPressed] = useState(false)
  const idle = pressed ? surface.active : badge.background
  const box = useAnimatedStyle(() => ({
    borderColor: interpolateColor(
      on.value,
      [0, 1],
      [badge.border, surface.accent]
    ),
    backgroundColor: interpolateColor(on.value, [0, 1], [idle, surface.active])
  }))
  const letters = useAnimatedStyle(() => ({
    color: interpolateColor(on.value, [0, 1], [badge.text, surface.activeText])
  }))
  return (
    <AnimatedPressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ selected, disabled }}
      aria-pressed={selected}
      disabled={disabled}
      onPress={onPress}
      onPressIn={() => {
        setPressed(true)
      }}
      onPressOut={() => {
        setPressed(false)
      }}
      style={[
        {
          minHeight: size ?? 44,
          width: size,
          maxWidth: '100%',
          justifyContent: 'center',
          paddingHorizontal: size == null ? 22 : 10,
          paddingVertical: 8,
          borderRadius: theme.radiusPill,
          borderWidth: 1,
          opacity: disabled ? 0.4 : 1
        },
        box
      ]}
    >
      <Animated.Text
        style={[
          {
            fontFamily: theme.semiBoldTextFont,
            fontSize: 14,
            textAlign: 'center'
          },
          letters
        ]}
      >
        {label}
      </Animated.Text>
    </AnimatedPressable>
  )
}
