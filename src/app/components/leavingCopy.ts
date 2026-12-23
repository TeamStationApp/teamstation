/**
 * In a browser Reanimated fades a copy of a view that goes: it empties the
 * view into the copy, and places that where it last saw the view. What these
 * do to the page as a view is about to go keeps that copy as the view was.
 */

/** Each element held at its size, by how many holds, with its own style's. */
const held = new Map<
  HTMLElement,
  { holds: number; height: string; width: string }
>()

/**
 * Holds what `view` is placed in at the size it has now, until the function
 * returned is called. Emptying the view would make what it stands in smaller,
 * and so could move it (a centred column, a sheet that stands on the screen's
 * foot): the copy would be placed off by as much.
 */
export function holdAround(view: HTMLElement | null): (() => void) | undefined {
  const around = view?.offsetParent
  if (!(around instanceof HTMLElement)) return undefined
  const { style } = around
  const hold = held.get(around) ?? {
    holds: 0,
    height: style.height,
    width: style.width
  }
  if (hold.holds === 0) {
    // To the fraction: a width rounded down would wrap the words in it.
    const { height, width } = around.getBoundingClientRect()
    style.height = `${height}px`
    style.width = `${width}px`
  }
  hold.holds++
  held.set(around, hold)
  return () => {
    if (--hold.holds > 0) return
    held.delete(around)
    style.height = hold.height
    style.width = hold.width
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
 * Takes the fades that have ended off everything in `view`. Each view that
 * faded in keeps its animation's name, and moved into a copy it would fade
 * in again: what stood there would vanish as the copy starts to fade out.
 */
export function endFades(view: HTMLElement | null): void {
  for (const node of view?.querySelectorAll<HTMLElement>('*') ?? [])
    if (
      node.style.animationName !== '' &&
      // Still on its way, it goes on.
      (typeof node.getAnimations !== 'function' ||
        node.getAnimations().length === 0)
    )
      node.style.animationName = ''
}
