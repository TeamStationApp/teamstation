import { useEffect, useLayoutEffect, useRef } from 'react'
import { Platform } from 'react-native'
import {
  type BaseAnimationBuilder,
  Easing,
  FadeIn,
  FadeOut,
  FadingTransition,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import { useMotionPreference } from './useMotionPreference'

const easeOut = Easing.bezierFn(0.2, 0.9, 0.3, 1)

/**
 * Eases to a stop, with no overshoot: the app's screen transitions' curve,
 * for `withTiming`. The web plays a layout animation's builder only at a
 * constant rate or speeding up, so the builders here only fade.
 */
export const EASE_OUT = (progress: number): number => {
  'worklet'
  // A first frame can arrive a moment before the animation's start time, and
  // the curve would carry that negative progress back past the start value,
  // steeply at its start (as `capsuleMotion` clamps its own).
  return easeOut(Math.min(1, Math.max(0, progress)))
}

// Each builder here is the motion the viewer's Reduce Motion setting already
// chose (`useMotionPreference`), so Reanimated's own reading of that setting
// must not skip it as well.

/** How long `FADE_IN` takes. */
export const FADE_IN_MS = 160
/** How long `FADE_OUT` takes. */
export const FADE_OUT_MS = 120

/** What comes in place fades in: an `Animated.View`'s `entering`. */
export const FADE_IN = FadeIn.duration(FADE_IN_MS).reduceMotion(
  ReduceMotion.Never
)

/** What goes in place fades out, a little faster than it came: an `exiting`. */
export const FADE_OUT = FadeOut.duration(FADE_OUT_MS).reduceMotion(
  ReduceMotion.Never
)

const CROSS_FADE = FadingTransition.duration(160).reduceMotion(
  ReduceMotion.Never
)

/**
 * The style of a view that stands where it is as it dims and brightens: its
 * opacity eases to each new one from where it is, a little faster down than
 * up. Only opacity changes, so Reduce Motion keeps it.
 */
export function useEasedOpacity(
  to: number
): ReturnType<typeof useAnimatedStyle<{ opacity: number }>> {
  const opacity = useSharedValue(to)
  const last = useRef(to)
  useLayoutEffect(() => {
    const from = last.current
    if (from === to) return
    last.current = to
    opacity.value = withTiming(to, {
      duration: to > from ? FADE_IN_MS : FADE_OUT_MS,
      easing: EASE_OUT,
      reduceMotion: ReduceMotion.Never
    })
  }, [opacity, to])
  return useAnimatedStyle(() => ({ opacity: opacity.value }))
}

/**
 * The `layout` of a view that what comes and goes above it moves, keeping its
 * own size. Moving, it needs none: what comes and goes eases its own height
 * (`Reveal`), and this view goes along through the layout. With Reduce
 * Motion on, it fades out where it was and in where it goes. On the web that
 * transition draws a view whose own size changed squashed, so there it is
 * given only in the render in which `arrangement`, which names what is above
 * it, changed.
 */
export function useMovedTransition(
  arrangement: string
): BaseAnimationBuilder | undefined {
  const reduced = useMotionPreference(true)
  const last = useRef(arrangement)
  const changed = last.current !== arrangement
  useEffect(() => {
    last.current = arrangement
  }, [arrangement])
  if (!reduced) return undefined
  return Platform.OS !== 'web' || changed ? CROSS_FADE : undefined
}
