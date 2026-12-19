import {
  Easing,
  FadeIn,
  FadeOut,
  type LayoutAnimationFunction,
  LinearTransition,
  ReduceMotion,
  withTiming
} from 'react-native-reanimated'

import { useMotionPreference } from '../useMotionPreference'

/** The capsule's ease-out (`capsuleMotion`): it slows into place and never overshoots. */
export const easeOut = Easing.out(Easing.cubic)

/** How long a view takes to travel to its new place. */
export const TRAVEL_MS = 250
/** `easeOut` for the web's own travel (`GameRuleTravel`). */
export const TRAVEL_EASE_CSS = 'cubic-bezier(0.33, 1, 0.68, 1)'
/** How long a leaving view fades out, and under Reduce Motion. */
const EXIT_MS = 140
const EXIT_REDUCED_MS = 90

/**
 * A layout animation of the origin alone: the view takes its new size at
 * once and travels to its new place, so nothing in it is stretched.
 */
const travel: LayoutAnimationFunction = values => {
  'worklet'
  const timing = {
    duration: TRAVEL_MS,
    easing: easeOut,
    reduceMotion: ReduceMotion.Never
  }
  return {
    initialValues: {
      originX: values.currentOriginX,
      originY: values.currentOriginY,
      width: values.targetWidth,
      height: values.targetHeight
    },
    animations: {
      originX: withTiming(values.targetOriginX, timing),
      originY: withTiming(values.targetOriginY, timing)
    }
  }
}

/**
 * A layout animation of the height alone, for a card whose own height
 * changes (`GameRuleHeight`, on a phone): it holds its origin and grows or
 * shrinks to its new height over the travel, so its outline moves with
 * what travels below it, both started once by the commit that moved them.
 */
const resize: LayoutAnimationFunction = values => {
  'worklet'
  return {
    initialValues: {
      originX: values.targetOriginX,
      originY: values.targetOriginY,
      width: values.targetWidth,
      height: values.currentHeight
    },
    animations: {
      height: withTiming(values.targetHeight, {
        duration: TRAVEL_MS,
        easing: easeOut,
        reduceMotion: ReduceMotion.Never
      })
    }
  }
}

/**
 * How Game Rules and its settings cards move when what they show changes: a
 * row, card or line that mounts fades in and one that unmounts fades out
 * (shorter), and what sits below travels to its new place. Reduce Motion
 * keeps the fades, which do not move anything, and drops the travel.
 * `useMotionPreference` follows the setting, so each builder ignores the
 * system's own.
 */
export interface GameRuleMotion {
  /** For a view that moves when something above it changes size. */
  layout: LinearTransition | undefined
  /**
   * For a view that moves and may change size itself (`GameRuleTravel`):
   * it travels and never scales.
   */
  travel: LayoutAnimationFunction | undefined
  /** For a view that mounts onto a showing screen. */
  entering: FadeIn
  /** For a view that unmounts from a showing screen. */
  exiting: FadeOut
  /**
   * For a view that mounts where another one is leaving: it fades in once
   * the other has faded out, so the two are never drawn over each other.
   */
  replacing: FadeIn
  /**
   * For a card that grows or shrinks its own height, on a phone
   * (`GameRuleHeight`): its height alone animates, once per change.
   */
  resizeLayout: LayoutAnimationFunction | undefined
  /**
   * How a card that grows or shrinks its own height gets there on the web
   * (`GameRuleHeight`): over `ms` (0 snaps, under Reduce Motion), and a
   * shrink waits `shrinkDelayMs` for the leaving rows to fade first, so its
   * edge never cuts through one.
   */
  resize: { ms: number; shrinkDelayMs: number }
}

export function gameRuleMotion(reducedMotion: boolean): GameRuleMotion {
  return {
    layout: reducedMotion
      ? undefined
      : LinearTransition.duration(250)
          .easing(easeOut)
          .reduceMotion(ReduceMotion.Never),
    travel: reducedMotion ? undefined : travel,
    resizeLayout: reducedMotion ? undefined : resize,
    entering: FadeIn.duration(reducedMotion ? 120 : 200).reduceMotion(
      ReduceMotion.Never
    ),
    exiting: FadeOut.duration(
      reducedMotion ? EXIT_REDUCED_MS : EXIT_MS
    ).reduceMotion(ReduceMotion.Never),
    replacing: FadeIn.duration(reducedMotion ? 120 : 200)
      .delay(reducedMotion ? EXIT_REDUCED_MS : EXIT_MS)
      .reduceMotion(ReduceMotion.Never),
    resize: {
      ms: reducedMotion ? 0 : TRAVEL_MS,
      shrinkDelayMs: reducedMotion ? EXIT_REDUCED_MS : EXIT_MS
    }
  }
}

/** Built once, so a render hands every view the same builders. */
const FULL = gameRuleMotion(false)
const REDUCED = gameRuleMotion(true)

/**
 * `gameRuleMotion` for the reader's Reduce Motion setting, followed live.
 * Its builders change only when that setting does, so a phone never
 * reconfigures a view's layout animation on an ordinary render.
 */
export function useGameRuleMotion(): GameRuleMotion {
  return useMotionPreference() ? REDUCED : FULL
}
