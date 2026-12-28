import { expect } from 'chai'

/** A hero card's one row: its kind pill, then the slot its gear is in. */
export function heroRow(): { kind: string | null; slot: HTMLElement } {
  const stack = document.querySelector<HTMLElement>(
    '[data-testid="hero-stack"]'
  )!
  const slot = stack.nextElementSibling as HTMLElement
  expect(slot.dataset.testid).equals('slide-slot')
  expect(getComputedStyle(stack.parentElement!).alignItems).equals('flex-start')
  return {
    kind: stack.querySelector('[data-testid="hero-kind-pill"]')!.textContent,
    slot
  }
}

/** The hero card's own contents: its top row, the name below it, and its lines. */
export function heroCard(): HTMLElement {
  const stack = document.querySelector('[data-testid="hero-stack"]')!
  // Out of the controls, the row and the top, to what is around them all.
  let at = stack.parentElement!
  for (let up = 0; up < 3; up++) at = at.parentElement!
  return at
}
