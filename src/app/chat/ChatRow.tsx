import React, { useCallback, useLayoutEffect, useRef, useState } from 'react'
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { Reveal, type RevealProps } from '../components/Reveal'
import { useMotionPreference } from '../components/useMotionPreference'
import { eased } from './chatMotion'

/**
 * A row of a list whose edge cuts off what lies beyond it (`useLeaving`). It
 * comes and goes as a `Reveal` does, but with Reduce Motion on it keeps its
 * room until it has faded out: the list, shorter at once, would cut it off
 * mid-fade.
 */
export function ChatRow(
  props: RevealProps & {
    /**
     * A row above it is going. With Reduce Motion on it fades out along with
     * that row, and in at its new place once `follows` is off.
     */
    follows?: boolean
    /**
     * With Reduce Motion on, as it gives up its room: what is below the list
     * moves in this render.
     */
    onFaded?: () => void
  }
): React.ReactElement {
  const { shown = true, follows = false, onFaded, children, ...rest } = props
  const reduced = useMotionPreference(true)
  const [faded, setFaded] = useState(!shown)
  if (shown && faded) setFaded(false)
  const kept = useRef(children)
  if (shown) kept.current = children
  const opacity = useSharedValue(1)
  const animated = useAnimatedStyle(() => ({ opacity: opacity.value }))
  const givesRoom = useRef(onFaded)
  givesRoom.current = onFaded
  const fade = useCallback(() => {
    setFaded(true)
    givesRoom.current?.()
  }, [])
  const fading = reduced && !shown && !faded
  const waits = reduced && shown && follows
  const waited = useRef(false)
  useLayoutEffect(() => {
    if (fading)
      opacity.value = withTiming(0, eased(120), done => {
        if (done === true) scheduleOnRN(fade)
      })
    else if (waits) {
      waited.current = true
      opacity.value = withTiming(0, eased(120))
    } else if (shown) {
      opacity.value = waited.current ? withTiming(1, eased(160)) : 1
      waited.current = false
    }
  }, [fading, waits, shown, opacity, fade])
  return (
    <Reveal brisk {...rest} shown={shown || fading}>
      <Animated.View
        aria-hidden={!shown}
        style={[!shown && { pointerEvents: 'none' as const }, animated]}
      >
        {kept.current}
      </Animated.View>
    </Reveal>
  )
}
