import type { WebSession } from '../../core/spec'

/**
 * Runs in the page: the cards `css` names that keep an offset or a translation
 * of their own, by name, or a word when fewer than two are there to have moved.
 * A card's move is on a view between it and what holds all of them, or on one
 * it wraps its whole content in. One left there at rest changes no picture, but Safari tells assistive technology that
 * a button is as tall as the way it moved.
 *
 * It uses neither ?. nor ??: sucrase turns both into helpers the page lacks.
 */
export function cardsOffPlace(css: string): string[] {
  const cards = Array.from(document.querySelectorAll(css))
  if (cards.length < 2) return [`${cards.length} cards`]
  const off: string[] = []
  for (const card of cards) {
    const views: Element[] = [card]
    let inner: Element = card
    while (inner.childElementCount === 1) {
      inner = inner.children[0]
      views.push(inner)
    }
    let outer = card.parentElement
    while (outer !== null) {
      const view: Element = outer
      if (cards.some(other => other !== card && view.contains(other))) break
      views.push(view)
      outer = view.parentElement
    }
    for (const view of views) {
      const { position, left, top, transform } = getComputedStyle(view)
      const moved = /^matrix\(1, 0, 0, 1, (.+), (.+)\)$/.exec(transform)
      const by = [
        ...(position === 'relative' ? [left, top] : []),
        ...(moved === null ? [] : [moved[1], moved[2]])
      ]
      if (by.some(each => Math.abs(Number.parseFloat(each)) > 0)) {
        const name = ['data-testid', 'aria-label']
          .filter(each => card.hasAttribute(each))
          .map(each => `${String(card.getAttribute(each))}, `)
        off.push(
          `${name.slice(0, 1).join('')}"${String(card.textContent)}": ` +
            `offset ${position === 'relative' ? `${left} ${top}` : 'none'}, ` +
            `translation ${moved === null ? 'none' : `${moved[1]} ${moved[2]}`}`
        )
        break
      }
    }
  }
  return off
}

/**
 * Waits until no card of any list `lists` names is off its place, or fails
 * naming those that are and what was left on each.
 */
export async function settled(
  page: WebSession['page'],
  lists: string[],
  timeout = 15000
): Promise<void> {
  const read = async (): Promise<string[]> => {
    const off: string[] = []
    for (const css of lists)
      off.push(...(await page.evaluate(cardsOffPlace, css)))
    return off
  }
  const end = Date.now() + timeout
  let off = await read()
  while (off.length > 0) {
    if (Date.now() > end)
      throw new Error(`still off their places at rest: ${off.join('; ')}`)
    await new Promise(resolve => setTimeout(resolve, 100))
    off = await read()
  }
}
