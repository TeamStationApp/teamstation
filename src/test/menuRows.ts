/** A web scoring menu laid out for a drag, as jsdom lays nothing out. */
export interface MenuRows {
  /** The pointer is here now. */
  at: (x: number, y: number) => void
  restore: () => void
}

const MENU = '[role="menu"]'

/**
 * Lays the row `under` names out under the pointer, 20 points square, and
 * every other row nowhere. Its panel's box is what the test gave it, or else
 * just that square; a panel with no such row keeps the box it has.
 */
export function menuRows(under: () => Element | undefined): MenuRows {
  let point = { x: 0, y: 0 }
  const proto = window.HTMLElement.prototype
  const saved = (
    ['offsetLeft', 'offsetTop', 'offsetWidth', 'offsetHeight'] as const
  ).map(name => [name, Object.getOwnPropertyDescriptor(proto, name)!] as const)
  // eslint-disable-next-line @typescript-eslint/unbound-method -- Called on each element below.
  const box = window.Element.prototype.getBoundingClientRect
  proto.getBoundingClientRect = function (this: HTMLElement): DOMRect {
    return this.matches(MENU) && this.contains(under() ?? null)
      ? new window.DOMRect(point.x - 10, point.y - 10, 20, 20)
      : box.call(this)
  }
  const place = {
    offsetLeft: (row: Element) =>
      point.x - 10 - row.closest(MENU)!.getBoundingClientRect().left,
    offsetTop: (row: Element) =>
      point.y - 10 - row.closest(MENU)!.getBoundingClientRect().top,
    offsetWidth: () => 20,
    offsetHeight: () => 20
  }
  for (const [name] of saved)
    Object.defineProperty(proto, name, {
      configurable: true,
      get(this: HTMLElement) {
        return this === under() && this.closest(MENU) != null
          ? place[name](this)
          : 0
      }
    })
  return {
    at: (x, y) => {
      point = { x, y }
    },
    restore: () => {
      for (const [name, was] of saved) Object.defineProperty(proto, name, was)
      delete (proto as Partial<HTMLElement>).getBoundingClientRect
    }
  }
}
