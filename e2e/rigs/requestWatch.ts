/* eslint-disable @typescript-eslint/prefer-optional-chain --
   installRequestWatch is sent to the page as sucrase writes it, which turns
   ?. and ?? into helpers the page does not have. */
import type { MasonPage } from '../core/masonPage'

/**
 * The requests of a page under test, watched from inside it, for a browser
 * whose network Mason cannot log (mason#77).
 *
 * The app's API client keeps the `fetch` it found when the page started
 * (`TeamStationClient.doFetch`), so a later `window.fetch` never sees a save.
 * The watch goes on the client itself, found among the props React drew the
 * page with, and on `window.fetch` for everything that calls it by name. The
 * browser's own list of finished requests then checks the watch: one to the
 * API that the watch did not see start is named in `unseen`.
 *
 * It is installed once the page has loaded and holds until the next document
 * load, which `requestsNow` reports rather than reading as no requests.
 */

/** One request, as the page saw it start. */
export interface WatchedRequest {
  method: string
  url: string
  /** A write to the API: not a read, and not an analytics beacon. */
  write: boolean
  /** How long it has been open, in ms. */
  age: number
}

export interface PageRequests {
  /** The requests with no answer yet, oldest first. */
  open: WatchedRequest[]
  /** How many requests have started since the watch, and how many were writes. */
  started: number
  writes: number
  /** Finished requests to the API that the watch did not see start. */
  unseen: string[]
}

/** Page code: no `?.` or `??`, and nothing from this module. */
export function installRequestWatch(): void {
  const page = window as any
  const container = [...document.querySelectorAll('*')]
    .map(node => {
      const key = Object.keys(node).find(name =>
        name.startsWith('__reactContainer$')
      )
      return key === undefined ? null : (node as any)[key]
    })
    .find(found => found != null)
  const fibers = container == null ? [] : [container.stateNode.current]
  let client: any
  while (client === undefined && fibers.length > 0) {
    const fiber = fibers.pop()
    if (fiber.sibling != null) fibers.push(fiber.sibling)
    if (fiber.child != null) fibers.push(fiber.child)
    const props = fiber.memoizedProps
    if (props != null && typeof props === 'object')
      client = Object.values(props).find(
        (value: any) => value != null && typeof value.doFetch === 'function'
      )
  }
  if (client === undefined)
    throw new Error("The page's API client was not found: no save can be seen")

  const isApi = (url: string): boolean => {
    const path = new URL(url).pathname
    return path.startsWith('/api/') && !path.startsWith('/api/v1/analytics/')
  }
  const state = {
    open: [] as Array<{
      method: string
      url: string
      write: boolean
      since: number
    }>,
    started: 0,
    writes: 0,
    unseen: [] as string[]
  }
  // How many requests to each address started and are not yet in the browser's list.
  const expected = new Map<string, number>()
  const watched =
    (send: (...args: any[]) => Promise<Response>) =>
    async (input: any, init?: any): Promise<Response> => {
      const url = new URL(
        typeof input === 'object' && 'url' in input ? input.url : input,
        location.href
      ).href
      const named = [init, input].find(
        part => part != null && part.method != null
      )
      const method =
        named === undefined ? 'GET' : String(named.method).toUpperCase()
      const write = !['GET', 'HEAD', 'OPTIONS'].includes(method) && isApi(url)
      const request = { method, url, write, since: Date.now() }
      state.open.push(request)
      state.started++
      if (write) state.writes++
      const count = expected.get(url)
      expected.set(url, count === undefined ? 1 : count + 1)
      try {
        return await send(input, init)
      } finally {
        state.open.splice(state.open.indexOf(request), 1)
      }
    }
  const installed = performance.now()
  new PerformanceObserver(list => {
    for (const entry of list.getEntries()) {
      const { initiatorType } = entry as PerformanceResourceTiming
      if (
        entry.startTime < installed ||
        !['fetch', 'xmlhttprequest', 'beacon'].includes(initiatorType) ||
        !isApi(entry.name)
      )
        continue
      const count = expected.get(entry.name)
      if (count === undefined || count === 0) state.unseen.push(entry.name)
      else expected.set(entry.name, count - 1)
    }
  }).observe({ type: 'resource' })
  client.doFetch = watched(client.doFetch)
  window.fetch = watched(window.fetch.bind(window))
  page.__requestWatch = state
}

/** What the watch holds now. Fails when a document load has removed it. */
export async function requestsNow(web: MasonPage): Promise<PageRequests> {
  return await web.evaluate(() => {
    const state = (window as any).__requestWatch
    if (state == null)
      throw new Error('A document load removed the request watch')
    return {
      open: state.open.map((request: any) => ({
        method: request.method,
        url: request.url,
        write: request.write,
        age: Date.now() - request.since
      })),
      started: state.started,
      writes: state.writes,
      unseen: state.unseen
    }
  })
}

/** The open writes, or with `false` everything else open, each as "POST https://…/api/v1/… for 3 s". */
export function openLines(requests: PageRequests, writes: boolean): string[] {
  return requests.open
    .filter(request => request.write === writes)
    .map(({ method, url, age }) => {
      const { origin, pathname } = new URL(url)
      return `${method} ${origin}${pathname} for ${Math.floor(age / 1000)} s`
    })
}
