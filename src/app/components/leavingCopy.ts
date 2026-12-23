import { Platform } from 'react-native'

/**
 * In a browser Reanimated fades a copy of a view that goes: it empties the
 * view into the copy, and places that where it last saw the view. What these
 * do to the page as a view is about to go keeps that copy as the view was.
 */

/** Each element held at its size, by how many holds, with its own style's. */
const held = new Map<
  HTMLElement,
  { holds: number; contain: string; height: string; width: string }
>()

/**
 * Holds what `view` is placed in at the size it has now, until the function
 * returned is called. Emptying the view would make what it stands in smaller,
 * and so could move it (a centred column, a sheet that stands on the screen's
 * foot): the copy would be placed off by as much. Nor may what is around it
 * scroll to the copy: Reanimated first puts that as far down in it as it is
 * down the window, and where scroll bars take room the one that came for it
 * would narrow the page, and move a held cell to its grid's next row.
 */
export function holdAround(view: HTMLElement | null): (() => void) | undefined {
  const around = view?.offsetParent
  if (!(around instanceof HTMLElement)) return undefined
  const { style } = around
  const hold = held.get(around) ?? {
    holds: 0,
    contain: style.contain,
    height: style.height,
    width: style.width
  }
  if (hold.holds === 0) {
    // To the fraction: a width rounded down would wrap the words in it.
    const { height, width } = around.getBoundingClientRect()
    style.height = `${height}px`
    style.width = `${width}px`
    style.contain = 'paint'
  }
  hold.holds++
  held.set(around, hold)
  return () => {
    if (--hold.holds > 0) return
    held.delete(around)
    style.height = hold.height
    style.width = hold.width
    style.contain = hold.contain
  }
}

/** The copy a view that went fades in, while it does. */
function copyOf(view: HTMLElement | null): HTMLElement | undefined {
  const left: (HTMLElement & { dummyClone?: HTMLElement }) | null = view
  return left?.dummyClone
}

/**
 * Puts the copy `view` left back to `left` in the window, where the view
 * stood. The copy keeps its distance from the left edge of what it stands in,
 * which moves when that is drawn from the right and takes another width.
 */
export function keepAcross(view: HTMLElement | null, left: number): void {
  const copy = copyOf(view)
  if (copy == null) return
  const off = left - copy.getBoundingClientRect().left
  if (Math.abs(off) > 0.5)
    copy.style.left = `${Number.parseFloat(copy.style.left) + off}px`
}

/**
 * Hides the copy `view` left, for what it showed has come back in its place.
 * Reanimated still takes the copy away as its fade ends.
 */
export function hideCopy(view: HTMLElement | null): void {
  const copy = copyOf(view)
  if (copy != null) copy.style.visibility = 'hidden'
}

/**
 * Puts an end to the fades and moves inside `box`: Reanimated leaves each one's
 * name on what it moved, and what it moves into its copy of the box, as that
 * goes, would start over.
 */
export function endInside(box: HTMLElement | null | undefined): void {
  for (const node of box?.querySelectorAll<HTMLElement>(
    '[style*="animation"]'
  ) ?? [])
    node.style.animationName = ''
}

/**
 * For the view of something that is drawn while it goes: on the web it is
 * `inert` from the render that takes it away, so no Tab, key, click or screen
 * reader reaches what is in it. Spread on that view. The phones have no such
 * thing, and need only `pointerEvents` and `aria-hidden`, which the view sets
 * itself.
 */
export function useLeavingCopy(leaving: boolean): { inert?: true } {
  return leaving && Platform.OS === 'web' ? { inert: true } : {}
}
