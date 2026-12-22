import { HarnessError } from '../core/result'

/**
 * Page script: finds the app's API client in its React tree and sends that
 * client's requests through `window.fetch` as it is when each is made. The
 * client keeps the `fetch` it was built with, so without this a stand-in put
 * in a page already open would see none of them. Answers whether it is found.
 */
export const APP_FETCH = `(() => {
  const nodes = [document.body, ...document.body.querySelectorAll('*')]
  let root = null
  for (const node of nodes) {
    const key = Object.keys(node).find(name => name.startsWith('__reactContainer$'))
    if (key != null) { root = node[key].stateNode.current; break }
  }
  const isClient = value =>
    value != null && typeof value === 'object' && typeof value.doFetch === 'function'
  const waiting = [root]
  while (waiting.length > 0) {
    const fiber = waiting.pop()
    if (fiber == null) continue
    const props = fiber.memoizedProps
    const client = props != null && typeof props === 'object'
      ? [props.client, props.value].find(isClient)
      : undefined
    if (client != null) {
      client.doFetch = (input, init) => window.fetch(input, init)
      return true
    }
    waiting.push(fiber.sibling, fiber.child)
  }
  return false
})()`

/**
 * Has the open page's requests go through its `window.fetch`, once the app is
 * drawn, so that a stand-in put there sees them. Asked again after each load.
 */
export async function appFetchThroughWindow(
  page: { evaluate: (script: string) => Promise<unknown> },
  timeout = 30000
): Promise<void> {
  const end = Date.now() + timeout
  while ((await page.evaluate(APP_FETCH)) !== true) {
    if (Date.now() > end)
      throw new HarnessError("the page's React tree holds no API client")
    await new Promise(resolve => setTimeout(resolve, 200))
  }
}
