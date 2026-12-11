/**
 * Keeping a swipe off a screen's top and bottom edges. On Android a swipe
 * that starts or ends near the top pulls the quick-settings shade, and one
 * near the bottom is the home gesture; either leaves the app under test.
 */

/** How far, in the screen's own units, a swipe stays from the top and bottom. */
export const EDGE_MARGIN = 100

/** The part of the screen a swipe is measured against, in its own units. */
export interface SwipeScreen {
  y: number
  height: number
}

/**
 * `y` moved inside `margin` of the screen's top and bottom, or the screen's
 * middle when it is too short for both margins.
 */
export function safeY(
  y: number,
  screen: SwipeScreen,
  margin: number = EDGE_MARGIN
): number {
  const top = screen.y + margin
  const bottom = screen.y + screen.height - margin
  if (top > bottom) return Math.round(screen.y + screen.height / 2)
  return Math.min(Math.max(y, top), bottom)
}

/** A stroke's start and end, each kept off the top and bottom edges. */
export function safeStroke(
  start: number,
  end: number,
  screen: SwipeScreen,
  margin: number = EDGE_MARGIN
): [number, number] {
  return [safeY(start, screen, margin), safeY(end, screen, margin)]
}

/** A swipe in absolute coordinates, as maestro-d's `swipe` takes one. */
export interface PointSwipe {
  startX: number
  startY: number
  endX: number
  endY: number
  duration?: number
}

/** `swipe` with its start and end kept off the top and bottom edges. */
export function safeSwipe(
  swipe: PointSwipe,
  screen: SwipeScreen,
  margin: number = EDGE_MARGIN
): PointSwipe {
  const [startY, endY] = safeStroke(swipe.startY, swipe.endY, screen, margin)
  return { ...swipe, startY, endY }
}
