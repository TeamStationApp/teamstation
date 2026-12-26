/**
 * Nothing inert takes the focus until the answer is called, as in a browser;
 * jsdom lets it.
 */
export function inertTakesNoFocus(): () => void {
  const own = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'focus')!
  HTMLElement.prototype.focus = function (this: HTMLElement, options) {
    const inert = (node: HTMLElement | null): boolean =>
      node != null && (node.inert || inert(node.parentElement))
    if (!inert(this)) (own.value as typeof this.focus).call(this, options)
  }
  return () => {
    Object.defineProperty(HTMLElement.prototype, 'focus', own)
  }
}
