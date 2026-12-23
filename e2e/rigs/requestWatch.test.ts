import { expect } from 'chai'
import { JSDOM } from 'jsdom'
import { afterEach, describe, it } from 'mocha'

import { type MasonPage, masonPage } from '../core/masonPage'
import {
  installRequestWatch,
  openLines,
  type PageRequests,
  requestsNow
} from './requestWatch'
import { stubGlobal } from './scoring/port/stubGlobal'

const ORIGIN = 'https://app.example.test'
const GAME = `${ORIGIN}/api/v1/games/g1/events`

interface Watched {
  web: MasonPage
  window: any
  /** The app's API client, which holds the `fetch` it started with. */
  client: { doFetch: (url: string, init?: unknown) => Promise<unknown> }
  /** Settles the oldest request sent. */
  answer: (error?: Error) => Promise<void>
  /** The browser lists a request as finished. */
  finished: (entry: Record<string, unknown>) => void
}

const restores: Array<() => void> = []

/** Runs the page code in the test's own realm, over `window`'s globals, where coverage counts it. */
function here(window: any): MasonPage {
  for (const name of ['document', 'location', 'PerformanceObserver'])
    restores.push(stubGlobal(name, window[name]))
  restores.push(stubGlobal('window', window))
  return {
    evaluate: async (fn: (...args: any[]) => unknown, ...args: any[]) =>
      fn(...args)
  } as unknown as MasonPage
}

/** Sends the page code to `window` as its source, as Mason does. */
function sent(window: any): MasonPage {
  return masonPage({
    evalBrowserScript: async ({ script }) => ({
      data: await window.eval(`(async () => { ${script} })()`)
    })
  })
}

/** A page React drew with the app's client in a prop, two components down. */
function drawn(webOf: (window: any) => MasonPage, withClient = true): Watched {
  const window = new JSDOM('<div id="root"></div>', {
    runScripts: 'outside-only',
    url: `${ORIGIN}/games/g1`
  }).window as any
  const waiting: Array<{ resolve: (value: unknown) => void; reject: any }> = []
  const native = async (): Promise<unknown> =>
    await new Promise((resolve, reject) => {
      waiting.push({ resolve, reject })
    })
  window.fetch = native
  const client = { doFetch: native }
  const screen = { memoizedProps: withClient ? { client } : { client: null } }
  const text = { memoizedProps: 'text', sibling: screen }
  window.document.querySelector('#root').__reactContainer$x = {
    stateNode: { current: { memoizedProps: null, child: text } }
  }
  let observe: ((list: unknown) => void) | undefined
  window.PerformanceObserver = class {
    constructor(callback: (list: unknown) => void) {
      observe = callback
    }

    observe(): void {}
  }
  return {
    web: webOf(window),
    window,
    client,
    answer: async error => {
      const request = waiting.shift()!
      if (error == null) request.resolve({ status: 200 })
      else request.reject(error)
      await new Promise(resolve => setTimeout(resolve, 0))
    },
    finished: entry => {
      observe!({
        getEntries: () => [
          { initiatorType: 'fetch', startTime: Infinity, ...entry }
        ]
      })
    }
  }
}

async function failure(run: Promise<unknown>): Promise<string> {
  try {
    await run
  } catch (error) {
    return String(error)
  }
  throw new Error('It did not fail')
}

for (const [how, webOf] of [
  ['sent to the page as its source', sent],
  ['called in this realm', here]
] as const)
  describe(`requestWatch, ${how}`, () => {
    afterEach(() => {
      for (const restore of restores.splice(0).reverse()) restore()
    })

    it("sees the client's save from its start to its answer", async () => {
      const { web, client, answer } = drawn(webOf)
      await web.evaluate(installRequestWatch)
      const saved = client.doFetch('/api/v1/games/g1/events?a=1', {
        method: 'post'
      })
      const during = await requestsNow(web)
      expect(during).deep.include({ started: 1, writes: 1, unseen: [] })
      expect(during.open[0]).deep.include({
        method: 'POST',
        url: `${GAME}?a=1`,
        write: true
      })
      await answer()
      expect(await saved).deep.equals({ status: 200 })
      expect(await requestsNow(web)).deep.equals({
        open: [],
        started: 1,
        writes: 1,
        unseen: []
      })
    })

    it('counts a request that fails as ended, and hands on its failure', async () => {
      const { web, client, answer } = drawn(webOf)
      await web.evaluate(installRequestWatch)
      const failed = failure(client.doFetch(GAME, { method: 'PUT' }))
      await answer(new Error('no network'))
      expect(await failed).includes('no network')
      expect((await requestsNow(web)).open).deep.equals([])
    })

    it("tells reads, analytics and other hosts' requests from saves", async () => {
      const { web, window } = drawn(webOf)
      await web.evaluate(installRequestWatch)
      window.fetch(GAME)
      window.fetch({ url: GAME, method: 'HEAD' })
      window.fetch('/api/v1/analytics/batch', { method: 'POST' })
      window.fetch('https://other.example.test/x', { method: 'POST' })
      window.fetch({ url: GAME, method: 'DELETE' })
      const { open, writes } = await requestsNow(web)
      expect(open.map(request => request.write)).deep.equals([
        false,
        false,
        false,
        false,
        true
      ])
      expect(writes).equals(1)
    })

    it('names a finished request to the API that it did not see start', async () => {
      const { web, client, finished } = drawn(webOf)
      await web.evaluate(installRequestWatch)
      client.doFetch(GAME).catch(() => undefined)
      finished({ name: GAME })
      expect((await requestsNow(web)).unseen).deep.equals([])
      finished({ name: GAME })
      finished({ name: `${GAME}/2`, initiatorType: 'xmlhttprequest' })
      // From before the watch, not a request a script made, and not the API's.
      finished({ name: GAME, startTime: 0 })
      finished({ name: GAME, initiatorType: 'img' })
      finished({ name: `${ORIGIN}/api/v1/analytics/batch` })
      finished({ name: `${ORIGIN}/main.js` })
      expect((await requestsNow(web)).unseen).deep.equals([GAME, `${GAME}/2`])
    })

    it('refuses a page whose client it cannot find', async () => {
      const without = drawn(webOf, false)
      expect(await failure(without.web.evaluate(installRequestWatch))).includes(
        'API client was not found'
      )
      const bare = drawn(webOf)
      delete bare.window.document.querySelector('#root').__reactContainer$x
      expect(await failure(bare.web.evaluate(installRequestWatch))).includes(
        'API client was not found'
      )
    })

    it('fails once a document load has removed it', async () => {
      expect(await failure(requestsNow(drawn(webOf).web))).includes(
        'A document load removed the request watch'
      )
    })
  })

describe('openLines', () => {
  it('words the open requests, the saves apart from the rest', () => {
    const requests: PageRequests = {
      open: [
        { method: 'POST', url: `${GAME}?a=1`, write: true, age: 3400 },
        { method: 'GET', url: GAME, write: false, age: 20 }
      ],
      started: 2,
      writes: 1,
      unseen: []
    }
    expect(openLines(requests, true)).deep.equals([`POST ${GAME} for 3 s`])
    expect(openLines(requests, false)).deep.equals([`GET ${GAME} for 0 s`])
  })
})
