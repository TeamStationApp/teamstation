/**
 * One mounted copy of a control, as the page measures it: its centre, whether
 * that centre is inside the window, whether a tap there reaches the copy (no
 * other element lies over it), and whether it shows at all.
 */
export interface ControlCopy {
  x: number
  y: number
  onScreen: boolean
  reached: boolean
  shows: boolean
}

/** What to do next: tap a point, scroll copy `scroll` into view, or give up. */
export type ControlChoice =
  { tap: { x: number; y: number } } | { scroll: number } | null

/**
 * Which copy of a control a scorer's tap goes to. A sheet can keep a copy
 * mounted under another, off the screen: a tap at its centre lands outside
 * the window, which the device driver refuses. So only a copy on the screen
 * that a tap reaches is tapped, the newest first; otherwise the newest copy
 * that shows is scrolled into view to be measured again; and a control with
 * no copy that shows is not tapped at all.
 */
export function chooseControlCopy(copies: ControlCopy[]): ControlChoice {
  for (let i = copies.length - 1; i >= 0; i--) {
    const copy = copies[i]
    if (copy.onScreen && copy.reached) return { tap: { x: copy.x, y: copy.y } }
  }
  for (let i = copies.length - 1; i >= 0; i--)
    if (copies[i].shows) return { scroll: i }
  return null
}
