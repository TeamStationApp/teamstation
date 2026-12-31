import React, { useLayoutEffect } from 'react'
import type { StyleProp, ViewProps, ViewStyle } from 'react-native'
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import { EASE_OUT } from './presenceMotion'

/** How a button that cannot be pressed is drawn (`Button`'s own). */
const DARK = 0.5

// A fade alone, which Reduce Motion keeps.
const LIGHT = {
  duration: 160,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}
const DIM = { ...LIGHT, duration: 120 }

/**
 * Around a `Button` that is disabled and enabled while it is on show: it
 * eases between dark and lit. It is the one owner of the button's opacity, so
 * the button in it is given `style={{ opacity: 1 }}`, which takes the place
 * of the button's own dark.
 */
export function DisabledFade({
  disabled,
  fromLit = false,
  pointerEvents,
  testID,
  style,
  children
}: {
  disabled: boolean
  /**
   * Mounted disabled, it eases down from lit. For content with glass in it,
   * such as a tab strip's pill: iOS may never draw glass made under a dimmed
   * parent.
   */
  fromLit?: boolean
  pointerEvents?: ViewProps['pointerEvents']
  testID?: string
  style?: StyleProp<ViewStyle>
  children: React.ReactNode
}): React.ReactElement {
  const opacity = useSharedValue(disabled && !fromLit ? DARK : 1)
  useLayoutEffect(() => {
    opacity.value = withTiming(disabled ? DARK : 1, disabled ? DIM : LIGHT)
  }, [disabled, opacity])
  const faded = useAnimatedStyle(() => ({ opacity: opacity.value }))
  return (
    <Animated.View
      testID={testID}
      pointerEvents={pointerEvents}
      style={[style, faded]}
    >
      {children}
    </Animated.View>
  )
}
