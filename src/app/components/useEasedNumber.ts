import { useLayoutEffect, useRef } from 'react'
import {
  ReduceMotion,
  type SharedValue,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import { SIZE_EASE } from './presenceMotion'
import { useMotionPreference } from './useMotionPreference'

// As `Reveal` eases, beside which it moves.
const SIZE = {
  duration: 220,
  easing: SIZE_EASE,
  reduceMotion: ReduceMotion.Never
}

/**
 * A size that eases to each new value a change on the screen gives it. A new
 * `frame` (the window's own size, say) sets it at once, and so does every
 * change with Reduce Motion on.
 */
export function useEasedNumber(
  value: number,
  frame: string | number = 0
): SharedValue<number> {
  const reduced = useMotionPreference(true)
  const eased = useSharedValue(value)
  const last = useRef({ value, frame })
  useLayoutEffect(() => {
    const was = last.current
    last.current = { value, frame }
    if (was.value === value) return
    eased.value =
      reduced || was.frame !== frame ? value : withTiming(value, SIZE)
  }, [value, frame, reduced, eased])
  return eased
}
