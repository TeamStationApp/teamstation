import { useCallback, useLayoutEffect } from 'react'
import type { TextStyle, ViewStyle } from 'react-native'
import {
  type AnimatedStyle,
  interpolateColor,
  ReduceMotion,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import { EASE_OUT } from './presenceMotion'

// For a colour or an opacity, which Reduce Motion leaves alone.
const ON = { duration: 160, easing: EASE_OUT, reduceMotion: ReduceMotion.Never }
const OFF = { ...ON, duration: 120 }

/**
 * A toggle's state as a value from 0 (off) to 1 (on), for its colours: it
 * eases on, and off a little quicker. First drawn, it stands where it is.
 */
export function useEased(on: boolean): SharedValue<number> {
  const lit = useSharedValue(on ? 1 : 0)
  useLayoutEffect(() => {
    lit.value = withTiming(on ? 1 : 0, on ? ON : OFF)
  }, [on, lit])
  return lit
}

/** A pill's fill and its label's colour, easing between off and on. */
export function useEasedPill(
  on: boolean,
  fills: readonly [off: string, on: string],
  labels: readonly [off: string, on: string]
): { fill: AnimatedStyle<ViewStyle>; label: AnimatedStyle<TextStyle> } {
  const lit = useEased(on)
  const [fillOff, fillOn] = fills
  const [labelOff, labelOn] = labels
  const fill = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(lit.value, [0, 1], [fillOff, fillOn])
  }))
  const label = useAnimatedStyle(() => ({
    color: interpolateColor(lit.value, [0, 1], [labelOff, labelOn])
  }))
  return { fill, label }
}

/** How far a control is pressed, from 0 to 1, easing both ways. */
function usePress(): {
  press: { onPressIn: () => void; onPressOut: () => void }
  pressed: SharedValue<number>
} {
  const pressed = useSharedValue(0)
  const onPressIn = useCallback(() => {
    pressed.value = withTiming(1, OFF)
  }, [pressed])
  const onPressOut = useCallback(() => {
    pressed.value = withTiming(0, OFF)
  }, [pressed])
  return { press: { onPressIn, onPressOut }, pressed }
}

/**
 * The opacity of a control with no fill of its own, dimming while it is
 * pressed. `press` goes on its `Pressable`.
 */
export function usePressedDim(): {
  press: { onPressIn: () => void; onPressOut: () => void }
  dim: AnimatedStyle<ViewStyle>
} {
  const { press, pressed } = usePress()
  const dim = useAnimatedStyle(() => ({ opacity: 1 - 0.4 * pressed.value }))
  return { press, dim }
}

/**
 * A card's fill, lit while it is chosen or pressed, easing in and out of
 * both. `press` goes on the card's `Pressable`.
 */
export function usePressedFill(
  chosen: boolean,
  fills: readonly [idle: string, lit: string]
): {
  press: { onPressIn: () => void; onPressOut: () => void }
  fill: AnimatedStyle<ViewStyle>
} {
  const lit = useEased(chosen)
  const { press, pressed } = usePress()
  const [idle, active] = fills
  const fill = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(
      Math.max(lit.value, pressed.value),
      [0, 1],
      [idle, active]
    )
  }))
  return { press, fill }
}
