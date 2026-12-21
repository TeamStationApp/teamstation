import { leaves } from './fadingCopy'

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
 * Whether `step` put `next` in while `old` still stood, and `old` is on its
 * way out over it, or went only after: a cross-fade, as a `InPlaceFade` draws
 * one. A plain swap takes the old one away first, or in the same place.
 */
export async function crossed(
  step: () => Promise<void>,
  old: Is,
  next: Is
): Promise<boolean> {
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
    [...record.removedNodes].some(node => holds(node, old))
  )
  if (came < 0) return false
  if (went >= 0) return went > came
  // Still there, as what is leaving.
  return [...document.body.querySelectorAll('*')].some(
    node => old(node) && leaves(node)
  )
}
