import type React from 'react'
import { useLayoutEffect, useRef } from 'react'
import { TextInput } from 'react-native'
import {
  interpolateColor,
  useAnimatedReaction,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import { eased } from './chatMotion'

/** The composer's field, whose placeholder's colour can be animated. */
export const ComposerInput = TextInput

function ink(field: unknown, color: string): void {
  if (field instanceof HTMLElement)
    field.style.setProperty('--placeholderTextColor', color)
}

/**
 * Brings a new placeholder in from clear to its own colour. A browser draws
 * the placeholder's colour from a property of the field's own style. What
 * this answers is spread on the field.
 */
export function usePlaceholderInk(
  field: React.RefObject<unknown>,
  words: string,
  color: string
): object {
  const shown = useSharedValue(1)
  const last = useRef(words)
  useLayoutEffect(() => {
    if (last.current === words) return
    last.current = words
    // What the shared value holds is drawn only in the next frame.
    ink(field.current, 'transparent')
    shown.value = 0
    shown.value = withTiming(1, eased(160))
  }, [words, field, shown])
  useAnimatedReaction(
    () => shown.value,
    (now, before) => {
      if (before != null && now !== before)
        ink(
          field.current,
          now === 1
            ? color
            : String(interpolateColor(now, [0, 1], ['transparent', color]))
        )
    },
    [color]
  )
  return {}
}
