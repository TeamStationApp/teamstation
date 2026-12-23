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

const FADE_IN_MS = 160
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

/** A fade under way: when it began, and the strength it began from. */
export interface FadeBegun {
  at: number
  from: number
}

/** How strong a view fading in (`begun`; undefined for one that stood) is drawn now. */
export const strengthComing = (
  begun: FadeBegun | undefined,
  now: number
): number =>
  begun == null ? 1 : Math.min(1, begun.from + (now - begun.at) / FADE_IN_MS)

/** How strong a view fading out is drawn now. */
export const strengthGoing = (begun: FadeBegun, now: number): number =>
  Math.max(0, begun.from - (now - begun.at) / FADE_OUT_MS)

/**
 * The two fades taken up part-way, from the strength (0 to 1) a view is drawn
 * at: what comes back while it was going, and what goes while it was coming.
 * For the web alone, where an animation with a delay below zero starts as far
 * in; a phone would play it from its start.
 */
export const fadeInFrom = (strength: number): typeof FADE_IN =>
  strength <= 0
    ? FADE_IN
    : FadeIn.duration(FADE_IN_MS)
        .delay(-strength * FADE_IN_MS)
        .reduceMotion(ReduceMotion.Never)
export const fadeOutFrom = (strength: number): typeof FADE_OUT =>
  strength >= 1
    ? FADE_OUT
    : FadeOut.duration(FADE_OUT_MS)
        .delay(-(1 - strength) * FADE_OUT_MS)
        .reduceMotion(ReduceMotion.Never)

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
