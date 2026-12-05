export interface WheelTouch {
  x: number
  y: number
  time: number
  index: number
  centered: boolean
  axis: 'horizontal' | 'vertical' | null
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

/** Use the same physical cell width for drawing and for snapping the drag. */
export function dragIndex(
  touch: WheelTouch,
  x: number,
  cell: number,
  limit: number
): number {
  const offset = Math.round((touch.x - x) / cell)
  return Math.min(limit, Math.max(0, touch.index + offset))
}

export function directEntryOnRelease(
  touch: WheelTouch,
  x: number,
  y: number,
  time: number
): boolean {
  return (
    touch.centered &&
    gestureAxis(touch, x, y) == null &&
    time - touch.time >= 100
  )
}
