/** What the previous framing drag did: its effective length and how far the target moved. */
export interface FramingDragMeasure {
  /** The drag's length less the touch slop the device eats, in points. */
  size: number
  /** How far the target moved in the reader, in points. */
  moved: number
}

/**
 * The device's reader movement per point of drag, from 1 to 4. A reader that
 * moved farther than the drag (an iPhone's 1.8) shortens the next drag; one
 * that moved less is not a reason to lengthen it: a Pixel's near-stall (25 px
 * for a 444 px drag) scaled up overshot a reader-tall target by 1,643 px, so
 * there the next drag keeps its unscaled length.
 */
export function framingGain(previous?: FramingDragMeasure): number {
  if (previous == null || previous.size <= 0 || previous.moved <= 0) return 1
  return Math.min(4, Math.max(1, previous.moved / previous.size))
}

/**
 * The length of the next native framing drag: what the target still has to
 * move, scaled by the previous drag's measured gain (a phone whose reader
 * moves 1.8 pt per point of drag gets a drag 1/1.8 as long; never longer), plus the touch
 * slop the device eats, kept between a minimum (shorter does not move the
 * reader) and a maximum (longer leaves the reading band). With no measure
 * yet the gain is 1, the first drag's length as before.
 */
export function framingDragSize(input: {
  remaining: number
  minimum: number
  maximum: number
  slop: number
  previous?: FramingDragMeasure
}): number {
  const { remaining, minimum, maximum, slop, previous } = input
  const scaled = Math.abs(remaining) / framingGain(previous) + slop
  return Math.min(maximum, Math.max(minimum, scaled))
}
