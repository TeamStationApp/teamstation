/**
 * The first element matching `selector` that is on show: one inside a panel
 * or a pop-up on its way out, hidden from accessibility, is left out.
 */
export function onShow(selector: string): HTMLElement | null {
  return allOnShow(selector)[0] ?? null
}

/** Every element matching `selector` that is on show, as `onShow` has it. */
export function allOnShow(selector: string): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>(selector)].filter(
    node => node.closest('[aria-hidden="true"]') == null
  )
}
