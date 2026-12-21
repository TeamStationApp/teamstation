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

/**
 * What `node` says, without the old words that still fade out over the new
 * ones in it.
 */
export function wordsOf(node: Element): string {
  const now = node.cloneNode(true) as Element
  for (const old of now.querySelectorAll('[aria-hidden="true"]')) old.remove()
  return now.textContent ?? ''
}

/** Whether `node` is in a copy that is leaving: still drawn, out of reach. */
export function leaves(node: Element): boolean {
  let at = node.closest<HTMLElement>('[aria-hidden="true"]')
  while (at != null) {
    if (at.style.opacity !== '' && getComputedStyle(at).position === 'absolute')
      return true
    at = at.parentElement?.closest<HTMLElement>('[aria-hidden="true"]') ?? null
  }
  return false
}

/** The elements `selector` finds, but for those of a copy that is leaving. */
export const standing = <T extends HTMLElement = HTMLElement>(
  selector: string,
  root: ParentNode = document
): T[] => [...root.querySelectorAll<T>(selector)].filter(node => !leaves(node))
