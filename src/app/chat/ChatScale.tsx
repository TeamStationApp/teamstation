import React, { useEffect, useLayoutEffect, useRef } from 'react'
import { type StyleProp, View, type ViewStyle } from 'react-native'
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { afterDrawn } from '../components/presenceMotion'
import { useMotionPreference } from '../components/useMotionPreference'
import { eased, useDrawn } from './chatMotion'

interface ChatScaleProps {
  shown: boolean
  /** The size it comes from and goes back to, as a part of its own; 1 only fades. */
  from: number
  /**
   * Fades in as it grows. Off for glass, which iOS never draws when it is
   * made under a transparent parent; glass already drawn may fade out.
   */
  fadesIn: boolean
  /**
   * What is on show when this first draws is a plain view until it goes, which
   * draws its children anew: for what a list draws many of.
   */
  plain?: boolean
  /** How long it takes to go, if not the usual time. */
  goesIn?: number
  style?: StyleProp<ViewStyle>
  testID?: string
  children: React.ReactNode
}

/**
 * A control over the page that comes by scaling up to its size, and goes by
 * scaling back as it fades out, drawn as it last was and taking no touches.
 * With Reduce Motion on it is placed at its size, and only fades. What is on
 * show when this first draws stands there at once.
 */
export function ChatScale(props: ChatScaleProps): React.ReactElement | null {
  const { shown, plain = false } = props
  const { drawn, gone } = useDrawn(shown)
  const first = useRef(true)
  useEffect(() => {
    first.current = false
  }, [])
  const stood = useRef(plain && shown)
  if (!shown) stood.current = false
  if (!drawn) return null
  if (stood.current)
    return (
      <View testID={props.testID} style={props.style}>
        {props.children}
      </View>
    )
  return <Scaled {...props} comes={shown && !first.current} onGone={gone} />
}

function Scaled(
  props: Omit<ChatScaleProps, 'plain'> & {
    comes: boolean
    onGone: () => void
  }
): React.ReactElement {
  const { shown, from, fadesIn, comes, onGone, goesIn = 120 } = props
  const reduced = useMotionPreference(true)
  const scale = useSharedValue(comes && !reduced ? from : 1)
  const opacity = useSharedValue(comes && fadesIn ? 0 : 1)
  const animated = useAnimatedStyle(() =>
    from === 1
      ? { opacity: opacity.value }
      : { opacity: opacity.value, transform: [{ scale: scale.value }] }
  )
  // What it is on its way to, where its motions run.
  const aim = useSharedValue(shown)
  const kept = useRef(props.children)
  if (shown) kept.current = props.children
  const wasShown = useRef(!comes)
  useLayoutEffect(() => {
    if (wasShown.current === shown) return
    wasShown.current = shown
    aim.value = shown
    const timing = eased(shown ? 160 : goesIn)
    // What makes it come or go can keep an Android phone from drawing for a
    // few frames, in which most of so short a motion would be over.
    afterDrawn(
      () => {
        'worklet'
        return aim.value === shown
      },
      () => {
        'worklet'
        if (shown || !reduced)
          scale.value = withTiming(shown ? 1 : from, timing)
        opacity.value = withTiming(shown ? 1 : 0, timing, done => {
          if (done === true && !shown) scheduleOnRN(onGone)
        })
      }
    )
  }, [shown, reduced, from, goesIn, scale, opacity, aim, onGone])
  return (
    <Animated.View
      testID={props.testID}
      aria-hidden={!shown}
      style={[
        props.style,
        !shown && { pointerEvents: 'none' as const },
        animated
      ]}
    >
      {kept.current}
    </Animated.View>
  )
}
