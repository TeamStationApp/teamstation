/**
 * Each state `host` goes through from here on, in order, as `state` names it.
 * An `act` on a busy machine can answer once a fade has run its course, so
 * what a page showed on the way is read as it is drawn and not after.
 */
export function statesSeen(host: Node, state: () => string): string[] {
  const seen: string[] = []
  let last = state()
  new MutationObserver(() => {
    const now = state()
    if (now !== last) seen.push(now)
    last = now
  }).observe(host, {
    subtree: true,
    childList: true,
    attributes: true,
    characterData: true
  })
  return seen
}
