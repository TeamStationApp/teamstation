import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Easing,
  FadeIn,
  FadeOut,
  LinearTransition,
  ReduceMotion,
  SlideInDown,
  SlideOutDown,
  withTiming,
  ZoomIn,
  ZoomOut
} from 'react-native-reanimated'

import { useMotionPreference } from './useMotionPreference'

/** How long a view takes to grow or fade in. */
export const ENTER_MS = 220
/** How long a view takes to leave: shorter than it took to come. */
export const EXIT_MS = 160
/** How long a sheet takes to slide up, as a modal's slide did. */
export const SHEET_ENTER_MS = 250
/** How long siblings take to move to their new places. */
export const MOVE_MS = 220
/** The cross-fade that stands in for spatial motion under Reduce Motion. */
export const REDUCED_MS = 120

const easeOut = Easing.out(Easing.cubic)

/**
 * The motion a surface uses when its state changes on screen
 * (`ui-state-animation`): what fades or scales in, what fades or scales
 * out, and the layout transition that moves the siblings that make room.
 * Under Reduce Motion every spatial motion becomes a short cross-fade, and
 * siblings ease to their places as briefly, never in one frame. Every builder follows
 * `reducedMotion` here rather than the system setting, so a fade still runs
 * under Reduce Motion.
 */
export interface StateMotion {
  reducedMotion: boolean
  /** A view that grows or fades in: a row, a hint, a line. */
  entering: FadeIn
  /** A view that leaves the same way, faster. */
  exiting: FadeOut
  /** A dialog with no anchor, scaling from its centre. */
  zoomIn: ZoomIn | FadeIn
  zoomOut: ZoomOut | FadeOut
  /** A sheet, sliding up from the bottom edge and back down. */
  slideUp: SlideInDown | FadeIn
  slideDown: SlideOutDown | FadeOut
  /**
   * Siblings of a view that comes or goes; under Reduce Motion a move as
   * short as the cross-fade.
   */
  layout: LinearTransition
  /** A colour or a number easing to `target` on the UI thread. */
  timing: <T extends number | string>(target: T) => T
}

export function stateMotion(reducedMotion: boolean): StateMotion {
  const never = ReduceMotion.Never
  const enterMs = reducedMotion ? REDUCED_MS : ENTER_MS
  const exitMs = reducedMotion ? REDUCED_MS : EXIT_MS
  return {
    reducedMotion,
    entering: FadeIn.duration(enterMs).reduceMotion(never),
    exiting: FadeOut.duration(exitMs).reduceMotion(never),
    zoomIn: reducedMotion
      ? FadeIn.duration(REDUCED_MS).reduceMotion(never)
      : ZoomIn.duration(ENTER_MS).easing(easeOut).reduceMotion(never),
    zoomOut: reducedMotion
      ? FadeOut.duration(REDUCED_MS).reduceMotion(never)
      : ZoomOut.duration(EXIT_MS).reduceMotion(never),
    slideUp: reducedMotion
      ? FadeIn.duration(REDUCED_MS).reduceMotion(never)
      : SlideInDown.duration(SHEET_ENTER_MS)
          .easing(easeOut)
          .reduceMotion(never),
    slideDown: reducedMotion
      ? FadeOut.duration(REDUCED_MS).reduceMotion(never)
      : SlideOutDown.duration(EXIT_MS).reduceMotion(never),
    // Under Reduce Motion siblings still do not snap: they ease to their
    // places in the cross-fade's time.
    layout: LinearTransition.duration(reducedMotion ? REDUCED_MS : MOVE_MS)
      .easing(easeOut)
      .reduceMotion(never),
    timing: target => {
      'worklet'
      return withTiming(target, {
        duration: reducedMotion ? REDUCED_MS : ENTER_MS,
        easing: easeOut,
        reduceMotion: never
      })
    }
  }
}

/** The motion for this view, following Reduce Motion live. */
export function useStateMotion(): StateMotion {
  const reducedMotion = useMotionPreference(true)
  // The same motion from one render to the next, so an effect that eases a
  // value when its state changes runs only then, not on every render.
  return useMemo(() => stateMotion(reducedMotion), [reducedMotion])
}

/**
 * Whether an overlay that is closing is still drawn: true while `open`, and
 * for `exitMs` after it turns false, so its exit can run before the modal
 * holding it goes. The caller's own state settles at the tap; only the
 * drawing lags.
 */
export function usePresence(open: boolean, exitMs = EXIT_MS): boolean {
  const [present, setPresent] = useState(open)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => {
    clearTimeout(timer.current)
    if (open) {
      setPresent(true)
      return
    }
    timer.current = setTimeout(() => {
      setPresent(false)
    }, exitMs)
    return () => {
      clearTimeout(timer.current)
    }
  }, [open, exitMs])
  return open || present
}

/**
 * The last value that was not `undefined` or `null`, so a closing overlay
 * keeps drawing what it showed while it leaves.
 */
export function useLastDefined<T>(value: T | undefined | null): T | undefined {
  const last = useRef<T | undefined>(undefined)
  if (value != null) last.current = value
  return value ?? last.current
}

/**
 * An overlay's subject while it is open, and while it leaves after it has
 * been cleared; `undefined` once it has gone. Draw the overlay while this
 * is set, and tell it `visible` from the subject itself.
 */
export function useHeld<T>(
  value: T | undefined | null,
  exitMs = EXIT_MS
): T | undefined {
  const present = usePresence(value != null, exitMs)
  const last = useLastDefined(value)
  return present ? last : undefined
}

/**
 * `value`, `ms` after it last changed: for a surface that must finish one
 * motion (controls fading out, a column sliding away) before its rows are
 * drawn the other way. The caller's own state settles at the tap.
 */
export function useLagged<T>(value: T, ms = EXIT_MS): T {
  const [lagged, setLagged] = useState(value)
  useEffect(() => {
    if (Object.is(value, lagged)) return
    const timer = setTimeout(() => {
      setLagged(value)
    }, ms)
    return () => {
      clearTimeout(timer)
    }
  }, [value, lagged, ms])
  return lagged
}
