/**
 * Stands in for what a phone does with a page's `contentOffset`, and for the
 * layout jsdom has none of, where a page moves itself (`usePageKeyboard`).
 */

/** Where a node starts in its page's content, and how tall it is. */
export interface Placed {
  top: number
  height: number
}

/** Answers `measureLayout` from `placeOf`; call what it returns to undo it. */
export function standInLayout(
  placeOf: (node: HTMLElement) => Placed | undefined
): () => void {
  const proto = window.HTMLElement.prototype
  const real = (['offsetTop', 'offsetHeight'] as const).map(
    name => [name, Object.getOwnPropertyDescriptor(proto, name)] as const
  )
  for (const [name, key] of [
    ['offsetTop', 'top'],
    ['offsetHeight', 'height']
  ] as const)
    Object.defineProperty(proto, name, {
      configurable: true,
      get(this: HTMLElement) {
        return placeOf(this)?.[key] ?? 0
      }
    })
  return () => {
    for (const [name, own] of real)
      if (own == null) Reflect.deleteProperty(proto, name)
      else Object.defineProperty(proto, name, own)
  }
}

/** Tells every place `page` is given, a point to the pixel, as Android cuts it. */
export function hearPlaces(page: HTMLElement, tell: (y: number) => void): void {
  let last: unknown
  Object.defineProperty(page.style, 'contentOffset', {
    configurable: true,
    get: () => last,
    set: (next: { x: number; y: number }) => {
      // As `ReactScrollView.setContentOffset`: the same again moves nothing.
      const before = last as typeof next | undefined
      last = next
      if (before?.x === next.x && before.y === next.y) return
      tell(Math.floor(next.y))
    }
  })
}
