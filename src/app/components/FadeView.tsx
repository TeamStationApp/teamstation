import React, { useCallback, useEffect, useRef } from 'react'
import type { StyleProp, ViewStyle } from 'react-native'
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { EASE_OUT } from './presenceMotion'

// As `presenceMotion`'s fades: what comes fades in, what goes fades out a
// little faster. A fade is the motion with Reduce Motion on as well, so
// Reanimated's own reading of that setting must not skip it.
const SHOW = {
  duration: 160,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}
const HIDE = {
  duration: 120,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}

/**
 * A view that fades in where it stands as `shown` turns on and fades out where
 * it stands as it turns off, never changing its size or place: the same view
 * throughout, so what it holds stays drawn as it was until its fade ends
 * (`onHidden`), read by nobody and taking no touch while it goes. Each fade
 * starts with the first frame drawn after the change, not at the commit, so a
 * page slow to paint that frame still shows the fade from its start.
 */
export function FadeView({
  shown,
  from,
  onHidden,
  style,
  testID,
  children
}: {
  shown: boolean
  /** The opacity it is first drawn at; where `shown` puts it by default. */
  from?: number
  /** Once it has faded out, after `shown` turned off. */
  onHidden?: () => void
  style?: StyleProp<ViewStyle>
  testID?: string
  children?: React.ReactNode
}): React.ReactElement {
  const opacity = useSharedValue(from ?? (shown ? 1 : 0))
  const animated = useAnimatedStyle(() => ({ opacity: opacity.value }))
  const hidden = useRef(onHidden)
  hidden.current = onHidden
  const ended = useCallback(() => {
    hidden.current?.()
  }, [])
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      opacity.value = withTiming(shown ? 1 : 0, shown ? SHOW : HIDE, done => {
        'worklet'
        if (done === true && !shown) scheduleOnRN(ended)
      })
    })
    return () => {
      cancelAnimationFrame(frame)
    }
  }, [shown, opacity, ended])
  return (
    <Animated.View
      testID={testID}
      aria-hidden={!shown}
      style={[style, !shown && { pointerEvents: 'none' }, animated]}
    >
      {children}
    </Animated.View>
  )
}
