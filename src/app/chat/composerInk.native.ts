import type React from 'react'
import { useLayoutEffect, useRef } from 'react'
import { TextInput } from 'react-native'
import Animated, {
  interpolateColor,
  useAnimatedProps,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import { eased } from './chatMotion'

/** The composer's field, whose placeholder's colour can be animated. */
export const ComposerInput = Animated.createAnimatedComponent(TextInput)

/**
 * Brings a new placeholder in from clear to its own colour, on the UI
 * thread. What this answers is spread on the field.
 */
export function usePlaceholderInk(
  _field: React.RefObject<unknown>,
  words: string,
  color: string
): object {
  const shown = useSharedValue(1)
  const last = useRef(words)
  useLayoutEffect(() => {
    if (last.current === words) return
    last.current = words
    shown.value = 0
    shown.value = withTiming(1, eased(160))
  }, [words, shown])
  const animatedProps = useAnimatedProps(() => ({
    placeholderTextColor: interpolateColor(
      shown.value,
      [0, 1],
      ['transparent', color]
    )
  }))
  return { animatedProps }
}
