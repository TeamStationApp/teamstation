/** Ends each fade out over the page, as a browser does; jsdom plays none. */
export function endFades(): void {
  for (const node of document.querySelectorAll<HTMLElement>('*'))
    if (node.style.position === 'absolute' && node.onanimationend != null)
      node.onanimationend(new window.Event('animationend') as AnimationEvent)
}

/** Whether some view around it is not whole yet: it is still growing. */
export const growing = (node: HTMLElement | null | undefined): boolean =>
  node != null &&
  ((node.style.overflow === 'hidden' && node.style.height.endsWith('px')) ||
    growing(node.parentElement))

/**
 * Whether each view that says exactly this is leaving, in page order: on the
 * whole page, or in one part of it.
 */
export const leaving = (
  said: string,
  within: ParentNode = document
): boolean[] =>
  [...within.querySelectorAll<HTMLElement>('div')]
    .filter(node => node.childElementCount === 0 && node.textContent === said)
    .map(node => node.closest('[aria-hidden="true"]') != null)

/** All a page says: its text, what its fields hold and its labels. */
export const pageSays = (): string =>
  [
    document.body.textContent ?? '',
    ...[...document.querySelectorAll('input')].map(input => input.value),
    ...[...document.querySelectorAll('[aria-label]')].map(node =>
      node.getAttribute('aria-label')
    )
  ].join(' ')
