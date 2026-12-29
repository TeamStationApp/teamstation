import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import { userIdOfGumbo } from '../../../src/common/userId'
import { testPasswordParameters } from '../../../src/test/passwordFixtures'
import { BlockedError, HarnessError } from '../../core/result'
import type { WebSession } from '../../core/spec'
import { fakeMason } from './fakeMason'
import { stubGlobal } from './port/stubGlobal'
import {
  accounted,
  enabled,
  openWebScorer,
  pressControl,
  waitSaved,
  webScorer
} from './webScorer'

type Listener = (request: any) => void

/** A page that answers each `evaluate` from `boxes` in turn, and records listeners. */
function fakePage(boxes: unknown[]): any {
  const listeners = new Map<string, Listener[]>()
  let at = 0
  return {
    listeners,
    evaluated: [] as string[],
    on(event: string, listener: Listener) {
      listeners.set(event, [...(listeners.get(event) ?? []), listener])
    },
    async evaluate(script: string) {
      this.evaluated.push(script)
      const box = boxes[Math.min(at, boxes.length - 1)]
      at++
      return box
    },
    async waitForFunction() {},
    async evaluateOnNewDocument() {},
    setDefaultTimeout() {}
  }
}

function fakeDevice(): { m: any; steps: unknown[] } {
  const steps: unknown[] = []
  const record =
    (name: string) =>
    async (options: unknown): Promise<void> => {
      steps.push([name, options])
    }
  return {
    steps,
    m: {
      tapOnPoint: record('tapOnPoint'),
      evalBrowserScript: record('evalBrowserScript'),
      openLink: record('openLink'),
      pressKey: record('pressKey'),
      inputText: record('inputText'),
      vars: async () => ({})
    }
  }
}

const ORIGIN = 'https://stack.example.test'
const SAVE = '/api/v1/games/G/events'

async function failure(work: () => Promise<unknown>): Promise<unknown> {
  try {
    await work()
  } catch (error) {
    return error
  }
  throw new Error('it did not fail')
}

/** A Mason browser whose every load draws the app anew, its API client in a prop. */
function watchedPage(): {
  session: WebSession
  client: { doFetch: (url: string, init: unknown) => Promise<unknown> }
  /** Answers the write that is out. */
  answer: () => void
  /** The browser lists a request to `path` as finished. */
  finished: (path: string) => void
  /** Loads a new document. */
  load: () => void
} {
  const web = fakeMason('<div id="root"></div>')
  const { window } = web
  let answer = (): void => undefined
  let observe: (list: unknown) => void = () => undefined
  const native = async (): Promise<unknown> =>
    await new Promise<unknown>(resolve => {
      answer = () => {
        resolve({ status: 200 })
      }
    })
  window.PerformanceObserver = class {
    constructor(callback: (list: unknown) => void) {
      observe = callback
    }

    observe(): void {}
  }
  const client = { doFetch: native }
  const load = (): void => {
    delete window.__scorerLeft
    delete window.__requestWatch
    window.fetch = native
    client.doFetch = native
    window.document.querySelector('#root').__reactContainer$x = {
      stateNode: { current: { memoizedProps: { client } } }
    }
  }
  load()
  const m = new Proxy(web.m, {
    get: (target, name) =>
      name === 'openLink'
        ? async () => {
            // The old page is still there for a moment, then the new one.
            setTimeout(load, 150)
          }
        : target[name]
  })
  return {
    session: { ...sessionOf(web.session), m },
    client,
    answer: () => {
      answer()
    },
    finished: path => {
      observe({
        getEntries: () => [
          { initiatorType: 'fetch', startTime: Infinity, name: ORIGIN + path }
        ]
      })
    },
    load
  }
}

/** A session's parts without reading its puppeteer page, which throws. */
function sessionOf(session: WebSession): any {
  const { web, deviceClass, resize, close } = session
  return { web, deviceClass, resize, close }
}

/**
 * The stack's API, for the stored game a `watchWrites` scorer reads as the
 * signed-in scorer: `asked` lists the reads, `signIns` the sign-in's calls.
 */
