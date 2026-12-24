import React, { useEffect } from 'react'
import type { Text } from 'react-native'
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import { FADE_EASE } from './presenceMotion'

/**
 * Words that fade in as they are first drawn, for what comes back where
 * something else stood: a button's label after its spinner.
 */
export function ArrivingText({
  style,
  ...rest
}: React.ComponentProps<typeof Text>): React.ReactElement {
  const opacity = useSharedValue(0)
  useEffect(() => {
    opacity.value = withTiming(1, {
      duration: 160,
      easing: FADE_EASE,
      // The viewer's Reduce Motion setting keeps a fade.
      reduceMotion: ReduceMotion.Never
    })
  }, [opacity])
  const fade = useAnimatedStyle(() => ({ opacity: opacity.value }))
  return <Animated.Text {...rest} style={[style, fade]} />
}
