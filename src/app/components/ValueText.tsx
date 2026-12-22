import React, { useEffect } from 'react'
import type { StyleProp, TextStyle } from 'react-native'
import Animated, {
  interpolateColor,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import { useTheme } from '../theme/ThemeContext'
import { EASE_OUT } from './presenceMotion'

/** Colour only, so Reduce Motion keeps it. */
const TO_EDITABLE = {
  duration: 160,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}
const TO_FIXED = { ...TO_EDITABLE, duration: 120 }

/**
 * A table cell's value: in the link colour while a tap changes it, and in the
 * text's own while it is set elsewhere, one fading into the other.
 */
export function ValueText({
  editable,
  style,
  children
}: {
  editable: boolean
  style?: StyleProp<TextStyle>
  children: React.ReactNode
}): React.ReactElement {
  const theme = useTheme()
  const progress = useSharedValue(editable ? 1 : 0)
  useEffect(() => {
    progress.value = withTiming(
      editable ? 1 : 0,
      editable ? TO_EDITABLE : TO_FIXED
    )
  }, [editable, progress])
  const fixed = theme.primaryTextColor
  const link = theme.linkTextColor
  const colour = useAnimatedStyle(() => ({
    color: interpolateColor(progress.value, [0, 1], [fixed, link])
  }))
  return <Animated.Text style={[style, colour]}>{children}</Animated.Text>
}