function fakeApi(): {
  asked: string[]
  signIns: string[]
  restore: () => void
} {
  const stored: Record<string, any> = {
    [SAVE]: { plays: [] },
    '/api/v1/games/G/lineups': { digest: 'd' },
    '/api/v1/games/G': { status: 'scheduled' },
    '/api/v1/teams/A/roster': [],
    '/api/v1/teams/H/roster': []
  }
  const asked: string[] = []
  const signIn: Record<string, unknown> = {
    '/api/v1/auth/password/parameters': testPasswordParameters,
    '/api/v1/auth/password': {
      token: 'fixture',
      expiresAt: 'date',
      user: { id: userIdOfGumbo(101), displayName: 'Demo', isAdmin: false }
    }
  }
  const signIns: string[] = []
  const restore = stubGlobal('fetch', async (input: any, init?: any) => {
    const { pathname } = new URL(String(input.url ?? input))
    if (signIn[pathname] == null)
      asked.push(
        `${pathname} ${new Headers(init.headers).get('authorization')}`
      )
    else signIns.push(pathname)
    return new Response(JSON.stringify(signIn[pathname] ?? stored[pathname]), {
      headers: { 'content-type': 'application/json' }
    })
  })
  return { asked, signIns, restore }
}

const WATCHED: any = {
  ctx: { stack: { origin: ORIGIN, control: { rateLimits: async () => {} } } },
  world: {
    ids: { game: 'G', awayTeam: 'A', homeTeam: 'H' },
    accounts: { scorer: { email: 'a@example.test', password: 'b' } }
  }
}

