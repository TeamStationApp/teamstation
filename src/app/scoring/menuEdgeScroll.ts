/**
 * How a finger held near the top or bottom of a menu too tall for its place
 * scrolls it: the same on the phone, on the UI thread (`DropMenuView`), and
 * in the browser (`useEdgeScroll`). The list moves by the time that has
 * passed, not by the frame, so a late frame shows it where it would be anyway.
 */

/** How near an end of the list the finger scrolls it. */
const EDGE = 40
/** Points it scrolls in a millisecond. */
const SPEED = 0.3125

/** Where a list shows its rows, and how tall they are together. */
export interface EdgeList {
  x: number
  y: number
  width: number
  height: number
  content: number
}

/** Whether its rows are taller than the place they show in. */
export function overflows(list: EdgeList): boolean {
  'worklet'
  return list.content - list.height >= 1
}

/** How fast a finger held at a point scrolls the list: up is negative. */
export function edgeSpeed(list: EdgeList, x: number, y: number): number {
  'worklet'
  if (
    !overflows(list) ||
    x < list.x ||
    x > list.x + list.width ||
    y < list.y ||
    y > list.y + list.height
  )
    return 0
  // In a very short list the two ends leave a third between them.
  const edge = Math.min(EDGE, list.height / 3)
  if (y > list.y + list.height - edge) return SPEED
  return y < list.y + edge ? -SPEED : 0
}

/** Where the list is after `elapsed` ms at `speed`, never past its ends. */
export function edgeScrolled(
  list: EdgeList,
  from: number,
  speed: number,
  elapsed: number
): number {
  'worklet'
  return Math.max(
    0,
    Math.min(list.content - list.height, from + speed * elapsed)
  )
}

/** Which row is at `y` of the content, by the rows' tops in order. */
export function rowUnder(tops: readonly number[], y: number): number {
  'worklet'
  let row = -1
  for (const top of tops) if (top <= y) row++
  return row
}
