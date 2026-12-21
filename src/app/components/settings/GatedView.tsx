import React, { useEffect } from 'react'
import type { ViewProps } from 'react-native'
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import { EASE_OUT, fromFirstFrame } from '../presenceMotion'
import { GATED_OPACITY } from './settingRowStyles'

// Opacity alone, so it is the same with Reduce Motion.
const HOLD = {
  duration: 160,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}
const FREE = { ...HOLD, duration: 120 }

/**
 * A settings row's own view: faint while the setting cannot be changed, and
 * eased there and back, so the rows of one card held together match. A row
 * first drawn held stands faint.
 */
export function GatedView({
  gated,
  style,
  ...props
}: Omit<ViewProps, 'accessibilityState' | 'aria-disabled'> & {
  gated: boolean
}): React.ReactElement {
  const opacity = useSharedValue(gated ? GATED_OPACITY : 1)
  useEffect(() => {
    opacity.value = fromFirstFrame(
      withTiming(gated ? GATED_OPACITY : 1, gated ? HOLD : FREE)
    )
  }, [gated, opacity])
  const held = useAnimatedStyle(() => ({ opacity: opacity.value }))
  return (
    <Animated.View
      {...props}
      accessibilityState={{ disabled: gated }}
      aria-disabled={gated}
      style={[style, held]}
    />
  )
}
