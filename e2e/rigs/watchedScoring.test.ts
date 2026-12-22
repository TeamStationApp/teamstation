import { expect } from 'chai'
import { JSDOM } from 'jsdom'
import { afterEach, describe, it } from 'mocha'

import type { MasonPage } from '../core/masonPage'
import { BlockedError, HarnessError } from '../core/result'
import { stubGlobal } from './scoring/port/stubGlobal'
import {
  openWatchedRosters,
  savesAnswered,
  unexpectedWrites,
  watchPage
} from './watchedScoring'

const ORIGIN = 'https://app.example.test'
const EVENTS = '/api/v1/games/g1/events'

const restores: Array<() => void> = []

interface Drawn {
  web: MasonPage
  window: any
  /** Sends as the app's API client does. */
  send: (url: string, method: string) => void
  /** Settles every request sent. */
  answer: () => void
  /** The browser lists a request to `path` as finished. */
  finished: (path: string) => void
}

/**
 * The game page as React drew it, its buttons a row apart. A function goes
 * to it as it is, in this realm, where coverage counts it; one that stands
 * for a source text is sent as that text.
 */
function drawn(): Drawn {
  const window = new JSDOM(
    '<div id="root"></div><button aria-label="Score"></button><button aria-label="Full game scoring"></button><button aria-label="Open scoring menu"></button>',
    { runScripts: 'outside-only', url: `${ORIGIN}/games/g1` }
  ).window as any
  const waiting: Array<(value: unknown) => void> = []
  window.fetch = async () =>
    await new Promise(resolve => {
      waiting.push(resolve)
    })
  const client = { doFetch: window.fetch }
  window.document.querySelector('#root').__reactContainer$x = {
    stateNode: { current: { memoizedProps: { client } } }
  }
  let observe: ((list: unknown) => void) | undefined
  window.PerformanceObserver = class {
    constructor(callback: (list: unknown) => void) {
      observe = callback
    }

    observe(): void {}
  }
  const buttons: any[] = [...window.document.querySelectorAll('button')]
  buttons.forEach((button, row) => {
    button.checkVisibility = () => true
    button.getBoundingClientRect = () => ({
      x: 0,
      y: row * 20,
      top: row * 20,
      left: 0,
      bottom: row * 20 + 20,
      right: 20,
      width: 20,
      height: 20
    })
  })
  window.document.elementFromPoint = (_x: number, y: number) =>
    buttons[Math.floor(y / 20)]
  for (const name of ['document', 'location', 'PerformanceObserver'])
    restores.push(stubGlobal(name, window[name]))
  restores.push(stubGlobal('window', window))
  const evaluate = async (
    fn: (...args: any[]) => unknown,
    ...args: any[]
  ): Promise<unknown> =>
    Object.hasOwn(fn, 'toString')
      ? await window.eval(`(${fn.toString()})`)(...args)
      : await fn(...args)
  return {
    web: {
      evaluate,
      waitFor: async (
        fn: (...args: any[]) => unknown,
        _options: unknown,
        ...args: any[]
      ) => {
        const value = await evaluate(fn, ...args)
        if (value == null || value === false) throw new Error('never came')
        return value
      }
    } as unknown as MasonPage,
    window,
    send: (url, method) => {
      client.doFetch(url, { method }).catch(() => undefined)
    },
    answer: () => {
      for (const resolve of waiting.splice(0)) resolve({ status: 200 })
    },
    finished: path => {
      observe!({
        getEntries: () => [
          {
            initiatorType: 'fetch',
            startTime: Infinity,
            name: `${ORIGIN}${path}`
          }
        ]
      })
    }
  }
}

async function failure(run: Promise<unknown>): Promise<Error> {
  try {
    await run
  } catch (error) {
    return error as Error
  }
  throw new Error('It did not fail')
}

