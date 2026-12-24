import React, { useEffect, useRef, useState } from 'react'
import type { StyleProp, ViewStyle } from 'react-native'
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { useLeavingCopy } from './leavingCopy'
import { FADE_EASE } from './presenceMotion'

/**
 * Something that comes and goes by fading where it stands, moving nothing:
 * a field's Clear. What its first draw shows stands at once. Going, it keeps
 * its children as they last were, out of reach, and once faded draws nothing.
 * It goes at once with whatever holds it.
 */
export function FadeSlot({
  shown,
  style,
  children
}: {
  shown: boolean
  style?: StyleProp<ViewStyle>
  children: React.ReactNode
}): React.ReactElement | null {
  const opacity = useSharedValue(shown ? 1 : 0)
  const [drawn, setDrawn] = useState(shown)
  if (shown && !drawn) setDrawn(true)
  const kept = useRef(children)
  if (shown) kept.current = children
  useEffect(() => {
    opacity.value = withTiming(
      shown ? 1 : 0,
      {
        duration: shown ? 160 : 120,
        easing: FADE_EASE,
        // The viewer's Reduce Motion setting keeps a fade.
        reduceMotion: ReduceMotion.Never
      },
      finished => {
        if (finished === true && !shown) scheduleOnRN(setDrawn, false)
      }
    )
  }, [shown, opacity])
  const fade = useAnimatedStyle(() => ({ opacity: opacity.value }))
  const outOfReach = useLeavingCopy(!shown)
  if (!drawn && !shown) return null
  return (
    <Animated.View
      {...outOfReach}
      pointerEvents={shown ? undefined : 'none'}
      aria-hidden={shown ? undefined : true}
      style={[style, fade]}
    >
      {kept.current}
    </Animated.View>
  )
}
