import { useEffect, useRef } from 'react'
import { Platform } from 'react-native'
import {
  type BaseAnimationBuilder,
  Easing,
  FadeIn,
  FadeOut,
  FadingTransition,
  type LayoutAnimationFunction,
  ReduceMotion,
  withDelay,
  withSequence,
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

/** What comes in place fades in: an `Animated.View`'s `entering`. */
export const FADE_IN = FadeIn.duration(160).reduceMotion(ReduceMotion.Never)

/** What goes in place fades out, a little faster than it came: an `exiting`. */
export const FADE_OUT = FadeOut.duration(120).reduceMotion(ReduceMotion.Never)

/**
 * Out where it was, then in where it goes: 160 ms in all, as `FADE_IN`. So
 * short, each on `EASE_OUT` would be all but over in its first frame.
 */
export const MOVE_OUT = {
  duration: 70,
  easing: Easing.out(Easing.quad),
  reduceMotion: ReduceMotion.Never
}
export const MOVE_IN = { ...MOVE_OUT, duration: 90 }
export const JUMP = { duration: 0, reduceMotion: ReduceMotion.Never }

/**
 * How long all that a render moves stays unseen on the phones, with Reduce
 * Motion on: what the render's layout effects set can come this long after its
 * views are drawn.
 */
const UNSEEN = 50

/**
 * Back into sight from there: with `UNSEEN`, 160 ms in all, as `FADE_IN`.
 * `passed` is how long it has been unseen already.
 */
export function landing(passed = 0): number {
  'worklet'
  return withDelay(
    Math.max(0, UNSEEN - passed),
    withTiming(1, { ...MOVE_OUT, duration: 160 - UNSEEN }),
    ReduceMotion.Never
  )
}

/** On the phones, what comes with Reduce Motion on, with all that it moves. */
export function LAND_IN(): LayoutMove {
  'worklet'
  return {
    initialValues: { opacity: 0 },
    animations: { opacity: landing() }
  }
}

const CROSS_FADE = FadingTransition.duration(160).reduceMotion(
  ReduceMotion.Never
)

export type LayoutValues = Parameters<LayoutAnimationFunction>[0]
type LayoutMove = ReturnType<LayoutAnimationFunction>

/** At its new place and size at once. */
export function atPlace(values: LayoutValues): LayoutMove {
  'worklet'
  return {
    initialValues: {
      originX: values.targetOriginX,
      originY: values.targetOriginY,
      width: values.targetWidth,
      height: values.targetHeight
    },
    animations: { height: withTiming(values.targetHeight, JUMP) }
  }
}

/**
 * On the phones, in place of `FadingTransition`: Reanimated 4.6.0 (and 4.9.0
 * still) gives that one's `reduceMotion` to its opacity alone, so with the
 * phone's own setting on it draws the view in its new place first, and fades
 * it out and in there. This one is at its new place at once, unseen, and
 * fades in there. A view that only changed size where it stands stays seen.
 */
function landed(values: LayoutValues): LayoutMove {
  'worklet'
  const { initialValues, animations } = atPlace(values)
  if (
    Math.abs(values.targetOriginX - values.currentOriginX) < 1 &&
    Math.abs(values.targetOriginY - values.currentOriginY) < 1
  )
    return { initialValues, animations }
  return {
    initialValues: { ...initialValues, opacity: 0 },
    animations: { ...animations, opacity: landing() }
  }
}

/** The `layout` of a view: a builder of Reanimated's, or one written here. */
export type LayoutMotion = BaseAnimationBuilder | LayoutAnimationFunction

/**
 * The `layout` of a view that what comes and goes above it moves, keeping its
 * own size. Moving, it needs none: what comes and goes eases its own height
 * (`Reveal`), and this view goes along through the layout. With Reduce
 * Motion on, it fades in where it goes, on the web once it has faded out
 * where it was. There that
 * transition draws a view whose own size changed squashed, so there it is
 * given only in the render in which `arrangement`, which names what is above
 * it, changed.
 */
export function useMovedTransition(
  arrangement: string
): LayoutMotion | undefined {
  const reduced = useMotionPreference(true)
  const last = useRef(arrangement)
  const changed = last.current !== arrangement
  useEffect(() => {
    last.current = arrangement
  }, [arrangement])
  if (!reduced) return undefined
  if (Platform.OS !== 'web') return landed
  return changed ? CROSS_FADE : undefined
}
