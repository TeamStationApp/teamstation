import React, { useEffect, useState } from 'react'
import { Pressable } from 'react-native'
import Animated, {
  useAnimatedStyle,
  useSharedValue
} from 'react-native-reanimated'

import { useTheme } from '../theme/ThemeContext'
import { getButtonStyles } from './Button'
import { useStateMotion } from './stateMotion'

const AnimatedPressable = Animated.createAnimatedComponent(Pressable)

/**
 * A compact `Button` that says by its `kind` whether it is the one chosen:
 * its fill and its label's colour ease from one kind to the other
 * (`ui-state-animation`), on the UI thread, and from wherever they are when it
 * changes again half-way. It is one view throughout, so it takes every press,
 * and keeps the focus and its place for assistive technology while it eases.
 */
export function EasedButton(props: {
  label: string
  kind: 'primary' | 'secondary'
  onPress: () => void
}): React.ReactElement {
  const { label, kind, onPress } = props
  const styles = getButtonStyles(useTheme())
  const motion = useStateMotion()
  const [pressed, setPressed] = useState(false)
  const { backgroundColor } = pressed ? styles[`${kind}Pressed`] : styles[kind]
  const { color } = styles[`${kind}Label`]
  const fill = useSharedValue(backgroundColor)
  const ink = useSharedValue(color)
  useEffect(() => {
    fill.value = motion.timing(backgroundColor)
    ink.value = motion.timing(color)
  }, [backgroundColor, color, fill, ink, motion])
  const filled = useAnimatedStyle(() => ({ backgroundColor: fill.value }))
  const inked = useAnimatedStyle(() => ({ color: ink.value }))
  return (
    <AnimatedPressable
      accessibilityRole="button"
      testID="settings-pill-button"
      onPress={onPress}
      onPressIn={() => {
        setPressed(true)
      }}
      onPressOut={() => {
        setPressed(false)
      }}
      style={[
        styles.base,
        styles.raised,
        pressed && styles.lowered,
        styles.compact,
        filled
      ]}
    >
      <Animated.Text
        numberOfLines={1}
        style={[styles.label, styles.compactLabel, inked]}
      >
        {label}
      </Animated.Text>
    </AnimatedPressable>
  )
}
