/**
 * Whether `line` stands whole beside `sibling`, a view of the same column:
 * in no box of its own that could ease it, and with nothing around it hidden
 * or faint.
 */
export function standsWhole(line: HTMLElement, sibling: Element): boolean {
  if (line.parentElement !== sibling.parentElement) return false
  for (let at: Element | null = line; at != null; at = at.parentElement) {
    const { opacity, visibility } = getComputedStyle(at)
    if (visibility === 'hidden' || (opacity !== '' && Number(opacity) < 1))
      return false
  }
  return true
}

/**
 * How many lines that say `words` are left once `act` has drawn, and whether
 * one was drawn on its way out meanwhile, which a line that goes at once
 * never is.
 */
export async function linesDrawn(
  words: string,
  act: () => Promise<void>
): Promise<{ left: number; going: boolean }> {
  let going = false
  const look = (records: MutationRecord[]): void => {
    for (const { target } of records)
      if (
        (target as Element).getAttribute('aria-hidden') === 'true' &&
        target.textContent === words
      )
        going = true
  }
  const observer = new MutationObserver(look)
  observer.observe(document.body, {
    subtree: true,
    attributes: true,
    attributeFilter: ['aria-hidden']
  })
  await act()
  look(observer.takeRecords())
  observer.disconnect()
  const left = [...document.querySelectorAll('[dir="auto"]')].filter(
    node => node.textContent === words
  ).length
  return { left, going }
}
