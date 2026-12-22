import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import {
  type AnimatedStyle,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { EASE_OUT } from './presenceMotion'
import { useMotionPreference } from './useMotionPreference'

const OUT = {
  duration: 120,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}
const IN = { duration: 160, easing: EASE_OUT, reduceMotion: ReduceMotion.Never }

/**
 * With Reduce Motion on, makes a change that moves everything in a box, such
 * as a dialog taking another height, while the box is faded out: `through`
 * fades it to nothing where it stands, makes the change, and fades it in at
 * its new place. Changes asked for meanwhile are made together, in order.
 * Moving, or when the change `moves` nothing, it is made at once.
 */
export function useFadeThrough(): {
  style: AnimatedStyle<{ opacity: number }>
  through: (moves: boolean, change: () => void) => void
} {
  const reduced = useMotionPreference(true)
  const opacity = useSharedValue(1)
  const waiting = useRef<Array<() => void>>([])
  const [turn, setTurn] = useState(0)
  const make = useCallback(() => {
    const changes = waiting.current
    waiting.current = []
    for (const change of changes) change()
    setTurn(count => count + 1)
  }, [])
  // In the commit that draws the change, so none of it shows sooner.
  useLayoutEffect(() => {
    if (turn > 0) opacity.value = withTiming(1, IN)
  }, [turn, opacity])
  const style = useAnimatedStyle(() => ({ opacity: opacity.value }))
  const through = (moves: boolean, change: () => void): void => {
    if (waiting.current.length > 0) {
      waiting.current.push(change)
      return
    }
    if (!reduced || !moves) {
      change()
      return
    }
    waiting.current.push(change)
    opacity.value = withTiming(0, OUT, done => {
      if (done === true) scheduleOnRN(make)
    })
  }
  return { style, through }
}
