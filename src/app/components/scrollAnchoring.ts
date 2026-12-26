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
 * For a view just measured `lost` shorter, and about to be drawn at its old
 * height to ease from: measuring laid it out shorter, and a page at its end
 * was pulled back by that. The function returned, called once the view has its
 * old height again, puts the page back; none if it was not pulled.
 */
export function pulledBack(
  view: HTMLElement,
  lost: number
): (() => void) | undefined {
  const page = scrollerOf(view)
  const place = page == null ? undefined : places.get(page)
  if (page == null || place == null) return undefined
  const at = page.scrollTop
  if (at >= place || at < page.scrollHeight - page.clientHeight - 1)
    return undefined
  return () => {
    page.scrollTop = Math.min(place, at + lost)
  }
}
