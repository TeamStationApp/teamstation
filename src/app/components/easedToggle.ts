import { useLayoutEffect, useRef } from 'react'
import {
  ReduceMotion,
  type SharedValue,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import { easeOutCubic } from './stateMotion'

/** How long a choice takes to fill, and to empty, a little faster. */
const FILL_MS = 160
const EMPTY_MS = 120

/**
 * How far a choice is made, from 0 to 1, on the UI thread: a choice, a chip or
 * a switch takes every colour of its own from this one value
 * (`interpolateColor`), so they arrive together. It stands at once where it is
 * first drawn. A colour that eases is a fade, so Reduce Motion keeps it.
 */
export function useEasedToggle(on: boolean): SharedValue<number> {
  const progress = useSharedValue(on ? 1 : 0)
  const last = useRef(on)
  useLayoutEffect(() => {
    if (last.current === on) return
    last.current = on
    progress.value = withTiming(on ? 1 : 0, {
      duration: on ? FILL_MS : EMPTY_MS,
      easing: easeOutCubic,
      reduceMotion: ReduceMotion.Never
    })
  }, [on, progress])
  return progress
}

/**
 * A colour at no opacity, for a fill that comes from nothing: it does not pass
 * through grey on the way, as `transparent`, a clear black, does.
 */
export function clearOf(color: string): string {
  return /^#[\da-f]{6}$/i.test(color) ? `${color}00` : 'transparent'
}
