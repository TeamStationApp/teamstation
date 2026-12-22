import { useEffect, useRef } from 'react'
import { Platform } from 'react-native'
import {
  type BaseAnimationBuilder,
  type CSSTransitionProperties,
  cubicBezier,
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

/** How long what comes in place takes to fade in, in milliseconds. */
export const FADE_IN_MS = 160

/** How long what goes in place takes to fade out: a little less. */
export const FADE_OUT_MS = 120

/** What comes in place fades in: an `Animated.View`'s `entering`. */
export const FADE_IN = FadeIn.duration(FADE_IN_MS).reduceMotion(
  ReduceMotion.Never
)

/** What goes in place fades out, a little faster than it came: an `exiting`. */
export const FADE_OUT = FadeOut.duration(FADE_OUT_MS).reduceMotion(
  ReduceMotion.Never
)

/**
 * A look that changes where it stands (a toggle's colours, a row dimmed while
 * its pick is sent): a Reanimated CSS transition of the properties named,
 * `FADE_IN_MS` on `EASE_OUT`'s curve, on the UI thread natively and as a CSS
 * transition on the web. It only blends, so it is the motion with Reduce
 * Motion on as well. For an `Animated` view's style.
 */
export function stateTransition(
  ...properties: Array<'opacity' | 'backgroundColor' | 'borderColor' | 'color'>
): CSSTransitionProperties {
  return {
    // `color` is a text's own, which Reanimated's type of a property common
    // to every style leaves out; it transitions on a text all the same.
    transitionProperty:
      properties as CSSTransitionProperties['transitionProperty'],
    transitionDuration: FADE_IN_MS,
    transitionTimingFunction: cubicBezier(0.2, 0.9, 0.3, 1)
  }
}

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
