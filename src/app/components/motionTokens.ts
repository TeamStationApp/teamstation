/**
 * The app's motion times and easings, apart from Reanimated: what draws on a
 * frame loop of its own, as the 3D field does, takes them from here. Every
 * other view takes them from `stateMotion`.
 */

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
/** The most of an animation one frame may use up: 30 frames a second. */
export const FRAME_CAP_MS = 34

/**
 * Cubic ease out for `withTiming`, held at its ends. On the web a timing
 * started late in a busy frame takes its start from the clock, and the next
 * frame's time can come before it: Reanimated then eases at a negative
 * time, and an ease out of a negative time runs backwards, so a view moved
 * the wrong way for a frame before easing where it was going.
 */
export function easeOutCubic(t: number): number {
  'worklet'
  const x = t < 0 ? 0 : t > 1 ? 1 : t
  return 1 - (1 - x) * (1 - x) * (1 - x)
}
