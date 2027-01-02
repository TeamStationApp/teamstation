import { afterEach } from 'mocha'

const watching = new Set<MutationObserver>()

// A test's watch ends with it: one left on the page would go on reading it,
// on every change, through each later suite of the same process.
afterEach(function () {
  for (const watch of watching) watch.disconnect()
  watching.clear()
})

/**
 * Each state `host` goes through from here to the end of the test, in order,
 * as `state` names it. An `act` on a busy machine can answer once a fade has
 * run its course, so what a page showed on the way is read as it is drawn and
 * not after.
 */
export function statesSeen(host: Node, state: () => string): string[] {
  const seen: string[] = []
  let last = state()
  const watch = new MutationObserver(() => {
    const now = state()
    if (now !== last) seen.push(now)
    last = now
  })
  watch.observe(host, {
    subtree: true,
    childList: true,
    attributes: true,
    characterData: true
  })
  watching.add(watch)
  return seen
}
