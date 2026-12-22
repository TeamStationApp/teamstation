import React, { useEffect } from 'react'
import type { LayoutChangeEvent, View } from 'react-native'
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import { EASE_OUT } from './presenceMotion'

const ARRIVE = {
  duration: 160,
  easing: EASE_OUT,
  // It is the motion Reduce Motion asks for.
  reduceMotion: ReduceMotion.Never
}

/**
 * Fades in as it is first drawn, as `FADE_IN` does, for what is drawn again
 * at once: on the web a view with an `entering` that is drawn a second time
 * before its first frame stands there whole until the fade starts.
 */
export function FadesIn({
  ref,
  onLayout,
  children
}: {
  ref?: React.Ref<React.ComponentRef<typeof View>>
  onLayout?: (event: LayoutChangeEvent) => void
  children: React.ReactNode
}): React.ReactElement {
  const opacity = useSharedValue(0)
  useEffect(() => {
    opacity.value = withTiming(1, ARRIVE)
  }, [opacity])
  const style = useAnimatedStyle(() => ({ opacity: opacity.value }))
  return (
    <Animated.View ref={ref} onLayout={onLayout} style={style}>
      {children}
    </Animated.View>
  )
}
