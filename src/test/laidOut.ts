/**
 * Has the page lay out every view, each `height` px tall, in the commit that
 * draws it, as a browser does: jsdom lays out nothing. A view that shrinks as
 * it goes (`Reveal`) starts from the height it was laid out at. The function
 * returned puts jsdom's own back.
 */
export function laidOut(height = 20): () => void {
  const proto = window.HTMLElement.prototype
  const kept = (['offsetParent', 'offsetHeight'] as const).map(
    key => [key, Object.getOwnPropertyDescriptor(proto, key)!] as const
  )
  Object.defineProperty(proto, 'offsetParent', {
    configurable: true,
    get: () => document.body
  })
  Object.defineProperty(proto, 'offsetHeight', {
    configurable: true,
    get: () => height
  })
  return () => {
    for (const [key, own] of kept) Object.defineProperty(proto, key, own)
  }
}
