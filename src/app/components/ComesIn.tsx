import React, { useEffect, useRef } from 'react'
import type { StyleProp, ViewStyle } from 'react-native'
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import { afterDrawn } from './afterDrawn'
import { EASE_OUT } from './presenceMotion'

/**
 * What takes a spinner's place, or an old page's: it fades in where it
 * stands as it is first drawn, when it `comes`. As `FADE_IN` does, but with
 * an opacity of its own: a page is drawn again and again as it opens, and on
 * the web a second draw before `FADE_IN` starts shows the view whole.
 */
export function ComesIn(props: {
  /** Read as it is first drawn: whether it fades in, or stands at once. */
  comes: boolean
  style?: StyleProp<ViewStyle>
  testID?: string
  children: React.ReactNode
}): React.ReactElement {
  const { comes, style, testID, children } = props
  const opacity = useSharedValue(comes ? 0 : 1)
  const fading = useAnimatedStyle(() => ({ opacity: opacity.value }))
  const start = useRef(comes)
  useEffect(() => {
    if (!start.current) return
    return afterDrawn(() => {
      // The same with Reduce Motion on: nothing moves.
      opacity.value = withTiming(1, {
        duration: 160,
        easing: EASE_OUT,
        reduceMotion: ReduceMotion.Never
      })
    })
  }, [opacity])
  return (
    <Animated.View testID={testID} style={[style, fading]}>
      {children}
    </Animated.View>
  )
}
