/** How one copy a `InPlaceFade` draws stands now. */
export interface FadingCopyState {
  /** Its own opacity, 1 at rest. */
  opacity: number
  /** Leaving: drawn over the new copy, out of the flow and of reach. */
  leaving: boolean
  view: HTMLElement
}

/** The copy of a `InPlaceFade` that `node` is drawn in: the view that fades it. */
export function copyOf(node: Element): FadingCopyState {
  for (let at = node.parentElement; at != null; at = at.parentElement) {
    if (at.style.opacity === '') continue
    return {
      opacity: Number(at.style.opacity),
      leaving:
        at.getAttribute('aria-hidden') === 'true' &&
        getComputedStyle(at).position === 'absolute',
      view: at
    }
  }
  throw new Error(`"${node.textContent ?? ''}" is in no fading copy`)
}

/** How opaque `node` is drawn, through every fading copy it is in. */
export function opacityThrough(node: Element): number {
  let opacity = 1
  for (let at = node.parentElement; at != null; at = at.parentElement)
    if (at.style.opacity !== '') opacity *= Number(at.style.opacity)
  return opacity
}
