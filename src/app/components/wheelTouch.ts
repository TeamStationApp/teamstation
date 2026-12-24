export interface WheelTouch {
  x: number
  y: number
  time: number
  /** Where the wheel stood, in numbers from N/A, when the finger came down. */
  index: number
  centered: boolean
  axis: 'horizontal' | 'vertical' | null
  /** The wheel was still gliding; the touch only stopped it. */
  moving?: boolean
}

/** The distance between neighbouring numbers, the same on every screen. */
export const WHEEL_PITCH = 40

/**
 * How many numbers show: seven, or five on a screen too narrow for seven and
 * a side margin each side.
 */
export function wheelCells(screenWidth: number, margin: number): 5 | 7 {
  return screenWidth < 7 * WHEEL_PITCH + 2 * margin ? 5 : 7
}

/**
 * UIKit's normal deceleration: a released wheel keeps 0.998 of its speed each
 * millisecond, as a `UIPickerView` does.
 */
export const WHEEL_DECELERATION = 0.998

/** How far a release at `velocity` (points a second) carries before it stops. */
export function decayDistance(velocity: number): number {
  return velocity / 1000 / -Math.log(WHEEL_DECELERATION)
}

/** The release velocity whose decay comes to rest exactly `distance` away. */
export function landingVelocity(distance: number): number {
  return distance * 1000 * -Math.log(WHEEL_DECELERATION)
}

/**
 * The number a wheel at `offset` points, released at `velocity`, comes to
 * rest on: where its decay would stop, snapped to the nearest number and
 * held to the scale.
 */
export function restIndex(
  offset: number,
  velocity: number,
  limit: number
): number {
  const projected = Math.round((offset + decayDistance(velocity)) / WHEEL_PITCH)
  return Math.min(limit, Math.max(0, projected))
}

/**
 * A drag past either end moves the wheel less the further it goes, as a
 * scroll view's edge does, and never more than `dimension` past it.
 */
export function rubberBand(
  offset: number,
  limit: number,
  dimension: number
): number {
  'worklet'
  const end = limit * WHEEL_PITCH
  const over = offset < 0 ? -offset : offset - end
  if (over <= 0) return offset
  const band = (1 - 1 / ((over * 0.55) / dimension + 1)) * dimension
  return offset < 0 ? -band : end + band
}

/**
 * A number's size and brightness by its distance from the centre, in
 * numbers: full at the centre, 0.7 and 0.35 from `edge` numbers out.
 */
export function numberLook(
  distance: number,
  edge: number
): { scale: number; opacity: number } {
  'worklet'
  const t = Math.min(1, Math.abs(distance) / edge)
  return { scale: 1 - 0.3 * t, opacity: 1 - 0.65 * t }
}

export function gestureAxis(
  touch: WheelTouch,
  x: number,
  y: number
): WheelTouch['axis'] {
  if (touch.axis != null) return touch.axis
  const dx = Math.abs(x - touch.x)
  const dy = Math.abs(y - touch.y)
  if (Math.max(dx, dy) < 5) return null
  return dx > dy ? 'horizontal' : 'vertical'
}

/**
 * Where a drag from `touch` to `x`, released at `velocity` (points a second,
 * positive to the right), comes to rest: a fixed pitch, so the same drag
 * moves the same number of steps on every screen.
 */
export function dragIndex(
  touch: WheelTouch,
  x: number,
  limit: number,
  velocity = 0
): number {
  return restIndex(touch.index * WHEEL_PITCH + touch.x - x, -velocity, limit)
}

export function directEntryOnRelease(
  touch: WheelTouch,
  x: number,
  y: number,
  time: number
): boolean {
  return (
    touch.centered &&
    touch.moving !== true &&
    gestureAxis(touch, x, y) == null &&
    time - touch.time >= 100
  )
}
