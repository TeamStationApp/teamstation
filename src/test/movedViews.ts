/**
 * Has every view with a move of its own (`Moved`, `MovedReveal`) find itself
 * somewhere else each time it looks, so that a change of the page moves all
 * those it gives one. The function returned puts jsdom's own answer back.
 */
export function movingEverything(): () => void {
  let place = 0
  Object.defineProperty(window.HTMLElement.prototype, 'getBoundingClientRect', {
    configurable: true,
    value: () => new window.DOMRect(0, ++place, 300, 40)
  })
  return () => {
    Reflect.deleteProperty(
      window.HTMLElement.prototype,
      'getBoundingClientRect'
    )
  }
}

/**
 * The views that moved as a whole since they last stood still, each its own
 * words. None may hold another: both moves would be drawn.
 */
export function movedViews(): string[] {
  const moved = [
    ...document.querySelectorAll<HTMLElement>('[style*="REA-LAYOUT"]')
  ]
  for (const view of moved)
    if (moved.some(other => other !== view && other.contains(view)))
      throw new Error(`Moved twice: ${view.textContent}`)
  return moved.map(view => view.textContent ?? '')
}

/** Has what moved stand still again, as when its move is over. */
export function standStill(): void {
  for (const view of document.querySelectorAll<HTMLElement>(
    '[style*="REA-LAYOUT"]'
  ))
    view.style.animationName = ''
}