describe('watchedScoring', function () {
  this.timeout(20000)

  afterEach(() => {
    for (const restore of restores.splice(0).reverse()) restore()
  })

  it('waits for the page asked for, not another', async () => {
    const { web } = drawn()
    expect(String(await failure(watchPage(web, '/games/g2')))).includes(
      'never came'
    )
    await watchPage(web, '/games/g1')
  })

  it('waits for a save until it is answered', async () => {
    const { web, send, answer } = drawn()
    await watchPage(web, '/games/g1')
    send(EVENTS, 'POST')
    let saved = false
    const waited = savesAnswered(web, 'here').then(requests => {
      saved = true
      return requests
    })
    await new Promise(resolve => setTimeout(resolve, 900))
    expect(saved).equals(false)
    answer()
    expect(await waited).deep.include({ open: [], writes: 1 })
  })

  it('names the saves still out, and what else is open', async () => {
    const { web, send } = drawn()
    await watchPage(web, '/games/g1')
    send(EVENTS, 'POST')
    expect(String(await failure(savesAnswered(web, 'here', 200)))).includes(
      `here: saves outstanding after 0.2 s: POST ${ORIGIN}${EVENTS} for 0 s; other requests open: none`
    )
    send('/api/v1/games/g1', 'GET')
    expect(String(await failure(savesAnswered(web, 'here', 200)))).includes(
      `other requests open: GET ${ORIGIN}/api/v1/games/g1 for 0 s`
    )
  })

  it('fails on a request the watch missed', async () => {
    const { web, finished } = drawn()
    await watchPage(web, '/games/g1')
    finished(EVENTS)
    const error = await failure(savesAnswered(web, 'here'))
    expect(error).instanceOf(HarnessError)
    expect(error.message).includes(`missed ${ORIGIN}${EVENTS}`)
  })

  it('lists the writes the screen makes only by mistake, answered or not a save', async () => {
    const { web, send, answer } = drawn()
    await watchPage(web, '/games/g1')
    expect(String(await failure(unexpectedWrites(web)))).includes('send none')
    send(EVENTS, 'POST')
    send('/api/v1/games/g1', 'GET')
    answer()
    expect(await unexpectedWrites(web)).deep.equals([])
    send('/api/v1/games/g1?a=1', 'PATCH')
    send('/api/v1/analytics/other', 'POST')
    answer()
    expect(await unexpectedWrites(web)).deep.equals([
      'PATCH /api/v1/games/g1',
      'POST /api/v1/analytics/other'
    ])
  })

  describe('openWatchedRosters', () => {
    function context(web: MasonPage, control: unknown): any {
      const steps: unknown[] = []
      const m = new Proxy(
        {},
        {
          get: (_target, name) => async (options: unknown) => {
            if (name !== 'evalBrowserScript') steps.push([name, options])
          }
        }
      )
      return {
        steps,
        stack: { origin: ORIGIN, control },
        fixture: async () => ({ ids: { game: 'g1' } }),
        browser: async (size: unknown, asked: unknown) => {
          steps.push(['browser', size, asked])
          return { m, web }
        },
        signIn: async (role: string) => {
          steps.push(['signIn', role])
        }
      }
    }

    it('signs in at the size asked, and taps from the watched game page to the scoring screen', async () => {
      const { web, window } = drawn()
      const cleared: unknown[] = []
      const ctx = context(web, {
        rateLimits: async (options: unknown) => {
          cleared.push(options)
        }
      })
      const size = { width: 375, height: 667 }
      const r = await openWatchedRosters(ctx, size)
      expect(cleared).length(1)
      expect(ctx.steps.map(([name]: [string]) => name)).deep.equals([
        'browser',
        'openLink',
        'signIn',
        'openLink',
        'tapOnPoint',
        'tapOnPoint'
      ])
      expect(ctx.steps[0]).deep.equals(['browser', size, {}])
      expect(ctx.steps[3]).deep.equals([
        'openLink',
        { link: `${ORIGIN}/games/g1` }
      ])
      expect(window.__requestWatch.sent).deep.equals([])
      expect(r.web.web).equals(web)
    })

    it('is blocked on a stack with no rate limit control', async () => {
      const { web } = drawn()
      expect(
        await failure(
          openWatchedRosters(context(web, undefined), {
            width: 375,
            height: 667
          })
        )
      ).instanceOf(BlockedError)
    })
  })
})
