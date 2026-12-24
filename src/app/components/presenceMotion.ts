import { useEffect, useRef } from 'react'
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

/** `progress` from 0 to 1, for a curve that would run backwards before 0. */
const within = (progress: number): number => {
  'worklet'
  return Math.min(1, Math.max(0, progress))
}

/**
 * A fade's curve, for `withTiming`: it eases out gently, so a slow frame
 * (many rows drawn at once) still shows what fades part of the way.
 */
export const FADE_EASE = (progress: number): number => {
  'worklet'
  const left = 1 - within(progress)
  return 1 - left * left
}

/**
 * The curve what grows, shrinks or moves what is below it takes: a cubic ease
 * out, gentler at its start than `EASE_OUT`, so a slow frame does not take a
 * whole row away.
 */
export const SIZE_EASE = (progress: number): number => {
  'worklet'
  const left = 1 - within(progress)
  return 1 - left * left * left
}

// Each builder here is the motion the viewer's Reduce Motion setting already
// chose (`useMotionPreference`), so Reanimated's own reading of that setting
// must not skip it as well.

/** What comes in place fades in: an `Animated.View`'s `entering`. */
export const FADE_IN = FadeIn.duration(160).reduceMotion(ReduceMotion.Never)

/** What goes in place fades out, a little faster than it came: an `exiting`. */
export const FADE_OUT = FadeOut.duration(120).reduceMotion(ReduceMotion.Never)

/**
 * With Reduce Motion on, what another change moves fades out where it was and
 * in where it goes: a `layout`.
 */
export const CROSS_FADE = FadingTransition.duration(160).reduceMotion(
  ReduceMotion.Never
)

/** How long `MOVE_FADE` takes on a page drawn at its full rate, in ms. */
export const MOVE_FADE_MS = 320

/**
 * The same on the web for a page's cards and lines (`Moved.tsx`). The web
 * fades out in the first fifth, which must outlast two slow frames, or what
 * is redrawn as a whole page changes is seen to vanish: `CROSS_FADE`'s 32 ms
 * can fall between two. The phones fade out for half of `CROSS_FADE`. The
 * page paces it (`paceMoves`), so it is given only inside a `MoveScope`, in a
 * render that changes its arrangement.
 */
export const MOVE_FADE = FadingTransition.duration(MOVE_FADE_MS).reduceMotion(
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

/** Whether the keys two orders share (each a line of them) changed places. */
function reordered(before: string, after: string): boolean {
  if (before === after) return false
  const was = before.split(' ')
  const is = after.split(' ')
  const held = new Set(is)
  const had = new Set(was)
  return (
    was.filter(key => held.has(key)).join(' ') !==
    is.filter(key => had.has(key)).join(' ')
  )
}

/**
 * The `layout` of a row of a list whose order `order` names (its keys, a
 * space between them), in the render in which its rows changed places other
 * than by the reader's own drop: a Cancel putting the rows back slides each
 * to its place, or with Reduce Motion fades it out where it was and in where
 * it goes. Rows that only join or leave move none: their own `Reveal`s do. A
 * drop lands in its own gap, so it is given none: its handler turns `dropped`
 * on, and the commit that draws it turns it off. Not the render, which React
 * may run again before that commit.
 */
export function useReorderedTransition(
  order: string,
  dropped: { current: boolean }
): BaseAnimationBuilder | undefined {
  const reduced = useMotionPreference(true)
  const last = useRef(order)
  const changed = reordered(last.current, order)
  useEffect(() => {
    last.current = order
    dropped.current = false
  })
  if (!changed || dropped.current) return undefined
  return reduced ? CROSS_FADE : SLIDE
}
