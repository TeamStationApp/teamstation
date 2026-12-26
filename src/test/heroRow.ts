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
