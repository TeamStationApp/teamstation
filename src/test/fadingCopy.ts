/** How one copy a `InPlaceFade` draws stands now. */
export interface FadingCopyState {
  /** Its own opacity, 1 at rest. */
  opacity: number
  /** Leaving: drawn over the new copy, out of the flow and of reach. */
  leaving: boolean
  view: HTMLElement
}

/** The copy of a `InPlaceFade` that `node` is drawn in: the view that fades it. */
export function copyOf(node: Element): FadingCopyState {
  for (let at = node.parentElement; at != null; at = at.parentElement) {
    if (at.style.opacity === '') continue
    return {
      opacity: Number(at.style.opacity),
      leaving:
        at.getAttribute('aria-hidden') === 'true' &&
        getComputedStyle(at).position === 'absolute',
      view: at
    }
  }
  throw new Error(`"${node.textContent ?? ''}" is in no fading copy`)
}

/**
 * What `node` says, without the old words that still fade out over the new
 * ones in it.
 */
export function wordsOf(node: Element): string {
  const now = node.cloneNode(true) as Element
  for (const old of now.querySelectorAll('[aria-hidden="true"]')) old.remove()
  return now.textContent ?? ''
}

/**
 * What `look` gives at each change of the page while `change` runs, and once
 * it has. A fade is seen from its first frame, however late a busy machine
 * comes back to the test: read once afterwards, it may be over by then.
 */
export async function seenDuring<T>(
  change: () => Promise<void>,
  look: () => T
): Promise<T[]> {
  const seen: T[] = []
  const observer = new MutationObserver(() => {
    seen.push(look())
  })
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['style']
  })
  try {
    await change()
  } finally {
    observer.disconnect()
  }
  seen.push(look())
  return seen
}

/** The faintest the copy that draws `node` is while `change` runs, 1 if it never fades. */
export async function faintestDuring(
  change: () => Promise<void>,
  node: () => Element | null | undefined
): Promise<number> {
  const seen = await seenDuring(change, () => {
    const at = node()
    return at == null ? 1 : copyOf(at).opacity
  })
  return Math.min(...seen)
}

/** Whether `node` is in a copy that is leaving: still drawn, out of reach. */
export function leaves(node: Element): boolean {
  let at = node.closest<HTMLElement>('[aria-hidden="true"]')
  while (at != null) {
    if (at.style.opacity !== '' && getComputedStyle(at).position === 'absolute')
      return true
    at = at.parentElement?.closest<HTMLElement>('[aria-hidden="true"]') ?? null
  }
  return false
}

/** The elements `selector` finds, but for those of a copy that is leaving. */
export const standing = <T extends HTMLElement = HTMLElement>(
  selector: string,
  root: ParentNode = document
): T[] => [...root.querySelectorAll<T>(selector)].filter(node => !leaves(node))

/** The first of those, or null where there is none. */
export const firstStanding = <T extends HTMLElement = HTMLElement>(
  selector: string
): T | null => standing<T>(selector).at(0) ?? null

/** What `root` reads, but for the copies that are leaving. */
export function standingText(root: Element = document.body): string {
  const texts = document.createTreeWalker(root, window.NodeFilter.SHOW_TEXT)
  let read = ''
  while (texts.nextNode() != null) {
    const { parentElement, textContent } = texts.currentNode
    if (parentElement != null && !leaves(parentElement)) read += textContent
  }
  return read
}

/** How opaque `node` is drawn, through every fading copy it is in. */
export function opacityThrough(node: Element): number {
  let opacity = 1
  for (let at = node.parentElement; at != null; at = at.parentElement)
    if (at.style.opacity !== '') opacity *= Number(at.style.opacity)
  return opacity
}
