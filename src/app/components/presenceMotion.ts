import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Platform } from 'react-native'
import {
  type BaseAnimationBuilder,
  Easing,
  FadeIn,
  FadeOut,
  FadingTransition,
  LinearTransition,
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

// Each builder here is the motion the viewer's Reduce Motion setting already
// chose (`useMotionPreference`), so Reanimated's own reading of that setting
// must not skip it as well.

/** What comes in place fades in: an `Animated.View`'s `entering`. */
export const FADE_IN = FadeIn.duration(160).reduceMotion(ReduceMotion.Never)

const fadeOut = (): FadeOut =>
  FadeOut.duration(120).reduceMotion(ReduceMotion.Never)

/** What goes in place fades out, a little faster than it came: an `exiting`. */
export const FADE_OUT = fadeOut()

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

// The same curve as a factory, which the web plays as a CSS cubic-bezier
// (it plays a function it cannot read at a constant rate).
const SLIDE = LinearTransition.duration(200)
  .easing(Easing.bezier(0.2, 0.9, 0.3, 1))
  .reduceMotion(ReduceMotion.Never)

/**
 * The `layout` of a row of a list whose order `order` names, in the render
 * in which that order changed other than by the reader's own drop (`moved`
 * false): a Cancel putting the rows back slides each to its place, or with
 * Reduce Motion fades it out where it was and in where it goes. A drop
 * lands in its own gap, so it is given none.
 */
export function useReorderedTransition(
  order: string,
  dropped: boolean
): BaseAnimationBuilder | undefined {
  const reduced = useMotionPreference(true)
  const last = useRef(order)
  const changed = last.current !== order
  useEffect(() => {
    last.current = order
  }, [order])
  if (!changed || dropped) return undefined
  return reduced ? CROSS_FADE : SLIDE
}

/** What a row is drawn with, on an `Animated.View`, for it to move. */
export interface RowMotion {
  layout?: BaseAnimationBuilder
  entering?: BaseAnimationBuilder
  exiting?: BaseAnimationBuilder
}

/** The motion of a row whose box is drawn anew instead (`ReducedCrossFade`). */
const NO_MOTION: RowMotion = {}

/**
 * The motion of the rows of a box that eases its own height as one joins or
 * leaves (`Reveal` with `resizes`), all of which `order` names: one that
 * joins fades in, one that leaves fades out where it stood, and those below
 * slide to their new places inside the box. With Reduce Motion on they have
 * none.
 *
 * Call it in what goes with the rows. On the web Reanimated also fades out
 * the rows of a list that is itself taken away, as copies over whatever came
 * in its place (its `LayoutAnimationConfig` does nothing there), so there
 * the list's own fade is turned off as it goes, before its rows do.
 */
export function useRowMotion(order: string): RowMotion {
  const reduced = useMotionPreference(true)
  const layout = useReorderedTransition(order, reduced)
  // The rows of the first draw stand there at once.
  const drawn = useRef(false)
  useEffect(() => {
    drawn.current = true
  }, [])
  const [exiting] = useState(fadeOut)
  useLayoutEffect(() => {
    if (Platform.OS !== 'web') return
    exiting.reduceMotion(ReduceMotion.Never)
    return () => {
      exiting.reduceMotion(ReduceMotion.Always)
    }
  }, [exiting])
  if (reduced) return NO_MOTION
  return {
    layout,
    entering: drawn.current ? FADE_IN : undefined,
    exiting
  }
}