describe('webScorer', function () {
  this.timeout(20000)
  let restores: Array<() => void> = []

  afterEach(function () {
    for (const restore of restores) restore()
    restores = []
  })

  it('names an enabled control by its label', function () {
    expect(enabled('Ball')).equals(
      '[aria-label="Ball"]:not([aria-disabled="true"]):not(:disabled)'
    )
  })

  it('scrolls a control into view, waits for it to keep still and presses its centre', async function () {
    const { m, steps } = fakeDevice()
    const page = fakePage([
      'scroll',
      null,
      [10, 20, 30, 40],
      [12, 20, 30, 40],
      [12, 20, 30, 40],
      [12, 20, 30, 40],
      [12, 20, 30, 40]
    ])
    await pressControl(m, page, enabled('Ball'), 'Ball')
    expect(steps[0]).deep.include.members(['evalBrowserScript'])
    expect(steps.at(-1)).deep.equals(['tapOnPoint', { point: '27,40' }])
  })

  it('scrolls a list of its own to a control outside it, and waits for what covers one', async function () {
    let top = 500
    const steps: string[] = []
    const rect = (y: number, height: number): unknown => ({
      x: 0,
      y,
      left: 0,
      right: 100,
      top: y,
      bottom: y + height,
      width: 100,
      height
    })
    const list = (style: object): any => ({
      parentElement: null,
      style,
      getBoundingClientRect: () => rect(0, 200)
    })
    const node: any = {
      checkVisibility: () => true,
      // Reached at its centre only once the list shows it.
      contains: () => top < 200,
      getBoundingClientRect: () => rect(top, 20)
    }
    restores = [
      stubGlobal('innerWidth', 800),
      stubGlobal('innerHeight', 800),
      stubGlobal('getComputedStyle', (box: any) => box.style),
      stubGlobal('document', {
        querySelectorAll: () => [node],
        elementFromPoint: () => null
      })
    ]
    const page: any = {
      // eslint-disable-next-line no-eval
      evaluate: async (script: string) => (0, eval)(script)
    }
    const m = {
      evalBrowserScript: async () => {
        steps.push('scroll')
        top = 100
      },
      tapOnPoint: async ({ point }: { point: string }) => {
        steps.push(point)
      }
    }
    for (const style of [
      { overflowX: 'visible', overflowY: 'auto' },
      { overflowX: 'visible', overflowY: 'scroll' }
    ]) {
      top = 500
      node.parentElement = list(style)
      await pressControl(m, page, 'x', 'Row')
    }
    expect(steps).deep.equals(['scroll', '50,110', 'scroll', '50,110'])
    // Past the side of a list that scrolls sideways.
    top = 500
    node.parentElement = {
      ...list({ overflowX: 'auto', overflowY: 'visible' }),
      getBoundingClientRect: () => ({ left: 200, right: 300 })
    }
    await pressControl(m, page, 'x', 'Row')
    expect(steps).length(6)
    // Covered inside its list, or in none: nothing to scroll.
    steps.length = 0
    for (const parent of [
      { ...list({ overflowX: 'auto', overflowY: 'auto' }), covered: true },
      null
    ]) {
      top = 500
      node.parentElement =
        parent == null
          ? null
          : { ...parent, getBoundingClientRect: () => rect(400, 400) }
      expect(
        String(
          await failure(async () => {
            await pressControl(m, page, 'x', 'Row', 300)
          })
        )
      ).includes('Row has no box to press')
    }
    expect(steps).deep.equals([])
  })

  it('gives up on a control that never shows', async function () {
    const { m } = fakeDevice()
    const error = await pressControl(m, fakePage([null]), 'x', 'Ghost', 300)
      .then(() => undefined)
      .catch((caught: unknown) => caught)
    expect(String(error)).includes('Ghost has no box to press')
  })

  it('acts through maestro-d and counts the API writes still open', async function () {
    const { m, steps } = fakeDevice()
    const page = fakePage([[0, 0, 10, 10]])
    const scorer = webScorer(
      {
        m,
        page,
        // Never read: with the request log, the scorer reads the puppeteer page.
        web: {} as unknown as WebSession['web'],
        network: {} as unknown as WebSession['network'],
        deviceClass: 'web',
        resize: async () => {},
        close: async () => {}
      },
      'https://stack.example.test',
      { observeNetwork: true }
    )
    await scorer.go('/games/g1')
    await scorer.key('Escape')
    await scorer.type('Corbin')
    await scorer.click('Ball')
    await scorer.press('[data-testid="x"]')
    await scorer.press('[data-testid="y"]', 'Y')
    expect(typeof scorer.field().tap).equals('function')
    expect(steps.slice(0, 3)).deep.equals([
      ['openLink', { link: 'https://stack.example.test/games/g1' }],
      ['pressKey', { key: 'Escape' }],
      ['inputText', { text: 'Corbin' }]
    ])
    const post = { method: () => 'POST', url: () => 'https://s/api/v1/x' }
    const get = { method: () => 'GET', url: () => 'https://s/api/v1/x' }
    for (const listener of page.listeners.get('request')) {
      listener(post)
      listener(get)
    }
    expect(await scorer.writes()).equals(1)
    expect(await scorer.openWrites()).deep.equals(['POST /api/v1/x for 0 s'])
    page.listeners.get('requestfinished')[0](post)
    expect(await scorer.writes()).equals(0)
    page.listeners.get('requestfailed')[0](get)
    // A response answers a write whose requestfinished never comes.
    const put = { method: () => 'PUT', url: () => 'https://s/api/v1/y' }
    page.listeners.get('request')[0](put)
    expect(await scorer.writes()).equals(1)
    page.listeners.get('response')[0]({ request: () => put })
    expect(await scorer.writes()).equals(0)
    // An analytics beacon is not a save.
    page.listeners.get('request')[0]({
      method: () => 'POST',
      url: () => 'https://s/api/v1/analytics/events'
    })
    expect(await scorer.writes()).equals(0)
    await waitSaved(scorer)
  })

  it('watches the saves from inside each page it loads, on a Mason browser', async function () {
    const web = watchedPage()
    const scorer = webScorer(web.session, ORIGIN, { watchRequests: true })
    // The sign-in's page was never watched: no read of it is an empty one.
    expect(String(await failure(scorer.writes))).includes('removed the request')
    await scorer.go('/games/G/score')
    expect(await scorer.writes()).equals(0)
    const saved = web.client.doFetch(SAVE, { method: 'POST' })
    expect(await scorer.writeLog()).deep.equals({
      sent: 1,
      open: [`POST ${ORIGIN}${SAVE} for 0 s`]
    })
    expect(await scorer.openWrites()).length(1)
    let done = false
    const waiting = waitSaved(scorer).then(() => {
      done = true
    })
    await new Promise(resolve => setTimeout(resolve, 800))
    expect(done).equals(false)
    web.answer()
    await saved
    await waiting
    // Another load removes the watch, and `go` puts it in the new page.
    web.load()
    expect(String(await failure(scorer.writes))).includes('removed the request')
    await scorer.go('/games/G/score')
    expect(await scorer.writeLog()).deep.equals({ sent: 0, open: [] })
  })

  it('fails a wait for saves when the watch missed a request', async function () {
    const web = watchedPage()
    const scorer = webScorer(web.session, ORIGIN, { watchRequests: true })
    await scorer.go('/games/G/score')
    await waitSaved(scorer)
    const waiting = failure(async () => {
      await waitSaved(scorer)
    })
    // Named only once it has finished, while the wait for quiet goes on.
    await new Promise(resolve => setTimeout(resolve, 200))
    web.finished(SAVE)
    for (const error of [
      await waiting,
      await failure(scorer.writes),
      await failure(scorer.openWrites)
    ]) {
      expect(error).instanceOf(HarnessError)
      expect(String(error)).includes('missed').and.includes(SAVE)
    }
  })

  it('takes one way of seeing the writes, never both', async function () {
    const error = await failure(async () =>
      webScorer(watchedPage().session, ORIGIN, {
        watchRequests: true,
        observeNetwork: true
      })
    )
    expect(String(error)).includes('not both')
  })

  it("reaches the scoring screen through the game's watched page, and holds the row to its writes", async function () {
    const web = watchedPage()
    const api = fakeApi()
    restores = [api.restore]
    const links: string[] = []
    const taps: unknown[] = []
    const session: any = {
      ...sessionOf(web.session),
      m: new Proxy(web.session.m, {
        get: (target: any, name) =>
          name === 'openLink'
            ? async ({ link }: { link: string }) => {
                links.push(link.replace(ORIGIN, ''))
                await target.openLink()
              }
            : name === 'tapOnPoint'
              ? async (options: unknown) => {
                  taps.push(options)
                }
              : target[name]
      })
    }
    const page = fakePage([[0, 0, 10, 10]])
    const scorer = webScorer(session, ORIGIN, {
      page,
      watchWrites: 'bodies',
      watched: WATCHED
    })
    await scorer.go('/')
    // The sign-in's page, drawn before the game's is asked for.
    await new Promise(resolve => setTimeout(resolve, 200))
    expect(api.asked).deep.equals([])
    await scorer.go('/games/G/score')
    expect(links).deep.equals(['/', '/games/G'])
    expect(page.evaluated.join('\n'))
      .includes('Score')
      .and.includes('Full game scoring')
    expect(taps).length(2)
    // Read before the page and again once it is quiet, by one sign-in.
    expect(api.asked).length(10)
    expect(api.signIns).length(2)
    expect(api.asked[0]).equals(`${SAVE} Bearer fixture`)
    const saved = web.client.doFetch(SAVE, { method: 'POST', body: '{"a":1}' })
    web.answer()
    await saved
    // Neither another page nor the row's end goes by an unsettled write.
    for (const work of [
      async () => {
        await scorer.go('/games/G')
      },
      async () => {
        await accounted({ scorer }, async () => undefined)
      }
    ])
      expect(String(await failure(work))).includes('never settled: 1 sent')
    expect(
      await scorer.game.settle({ writes: [scorer.game.saves(1)] })
    ).deep.equals([{ method: 'POST', path: SAVE, body: '{"a":1}' }])
    await accounted({ scorer }, async () => undefined)
    await scorer.go('/games/G')
    expect(links.at(-1)).equals('/games/G')
    expect(taps).length(2)
    expect(await scorer.game.settle({ writes: [] })).deep.equals([])
    expect(
      String(
        await failure(async () => {
          await scorer.go('/games/G/lineups')
        })
      )
    ).includes('not /games/G/lineups')
  })

  it("needs a world to watch a game's writes, and blocks a row that did not ask", async function () {
    const web = watchedPage()
    expect(
      String(
        await failure(async () =>
          webScorer(web.session, ORIGIN, { watchWrites: true })
        )
      )
    ).includes('needs the world')
    const plain = webScorer(web.session, ORIGIN, {
      watchRequests: true,
      watched: WATCHED
    })
    await plain.finished()
    const error = await failure(async () => plain.game)
    expect(error).instanceOf(BlockedError)
    expect(String(error)).includes('watchWrites or observeNetwork')
  })

  it('opens a watched page with nothing asked of the browser', async function () {
    const web = watchedPage()
    const asked: unknown[] = []
    const ctx: any = {
      stack: { origin: ORIGIN },
      browser: async (_size: unknown, emulation: unknown) => {
        asked.push(emulation)
        return web.session
      },
      signIn: async () => undefined
    }
    const scorer = await openWebScorer(ctx, 'scorer', undefined, {
      watchRequests: true
    })
    await scorer.go('/games/G/score')
    expect(asked).deep.equals([{}])
    expect(await scorer.writes()).equals(0)
  })

  it('opens the stack in the runner browser and signs the role in', async function () {
    const { m, steps } = fakeDevice()
    const page = fakePage([])
    const signed: unknown[] = []
    const ctx: any = {
      stack: { origin: 'https://stack.example.test' },
      browser: async (size: unknown, emulation: unknown) => {
        signed.push(['browser', size, emulation])
        return { m, page }
      },
      signIn: async (role: string) => {
        signed.push(['signIn', role])
      }
    }
    const scorer = await openWebScorer(ctx, 'scorer', undefined, {
      observeNetwork: true
    })
    expect(scorer.m).equals(m)
    expect(signed).deep.equals([
      ['browser', { width: 1200, height: 900 }, { observeNetwork: true }],
      ['signIn', 'scorer']
    ])
    expect(steps).deep.equals([
      ['openLink', { link: 'https://stack.example.test/' }]
    ])
  })
})
