/**
 * A screen point as the device driver's `tapOnPoint` takes it: `{ point:
 * 'x,y' }` in whole pixels. Mason acts on that form only; it ignores a
 * `{ x, y }` object without an error, so a tap sent that way lands nowhere.
 */
export function tapPoint(at: { x: number; y: number }): { point: string } {
  return { point: `${Math.round(at.x)},${Math.round(at.y)}` }
}
