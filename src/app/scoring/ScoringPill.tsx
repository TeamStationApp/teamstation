import React, { useState } from 'react'
import { Pressable } from 'react-native'
import Animated, {
  interpolateColor,
  useAnimatedStyle
} from 'react-native-reanimated'

import { useEased } from '../components/useEased'
import { useScoringSheetTheme } from './scoringSheetTheme'

const AnimatedPressable = Animated.createAnimatedComponent(Pressable)

/** Content-sized pills wrap in their parent's flex row without shortening text. */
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
  const { accent, active, activeText, badges } = theme.scoringSurface
  const badge = badges.green
  const [pressed, setPressed] = useState(false)
  const chosen = useEased(selected)
  const filled = useEased(selected || pressed)
  const enabled = useEased(!disabled)
  const shell = useAnimatedStyle(() => ({
    borderColor: interpolateColor(chosen.value, [0, 1], [badge.border, accent]),
    backgroundColor: interpolateColor(
      filled.value,
      [0, 1],
      [badge.background, active]
    ),
    opacity: 0.4 + 0.6 * enabled.value
  }))
  const words = useAnimatedStyle(() => ({
    color: interpolateColor(chosen.value, [0, 1], [badge.text, activeText])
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
          borderWidth: 1
        },
        shell
      ]}
    >
      <Animated.Text
        style={[
          {
            fontFamily: theme.semiBoldTextFont,
            fontSize: 14,
            textAlign: 'center'
          },
          words
        ]}
      >
        {label}
      </Animated.Text>
    </AnimatedPressable>
  )
}
