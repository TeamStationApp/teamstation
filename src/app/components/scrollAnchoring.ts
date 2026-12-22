/** The nearest element above a node that scrolls. */
export function scrollerAbove(from: HTMLElement | null): HTMLElement | null {
  for (let node = from; node != null; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node)
    if (overflowY === 'auto' || overflowY === 'scroll') return node
  }
  return null
}

/** How many hold each scroller's own anchoring off. */
const anchorHolds = new WeakMap<HTMLElement, number>()

/**
 * Keeps the browser's own scroll anchoring off a scroller until every hold on
 * it is let go: for a page something else already keeps in place, which the
 * browser would otherwise move a second time.
 */
export function holdScrollAnchoring(element: HTMLElement): () => void {
  anchorHolds.set(element, (anchorHolds.get(element) ?? 0) + 1)
  element.style.overflowAnchor = 'none'
  return () => {
    const left = (anchorHolds.get(element) ?? 1) - 1
    anchorHolds.set(element, left)
    if (left === 0) element.style.overflowAnchor = ''
  }
}
