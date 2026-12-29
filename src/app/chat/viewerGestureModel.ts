/**
 * The arithmetic of a full-screen photo's gestures. All of it runs where the
 * fingers are followed, on the UI thread.
 */

/** The most a photo is enlarged, over its fitted size. */
export const MAX_ZOOM = 4
/** What two taps enlarge it to. */
export const TAP_ZOOM = 2.5
/** How far below its fitted size fingers can press it, before it goes back. */
const LEAST_ZOOM = 0.7

/** A swipe down past this many points closes. */
const CLOSE_BY = 120
/** So does one let go faster than this, in points a second. */
const CLOSE_AT = 800
/** The least a photo shrinks to as it is swiped down. */
const SHRINK = 0.85
/** The part of the window's height over which it shrinks, and the page fades. */
const FADES_OVER = 0.45

/** The most pixels a photo is decoded at to be sharp when enlarged: 64 MB. */
const MOST_PIXELS = 16e6

export interface Place {
  x: number
  y: number
}

/** The zoom of a pinch: at most `MAX_ZOOM`, and reluctant below 1. */
export function zoomOf(from: number, scale: number): number {
  'worklet'
  const zoom = from * scale
  if (zoom >= 1) return Math.min(MAX_ZOOM, zoom)
  return Math.max(LEAST_ZOOM, 1 - (1 - zoom) / 2)
}

/**
 * Where the centre of what is `size` long may be along one side of the window:
 * longer than the window, it leaves no gap at either edge, and shorter it stays
 * where it rests, as far as the window has room there.
 */
export function heldWithin(
  at: number,
  rest: number,
  size: number,
  window: number
): number {
  'worklet'
  const near = size / 2
  const far = window - size / 2
  return size > window
    ? Math.min(near, Math.max(far, at))
    : Math.min(far, Math.max(near, rest))
}

/** The centre of a photo enlarged from `before` to `after` about a point. */
export function zoomedAbout(
  centre: Place,
  about: Place,
  before: number,
  after: number
): Place {
  'worklet'
  const by = after / before
  return {
    x: about.x + (centre.x - about.x) * by,
    y: about.y + (centre.y - about.y) * by
  }
}

/** Whether a swipe let go here closes. */
export function closes(down: number, velocity: number): boolean {
  'worklet'
  return down > CLOSE_BY || (down > 0 && velocity > CLOSE_AT)
}

/** How far a swipe down has come of what fades the page: 0 to 1. */
export function dragged(down: number, height: number): number {
  'worklet'
  return Math.min(1, Math.max(0, down) / (height * FADES_OVER))
}

/** The size of what is swiped down, `part` of the way. */
export function shrunk(part: number): number {
  'worklet'
  return 1 - (1 - SHRINK) * part
}

/**
 * How many times its fitted size an enlarged photo is drawn again at, to show
 * what it holds: none where it holds no more than is on the screen already.
 */
export function sharpScale(photo: {
  /** Its own pixels. */
  width: number
  height: number
  /** Its fitted size, in points. */
  fitted: { width: number; height: number }
  /** The screen's pixels in a point. */
  density: number
}): number | undefined {
  const { fitted, density } = photo
  const across = fitted.width * density
  const down = fitted.height * density
  if (!(across > 0 && down > 0)) return undefined
  const scale = Math.min(
    MAX_ZOOM,
    Math.max(photo.width / across, photo.height / down),
    Math.sqrt(MOST_PIXELS / (across * down))
  )
  return scale > 1 ? scale : undefined
}
