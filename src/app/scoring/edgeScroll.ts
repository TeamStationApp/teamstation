/** How close to a page's edge a held row starts it scrolling. */
export const EDGE_SCROLL_BAND = 12

/** The page's speed from that band up to its edge, in px a second. */
export const EDGE_SCROLL_SLOW = 38

/** What a row taken right past the edge adds, at its fastest. */
export const EDGE_SCROLL_EXTRA = 112

/** How far past the edge a row reaches that fastest speed. */
export const EDGE_SCROLL_DEPTH = 60

/**
 * The speed, in px a second, a page scrolls under a held row at `y` against
 * its top and bottom edges: none more than EDGE_SCROLL_BAND inside both, a
 * slow even speed from there up to the edge, so a finger at the very bottom
 * of a page that fills the screen still scrolls it, and faster the further
 * past the edge it goes. Upward is negative.
 */
export function edgeScrollVelocity(
  y: number,
  top: number,
  bottom: number
): number {
  const past = (depth: number): number =>
    EDGE_SCROLL_SLOW +
    (EDGE_SCROLL_EXTRA * Math.min(Math.max(depth, 0), EDGE_SCROLL_DEPTH)) /
      EDGE_SCROLL_DEPTH
  if (y >= bottom - EDGE_SCROLL_BAND) return past(y - bottom)
  if (y <= top + EDGE_SCROLL_BAND) return -past(top - y)
  return 0
}

/**
 * The page's offset `dtMs` after `offset` at `velocity` px a second, kept
 * between the top and `max`, the furthest the content scrolls. A page already
 * past it, scrolled into the room it makes for a keyboard, is not pulled back.
 */
export function advanceEdgeScroll(
  offset: number,
  velocity: number,
  dtMs: number,
  max: number
): number {
  'worklet'
  if (velocity === 0) return offset
  return Math.max(
    0,
    Math.min(Math.max(max, offset), offset + (velocity * dtMs) / 1000)
  )
}
