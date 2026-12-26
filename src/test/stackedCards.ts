/** How far a view is drawn from its place by its own style. */
const shiftOf = ({ style }: HTMLElement): number =>
  Number(/translateY\((-?[\d.e-]+)px\)/.exec(style.transform)?.[1] ?? 0) +
  (style.top === '' ? 0 : Number.parseFloat(style.top))

/** The same, with what every view around it adds. */
const drawnBy = (node: HTMLElement): number => {
  let by = 0
  for (let at: HTMLElement | null = node; at != null; at = at.parentElement)
    by += shiftOf(at)
  return by
}

/**
 * How far a card's words are drawn from the card's place: every move that is
 * on it, around it or inside it, whoever makes it.
 */
export function drawnFrom(card: HTMLElement): number {
  let node = card
  while (node.firstElementChild != null)
    node = node.firstElementChild as HTMLElement
  return drawnBy(node)
}

/**
 * Has the page stack a list's cards as a browser would, each `height` tall and
 * in the order they are drawn, for every view in a card or around that card
 * alone. A view stands where its place and every move on it put it. The
 * function returned puts the page back.
 */
export function stackCards(
  cards: () => HTMLElement[],
  height: number
): () => void {
  const proto = window.HTMLElement.prototype
  Object.defineProperty(proto, 'getBoundingClientRect', {
    configurable: true,
    value(this: HTMLElement) {
      const its = cards().flatMap((card, at) =>
        card.contains(this) || this.contains(card) ? [at] : []
      )
      const one = its.length === 1
      const y = one ? its[0] * height + drawnBy(this) : 0
      const size = one ? { width: 200, height } : { width: 0, height: 0 }
      return { x: 0, y, left: 0, top: y, right: 0, bottom: y, ...size }
    }
  })
  return () => {
    Reflect.deleteProperty(proto, 'getBoundingClientRect')
  }
}

/** Whether some view around a card, short of its list, is drawn above others. */
export function raised(card: HTMLElement): boolean {
  for (let at: HTMLElement | null = card; at != null; at = at.parentElement)
    if (at.style.zIndex === '1') return true
  return false
}
