import type React from 'react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Platform, type ViewStyle } from 'react-native'
import type Animated from 'react-native-reanimated'
import {
  type BaseAnimationBuilder,
  Easing,
  FadeIn,
  FadeOut,
  FadingTransition,
  type LayoutAnimationFunction,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSequence,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets'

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

/** A size easing to another, for `withTiming`. */
export const SIZE_MOTION = {
  duration: 220,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}

/** An opacity as something comes, for `withTiming`. */
export const SHOW_MOTION = {
  duration: 160,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}

/** An opacity as something goes, for `withTiming`. */
export const HIDE_MOTION = {
  duration: 120,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}

/**
 * The style of a view whose opacity eases to each `to` it is given, from
 * where it stands. It starts at its first one.
 */
export function useEasedOpacity(
  to: number,
  motion: typeof SHOW_MOTION = SHOW_MOTION
): ReturnType<typeof useAnimatedStyle> {
  const opacity = useSharedValue(to)
  const given = useRef(to)
  useLayoutEffect(() => {
    if (given.current === to) return
    given.current = to
    opacity.value = withTiming(to, motion)
  }, [to, motion, opacity])
  return useAnimatedStyle(() => ({ opacity: opacity.value }))
}

/** What comes in place fades in: an `Animated.View`'s `entering`. */
export const FADE_IN = FadeIn.duration(160).reduceMotion(ReduceMotion.Never)

/**
 * On the phones Reanimated can drop the last frames of an `exiting` and leave
 * the view as it last drew it until the app next draws something, so a fade
 * ends before its time does, with nothing left to see.
 */
export const ENDS_EARLY = (progress: number): number => {
  'worklet'
  return Math.min(1, progress * 1.5)
}

const FADE_AWAY = FadeOut.duration(120).reduceMotion(ReduceMotion.Never)

/** What goes in place fades out, a little faster than it came: an `exiting`. */
export const FADE_OUT =
  Platform.OS === 'web' ? FADE_AWAY : FADE_AWAY.easing(ENDS_EARLY)

/**
 * Draws a view nowhere in the very render that gives it, keeping its place in
 * the layout: not an opacity, which would lose to the one Reanimated holds.
 */
const OUT_OF_SIGHT: ViewStyle = { transform: [{ translateX: 100_000 }] }

/**
 * On the phones, the style of a view that what is above it moves, given in
 * place of a `layout`, which there would fade the view for a change of its
 * own size too, and never sees a move of its own parent. With Reduce Motion
 * on, as `arrangement` changes, it fades in where it now stands. `swaps` is
 * `useMovedTransition`'s.
 *
 * Android draws the render that moves the view a frame before the opacity
 * given in its commit, so there that render itself draws it out of sight,
 * and the fade starts once its opacity is known to be 0.
 */
export function useMovedFade(
  arrangement: string,
  swaps = false
): React.ComponentProps<typeof Animated.View>['style'] {
  const reduced = useMotionPreference(true)
  const opacity = useSharedValue(1)
  const [last, setLast] = useState({ arrangement, swaps, fades: 0 })
  const [seen, setSeen] = useState(0)
  let { fades } = last
  if (last.arrangement !== arrangement || last.swaps !== swaps) {
    if (
      last.arrangement !== arrangement &&
      Platform.OS !== 'web' &&
      (reduced || swaps || last.swaps)
    )
      fades += 1
    setLast({ arrangement, swaps, fades })
  }
  const waits = Platform.OS === 'android' && seen !== fades
  useLayoutEffect(() => {
    if (fades === 0) return
    if (!waits) {
      opacity.value = 0
      opacity.value = withTiming(1, SHOW_MOTION)
      return
    }
    scheduleOnUI(() => {
      'worklet'
      opacity.value = 0
      // Drawn in the next frame; it may be in sight again in the one after.
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          scheduleOnRN(setSeen, fades)
        })
      })
    })
  }, [fades, waits, opacity])
  const faded = useAnimatedStyle(() => ({ opacity: opacity.value }))
  return waits ? [faded, OUT_OF_SIGHT] : faded
}

// On the web it fades out in the first fifth of its time and in over the last
// two: long enough for either to be seen as a fade.
const WEB_CROSS_FADE = FadingTransition.duration(250).reduceMotion(
  ReduceMotion.Never
)

const HALF_FADE = { duration: 125, reduceMotion: ReduceMotion.Never }
const AT_ONCE = { duration: 0, reduceMotion: ReduceMotion.Never }

/**
 * The same on the phones: out where it was, then in where it goes. Not
 * Reanimated's `FadingTransition`, which asks the phone's own setting whether
 * its view waits for the fade out before it moves, so with Reduce Motion on
 * as the app started it moved first and then blinked.
 */
export const PHONE_CROSS_FADE: LayoutAnimationFunction = values => {
  'worklet'
  const later = (to: number): number =>
    withDelay(HALF_FADE.duration, withTiming(to, AT_ONCE), ReduceMotion.Never)
  return {
    initialValues: {
      opacity: 1,
      originX: values.currentOriginX,
      originY: values.currentOriginY,
      width: values.currentWidth,
      height: values.currentHeight
    },
    animations: {
      opacity: withSequence(
        ReduceMotion.Never,
        withTiming(0, HALF_FADE),
        withTiming(1, HALF_FADE)
      ),
      originX: later(values.targetOriginX),
      originY: later(values.targetOriginY),
      width: later(values.targetWidth),
      height: later(values.targetHeight)
    }
  }
}

/** What `useMovedTransition` gives a view for its `layout`. */
export type MovedTransition = BaseAnimationBuilder | LayoutAnimationFunction

/**
 * The `layout` of a view that what comes and goes above it moves, keeping its
 * own size. Moving, it needs none: what comes and goes eases its own height
 * (`Reveal`), and this view goes along through the layout. With Reduce
 * Motion on, it fades out where it was and in where it goes. On the web that
 * transition draws a view whose own size changed squashed, so there it is
 * given only in the render in which `arrangement`, which names what is above
 * it, changed.
 *
 * `swaps` is for what stands above it while that changes at once with motion
 * on too, by a `Reveal still`: through the render that turns it off, this
 * view fades across as with Reduce Motion.
 */
export function useMovedTransition(
  arrangement: string,
  swaps = false
): MovedTransition | undefined {
  const reduced = useMotionPreference(true)
  const last = useRef({ arrangement, swaps })
  const changed = last.current.arrangement !== arrangement
  const swapped = swaps || last.current.swaps
  useEffect(() => {
    last.current = { arrangement, swaps }
  }, [arrangement, swaps])
  if (!reduced && !swapped) return undefined
  if (Platform.OS !== 'web') return PHONE_CROSS_FADE
  return changed ? WEB_CROSS_FADE : undefined
}
