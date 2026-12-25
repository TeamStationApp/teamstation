import type { Bounds } from '../people/pinnedHeadLogic'
import type { Image } from '../streaming/surfaces/regions'

/**
 * Whether a tab strip's pill is drawn, read from a screenshot: the phone's
 * accessibility tree names the selected tab whether or not there is a pill
 * behind it, and iOS leaves out glass made under a transparent parent.
 */

/** How much darker, of 255, the pill makes the strip beside a tab's label. */
export const PILL_DARKER = 25

/**
 * How light the strip is between a tab's left edge and its label, 14 points
 * in, 0 to 255: over the pill for the selected tab, over the page for the
 * rest. The pill reaches 4 points over the tabs beside its own, so the first
 * few are left out.
 */
export function tabGround(
  screen: Image,
  tab: Bounds,
  pointsWide: number
): number {
  const scale = screen.width / pointsWide
  const middle = tab.y + tab.height / 2
  let sum = 0
  let count = 0
  for (let y = (middle - 5) * scale; y < (middle + 5) * scale; y++) {
    for (let x = (tab.x + 8) * scale; x < (tab.x + 11) * scale; x++) {
      const at = (Math.floor(y) * screen.width + Math.floor(x)) * 4
      const [red, green, blue] = screen.data.subarray(at, at + 3)
      sum += 0.299 * red + 0.587 * green + 0.114 * blue
      count++
    }
  }
  return sum / count
}

/**
 * The one tab with the pill behind it: the one whose ground is darker than
 * every other's by `PILL_DARKER`. Undefined when none is, or when fewer than
 * two tabs are whole on screen to compare.
 */
export function tabWithPill(
  screen: Image,
  tabs: Array<{ name: string; box: Bounds }>,
  pointsWide: number
): string | undefined {
  const [darkest, next] = tabs
    .filter(({ box }) => box.x >= 0 && box.x + box.width <= pointsWide)
    .map(({ name, box }) => ({
      name,
      ground: tabGround(screen, box, pointsWide)
    }))
    .sort((a, b) => a.ground - b.ground)
  if (next == null) return undefined
  return next.ground - darkest.ground >= PILL_DARKER ? darkest.name : undefined
}
