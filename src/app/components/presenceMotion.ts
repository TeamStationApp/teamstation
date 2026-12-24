import { useEffect, useRef } from 'react'
import { Platform } from 'react-native'
import {
  type BaseAnimationBuilder,
  Easing,
  FadeIn,
  FadeOut,
  FadingTransition,
  ReduceMotion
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

/** `EASE_OUT` as a CSS timing function, for what the browser itself eases. */
export const EASE_OUT_CSS = 'cubic-bezier(0.2, 0.9, 0.3, 1)'

/**
 * What floats and grows from the control it belongs to (`GrowPresence`, the
 * web's menus): the size it starts at, and how long it comes and goes.
 */
export const GROW_FROM = 0.3
export const GROW_IN_MS = 160
export const GROW_OUT_MS = 120

// Each builder here is the motion the viewer's Reduce Motion setting already
// chose (`useMotionPreference`), so Reanimated's own reading of that setting
// must not skip it as well.

/** What comes in place fades in: an `Animated.View`'s `entering`. */
export const FADE_IN = FadeIn.duration(160).reduceMotion(ReduceMotion.Never)

/** What goes in place fades out, a little faster than it came: an `exiting`. */
export const FADE_OUT = FadeOut.duration(120).reduceMotion(ReduceMotion.Never)

const CROSS_FADE = FadingTransition.duration(160).reduceMotion(
  ReduceMotion.Never
)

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
