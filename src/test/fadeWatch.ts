/** How strongly a node is drawn: every view it is in counted. */
export function strengthOf(node: Element): number {
  let strength = 1
  for (
    let at: Element | null = node;
    at != null && at !== document.body;
    at = at.parentElement
  ) {
    const { opacity } = (at as HTMLElement).style
    if (opacity !== '') strength *= Number(opacity)
  }
  return strength
}

/**
 * Watches the page from now on for `changed`, and answers how strongly `node`
 * was drawn as it first was: nothing until then.
 */
export function strengthAtChange(
  changed: () => boolean,
  node: () => Element
): () => number | undefined {
  let seen: number | undefined
  const observer = new window.MutationObserver(() => {
    if (!changed()) return
    observer.disconnect()
    seen = strengthOf(node())
  })
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    characterData: true
  })
  return () => seen
}
