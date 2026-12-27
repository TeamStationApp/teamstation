/** How many want the browser's own anchoring off a scroller. */
const holds = new WeakMap<HTMLElement, number>()

/**
 * Keeps the browser from scrolling a page for a shift above the reader, until
 * told to go on.
 */
export function holdScrollAnchoring(page: HTMLElement): () => void {
  holds.set(page, (holds.get(page) ?? 0) + 1)
  page.style.overflowAnchor = 'none'
  return () => {
    const left = (holds.get(page) ?? 1) - 1
    holds.set(page, left)
    if (left === 0) page.style.overflowAnchor = ''
  }
}

/** The element a view scrolls in: the nearest one above it that does. */
export function scrollerOf(view: HTMLElement): HTMLElement | null {
  for (let node = view.parentElement; node != null; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node)
    if (overflowY === 'auto' || overflowY === 'scroll') return node
  }
  return null
}

/**
 * The same around `view` for the render being committed alone: what the
 * browser is shown while that is measured is not what it will paint. It keeps
 * the reader's place again from what the render leaves on the page.
 */
export function holdScrollThisRender(view: HTMLElement): void {
  const page = scrollerOf(view)
  if (page == null) return
  const goOn = holdScrollAnchoring(page)
  // Past every layout effect, and before the page is painted.
  queueMicrotask(() => {
    // Lays the page out while the browser still leaves it alone.
    page.getBoundingClientRect()
    goOn()
  })
}

/** Where each page stood as it last told of a scroll. */
const places = new WeakMap<EventTarget, number>()
if (typeof document !== 'undefined')
  document.addEventListener(
    'scroll',
    ({ target }) => {
      if (target instanceof HTMLElement) places.set(target, target.scrollTop)
    },
    { capture: true, passive: true }
  )

/**
 * How far a page at its end was pulled back, `most` at the most, by a render
 * that has laid it out shorter before its last word on it: a view about to be
 * drawn at its old height again, or an old copy at its old place. `putBack`,
 * called once that is done, puts the page back; the browser takes it no
 * further than its end. None if it was not pulled.
 */
export function pulledBack(
  view: HTMLElement,
  most = Infinity
): { by: number; putBack: () => void } | undefined {
  const page = scrollerOf(view)
  const place = page == null ? undefined : places.get(page)
  if (page == null || place == null) return undefined
  const at = page.scrollTop
  if (at >= place || at < page.scrollHeight - page.clientHeight - 1)
    return undefined
  const by = Math.min(place - at, most)
  return {
    by,
    putBack: () => {
      page.scrollTop = at + by
    }
  }
}
