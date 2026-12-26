import React, { useEffect } from 'react'
import type { StyleProp, ViewStyle } from 'react-native'
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import { EASE_OUT } from './presenceMotion'
import { useMotionPreference } from './useMotionPreference'

/** How small the card is as it starts to come, and once it has gone. */
const SMALL = 0.96

// The card picks its motion from the viewer's setting itself
// (`useMotionPreference`), so Reanimated must not skip it as well.
const COME = {
  duration: 160,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}
const GO = { duration: 120, easing: EASE_OUT, reduceMotion: ReduceMotion.Never }

/**
 * The card of a dialog centred over a dimmed screen, inside a `Modal` that
 * fades: it grows the last little way to its size about its own centre as
 * the modal fades in, and shrinks the same way back, quicker, once it is no
 * longer `visible`. With Reduce Motion on only the modal's fade plays.
 */
export function DialogCard({
  visible = true,
  style,
  children
}: {
  visible?: boolean
  /** The card's own look: its fill, border, padding and size. */
  style?: StyleProp<ViewStyle>
  children: React.ReactNode
}): React.ReactElement {
  const reduced = useMotionPreference(true)
  const shown = useSharedValue(0)
  const still = useSharedValue(reduced)
  useEffect(() => {
    still.value = reduced
    shown.value = withTiming(visible ? 1 : 0, visible ? COME : GO)
  }, [visible, reduced, shown, still])
  const scaled = useAnimatedStyle(() => ({
    transform: [{ scale: still.value ? 1 : SMALL + (1 - SMALL) * shown.value }]
  }))
  return (
    <Animated.View accessibilityViewIsModal style={[style, scaled]}>
      {children}
    </Animated.View>
  )
}
