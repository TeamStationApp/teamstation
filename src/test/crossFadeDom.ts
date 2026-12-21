type Is = (node: Element) => boolean

/** Whether `node` is, or holds, an element that is so. */
const holds = (node: Node, is: Is): boolean =>
  node.nodeType === 1 &&
  [node as Element, ...(node as Element).querySelectorAll('*')].some(is)

/** An element whose own whole text, or accessible name, is this. */
export const reads =
  (words: string): Is =>
  node =>
    node.getAttribute('aria-label') === words ||
    (node.children.length === 0 && node.textContent === words)

/**
 * Whether `step` put `next` in while `old` still stood, and took `old` away
 * only after, or has it leaving still, out of reach: a cross-fade, as a
 * `InPlaceFade` draws one. A plain swap takes the old one away first, or in the
 * same place. What was leaving already as the step began, from a change before
 * it, is passed over: when that goes says nothing of this one.
 */
export async function crossed(
  step: () => Promise<void>,
  old: Is,
  next: Is
): Promise<boolean> {
  const hidden = (): Element[] => [
    ...document.querySelectorAll('[aria-hidden="true"]')
  ]
  const before = hidden()
  const seen: MutationRecord[] = []
  const observer = new window.MutationObserver(records => {
    seen.push(...records)
  })
  observer.observe(document.body, { childList: true, subtree: true })
  await step()
  seen.push(...observer.takeRecords())
  observer.disconnect()
  const came = seen.findIndex(record =>
    [...record.addedNodes].some(node => holds(node, next))
  )
  const went = seen.findIndex(record =>
    [...record.removedNodes].some(
      node => holds(node, old) && !before.some(copy => copy.contains(node))
    )
  )
  const leaving = hidden().some(
    copy => !before.includes(copy) && holds(copy, old)
  )
  return came >= 0 && (went > came || (went < 0 && leaving))
}
