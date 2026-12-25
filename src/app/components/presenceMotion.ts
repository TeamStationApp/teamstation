import { useEffect, useLayoutEffect, useRef } from 'react'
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

import { beginTurn, inTurn } from './turnClock'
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
 * On the phones, what comes and goes with Reduce Motion on where other views
 * change places for it: gone before any of them is drawn in its new place,
 * and coming only then, so that no two are seen over each other.
 */
export function TURN_IN(): LayoutMove {
  'worklet'
  return {
    initialValues: { opacity: 0 },
    animations: {
      opacity: inTurn(
        withDelay(MOVE_OUT.duration, withTiming(1, MOVE_IN), ReduceMotion.Never)
      )
    }
  }
}
export function TURN_OUT(): LayoutMove {
  'worklet'
  return {
    initialValues: { opacity: 1 },
    animations: { opacity: inTurn(withTiming(0, MOVE_OUT)) }
  }
}

const CROSS_FADE = FadingTransition.duration(160).reduceMotion(
  ReduceMotion.Never
)

type Values = Parameters<LayoutAnimationFunction>[0]
type LayoutMove = ReturnType<LayoutAnimationFunction>

/** Drawn at its old place and size until all that moves has faded out. */
function held(values: Values): LayoutMove {
  'worklet'
  const then = (to: number): number =>
    inTurn(
      withDelay(MOVE_OUT.duration, withTiming(to, JUMP), ReduceMotion.Never)
    )
  return {
    initialValues: {
      originX: values.currentOriginX,
      originY: values.currentOriginY,
      width: values.currentWidth,
      height: values.currentHeight
    },
    animations: {
      originX: then(values.targetOriginX),
      originY: then(values.targetOriginY),
      width: then(values.targetWidth),
      height: then(values.targetHeight)
    }
  }
}

/**
 * On the phones, in place of `FadingTransition`: Reanimated 4.6.0 (and 4.9.0
 * still) gives that one's `reduceMotion` to its opacity alone, so with the
 * phone's own setting on it draws the view in its new place first, and fades
 * it out and in there. Once a release passes it on to the place and the size
 * too, `CROSS_FADE` can serve the phones again. A view that only changed size
 * where it stands stays seen.
 */
function crossFaded(values: Values): LayoutMove {
  'worklet'
  const { initialValues, animations } = held(values)
  if (
    Math.abs(values.targetOriginX - values.currentOriginX) < 1 &&
    Math.abs(values.targetOriginY - values.currentOriginY) < 1
  )
    return { initialValues, animations }
  return {
    initialValues: { ...initialValues, opacity: 1 },
    animations: {
      ...animations,
      opacity: inTurn(
        withSequence(
          ReduceMotion.Never,
          withTiming(0, MOVE_OUT),
          withTiming(1, MOVE_IN)
        )
      )
    }
  }
}

/** The `layout` of a view: a builder of Reanimated's, or one written here. */
export type LayoutMotion = BaseAnimationBuilder | LayoutAnimationFunction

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
): LayoutMotion | undefined {
  const reduced = useMotionPreference(true)
  const last = useRef(arrangement)
  const changed = last.current !== arrangement
  useLayoutEffect(() => {
    if (changed && reduced) beginTurn()
  })
  useEffect(() => {
    last.current = arrangement
  }, [arrangement])
  if (!reduced) return undefined
  if (Platform.OS !== 'web') return crossFaded
  return changed ? CROSS_FADE : undefined
}

/**
 * On the phones, the `layout` of a box that holds what comes, goes and moves:
 * with Reduce Motion on it keeps its size until what it holds has faded out.
 */
export function useHeldLayout(): LayoutMotion | undefined {
  const reduced = useMotionPreference(true)
  return reduced && Platform.OS !== 'web' ? held : undefined
}
