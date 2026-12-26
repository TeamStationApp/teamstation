import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  afterFrames,
  apart,
  apiRead,
  basesOf,
  chooseHit,
  close,
  count,
  gone,
  GUIDE,
  labelHolds,
  labelled,
  labelStarts,
  moveTo,
  openScoring,
  overrideBases,
  pressAt,
  readGuide,
  release,
  resize,
  runnersOf,
  sceneHas,
  sceneHolds,
  type Scoring,
  shot,
  shown,
  strokeInside,
  tap,
  tapUntil,
  undo,
  unexpectedWrite,
  withScoring
} from './home-runs-a'

type Listener = (item: any) => void

/**
 * A page that records what it is asked: `shownNow` decides whether a
 * `waitForSelector` finds its selector, `values` answers each `evaluate`
 * by a part of its script.
 */
function fakePage(
  options: {
    shownNow?: (css: string) => boolean
    values?: Array<[string, unknown]>
  } = {}
): any {
  const listeners = new Map<string, Listener[]>()
  return {
    listeners,
    asked: [] as string[],
    on(event: string, listener: Listener) {
      listeners.set(event, [...(listeners.get(event) ?? []), listener])
    },
    async waitForSelector(css: string, opts: { timeout: number }) {
      this.asked.push(`wait ${css} ${opts.timeout}`)
      if (options.shownNow != null && !options.shownNow(css))
        throw new Error(`Waiting for ${css} failed`)
      return {}
    },
    async waitForFunction(script: string, opts: { timeout: number }) {
      this.asked.push(`until ${script} ${opts.timeout}`)
      return { jsonValue: async () => ({ bearing: -15, x: 1, z: -2 }) }
    },
    async evaluate(script: string) {
      this.asked.push(`evaluate ${script}`)
      const found = (options.values ?? []).find(([part]) =>
        script.includes(part)
      )
      return found?.[1]
    },
    async evaluateOnNewDocument() {},
    setDefaultTimeout() {}
  }
}

/** A Mason device that records each command it is sent. */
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
      dragAndDrop: record('dragAndDrop'),
      evalBrowserScript: record('evalBrowserScript'),
      openLink: record('openLink'),
      takeScreenshot: record('takeScreenshot'),
      pointerDown: record('pointerDown'),
      pointerMove: record('pointerMove'),
      pointerUp: record('pointerUp'),
      vars: async () => ({ fieldProbe: 'true' })
    }
  }
}

/** A scoring screen over fakes, with its presses recorded as `presses`. */
function fakeScoring(
  page = fakePage(),
  device = fakeDevice()
): Scoring & { presses: string[]; steps: unknown[] } {
  const presses: string[] = []
  const scorer: any = {
    click: async (label: string) => {
      presses.push(`click ${label}`)
    },
    press: async (css: string, what: string) => {
      presses.push(`press ${what} ${css}`)
    },
    go: async (path: string) => {
      presses.push(`go ${path}`)
    },
    finished: async () => {
      presses.push('finished')
    }
  }
  const resized: unknown[] = []
  return {
    ctx: {
      artifact: (name: string) => `/run/${name}`
    } as any,
    world: {
      ids: { game: 'G', awayUser1: 'U1' },
      accounts: { scorer: { email: 'a@example.test', password: 'p' } }
    } as any,
    scorer,
    m: device.m,
    page,
    session: {
      resize: async (size: unknown) => {
        resized.push(size)
      },
      close: async () => {
        presses.push('closed')
      }
    } as any,
    field: {
      evaluate: async () => true as any,
      tap: async (at: [number, number]) => {
        presses.push(`field tap ${at.join(',')}`)
      },
      drag: async (from: [number, number], to: [number, number]) => {
        presses.push(`field drag ${from.join(',')} ${to.join(',')}`)
      }
    },
    path: '/games/G/score',
    unexpected: [],
    saves: [],
    presses,
    steps: device.steps
  }
}

describe('home-runs-a rig', function () {
  this.timeout(10000)

  it('names labels exactly, by their start and by a part', function () {
    expect(labelled('Ball')).equals('[aria-label="Ball"]')
    expect(labelStarts("Fielder's")).equals('[aria-label^="Fielder\'s"]')
    expect(labelHolds('Owls 1 · Hawks 0')).equals(
      '[aria-label*="Owls 1 · Hawks 0"]'
    )
  })

  it('counts only the writes a scoring screen never sends', function () {
    expect(unexpectedWrite('GET', '/api/v1/games/g')).equals(false)
    expect(unexpectedWrite('HEAD', '/api/v1/x')).equals(false)
    expect(unexpectedWrite('OPTIONS', '/api/v1/x')).equals(false)
    expect(unexpectedWrite('POST', '/assets/x')).equals(false)
    expect(unexpectedWrite('POST', '/api/v1/games/g/events')).equals(false)
    expect(unexpectedWrite('POST', '/api/v1/games/g/swap-sides')).equals(false)
    expect(unexpectedWrite('PUT', '/api/v1/teams/t/roster-players')).equals(
      false
    )
    expect(unexpectedWrite('POST', '/api/v1/games/g/guest-players')).equals(
      false
    )
    expect(unexpectedWrite('POST', '/api/v1/analytics/events')).equals(false)
    expect(unexpectedWrite('PATCH', '/api/v1/games/g')).equals(true)
    expect(unexpectedWrite('PUT', '/api/v1/games/g/events')).equals(true)
  })

  it('fills the bases a mask names with Players 6, 7 and 8', function () {
    expect(basesOf(0)).deep.equals([])
    expect(basesOf(5)).deep.equals([
      ['First base', 'Player 6'],
      ['Third base', 'Player 8']
    ])
    expect(runnersOf(6)).deep.equals([7, 8])
    expect(runnersOf(7)).deep.equals([6, 7, 8])
  })

  it('moves a stroke whole back inside the window', function () {
    expect(strokeInside([300, 400], [427, 431], [390, 844])).deep.equals([
      [255, 400],
      [382, 431]
    ])
    expect(strokeInside([2, 4], [50, 60], [390, 844])).deep.equals([
      [8, 8],
      [56, 64]
    ])
    expect(strokeInside([100, 100], [200, 200], [390, 844])).deep.equals([
      [100, 100],
      [200, 200]
    ])
  })

  it('tells boxes that touch from boxes that overlap', function () {
    const box = { left: 0, right: 10, top: 0, bottom: 10 }
    expect(apart(box, { left: 10, right: 20, top: 0, bottom: 10 })).equals(true)
    expect(apart(box, { left: 0, right: 10, top: 10, bottom: 20 })).equals(true)
    expect(apart({ left: 10, right: 20, top: 0, bottom: 10 }, box)).equals(true)
    expect(apart({ left: 0, right: 10, top: 10, bottom: 20 }, box)).equals(true)
    expect(apart(box, { left: 5, right: 15, top: 5, bottom: 15 })).equals(false)
  })

  it('seeds the world, has the first batter bat, signs in and opens the score screen', async function () {
    const page = fakePage()
    const { m, steps } = fakeDevice()
    const done: string[] = []
    const ctx: any = {
      stack: {
        origin: 'https://stack.example.test',
        control: {
          sql: async (text: string, values: unknown[]) => {
            done.push(`sql ${text} ${JSON.stringify(values)}`)
            return { rows: [], rowCount: 1 }
          },
          rateLimits: async () => {
            done.push('rate limits cleared')
          }
        }
      },
      fixture: async (name: string) => {
        done.push(`fixture ${name}`)
        return { ids: { game: 'G7', awayUser1: 'U1' }, accounts: {} }
      },
      browser: async (size: unknown) => {
        done.push(`browser ${JSON.stringify(size)}`)
        return { m, page, close: async () => undefined }
      },
      signIn: async (role: string) => {
        done.push(`sign in ${role}`)
      }
    }
    const s = await openScoring(ctx, {
      bats: 'left',
      size: { width: 390, height: 844 },
      observeNetwork: true
    })
    expect(done).deep.equals([
      'fixture scoring-field',
      'sql update users set bats = $1 where id = $2 ["left","U1"]',
      'rate limits cleared',
      'browser {"width":390,"height":844}',
      'sign in scorer'
    ])
    expect(s.path).equals('/games/G7/score')
    expect(steps.at(-1)).deep.equals([
      'openLink',
      { link: 'https://stack.example.test/games/G7/score' }
    ])
    // What the page writes from here on is watched.
    const request = (method: string, url: string, body?: string): any => ({
      method: () => method,
      url: () => url,
      fetchPostData: async () => body
    })
    for (const listener of page.listeners.get('request')) {
      listener(request('GET', 'https://stack.example.test/app.js'))
      listener(request('PATCH', 'https://stack.example.test/api/v1/games/G7'))
      listener(
        request(
          'POST',
          'https://stack.example.test/api/v1/games/G7/events',
          '{"plays":[1]}'
        )
      )
      listener(
        request('POST', 'https://stack.example.test/api/v1/games/G7/events')
      )
    }
    expect(s.unexpected).deep.equals(['PATCH /api/v1/games/G7'])
    expect(await Promise.all(s.saves)).deep.equals([{ plays: [1] }, {}])
  })

  it('opens with the first batter switch-hitting in a desktop window by default, and needs control routes', async function () {
    const ctx: any = {
      stack: { origin: 'https://s.example.test' },
      fixture: async () => ({ ids: { game: 'G' }, accounts: {} })
    }
    let failure: unknown
    await openScoring(ctx).catch((error: unknown) => {
      failure = error
    })
    expect(String(failure)).contains('no control routes')
  })

  it('waits for a selector to show or go, and counts its matches', async function () {
    const page = fakePage({ values: [['querySelectorAll', 3]] })
    const s = { page }
    await shown(s, '#a')
    await shown(s, '#b', 500)
    await gone(s, '#c')
    expect(await count(s, '#d')).equals(3)
    expect(page.asked[0]).equals('wait #a 15000')
    expect(page.asked[1]).equals('wait #b 500')
    expect(page.asked[2]).equals(
      'until document.querySelector("#c") == null 15000'
    )
  })

  it('reads the guide and the scene, and waits for frames', async function () {
    const page = fakePage()
    const s = { page }
    expect(await readGuide(s)).deep.equals({ bearing: -15, x: 1, z: -2 })
    expect(page.asked[0]).contains(GUIDE)
    expect(sceneHolds('home-run-celebration')).contains(
      'getObjectByName("home-run-celebration")'
    )
    await sceneHas(s, 'x')
    await sceneHas(s, 'y', false, 100)
    expect(page.asked[1]).not.contains('!(')
    expect(page.asked[2]).match(/^until !\(\(\) =>/)
    expect(page.asked[2]).match(/ 100$/)
    await afterFrames(s, 4)
    expect(page.asked[3]).contains('let n = 4')
  })

  it('resizes and waits for the new width, then takes a picture', async function () {
    const s = fakeScoring()
    await resize(s, { width: 402, height: 579 })
    expect((s.page as any).asked[0]).contains('window.innerWidth === 402')
    await shot(s, 'home-after')
    expect(s.steps.at(-1)).deep.equals([
      'takeScreenshot',
      { path: '/run/home-after.png' }
    ])
  })

  it('presses controls and Undo', async function () {
    const s = fakeScoring()
    await tap(s, 'Ball')
    await undo(s)
    expect(s.presses).deep.equals([
      'click Ball',
      'press Undo [aria-label^="Undo "]:not([aria-disabled="true"])'
    ])
  })

  it('taps again until what it opens shows, and says when it never does', async function () {
    const opened = fakeScoring(
      fakePage({ shownNow: css => css === '[aria-label="Overrides"]' })
    )
    expect(
      await tapUntil(opened, 'Open scoring menu', '[aria-label="Overrides"]', 4)
    ).equals(true)
    expect(opened.presses).length(1)
    const never = fakeScoring(fakePage({ shownNow: () => false }))
    expect(await tapUntil(never, 'Menu', '#x', 3)).equals(false)
    expect(never.presses).length(3)
  })

  it('puts players on bases through Overrides', async function () {
    const s = fakeScoring()
    await overrideBases(s, [])
    expect(s.presses).deep.equals([])
    await overrideBases(s, [['Third base', 'Player 8']])
    expect(s.presses.map(p => p.split(' [')[0])).deep.equals([
      'press Open scoring menu',
      'press Overrides',
      'press Third base',
      'press Choose Third base Player 8',
      'press Apply Override'
    ])
    expect(s.presses[3]).contains(
      '[aria-label^="Choose Third base Player 8 #"]'
    )
  })

  it('chooses a hit and plays it on the field', async function () {
    const single = fakeScoring(
      fakePage({ values: [['getBoundingClientRect', [100, 200]]] })
    )
    single.field.evaluate = async (expression: string): Promise<any> =>
      expression.includes('selectableIds')
        ? ['defense-1']
        : expression.includes('getBoundingClientRect')
          ? [100, 200]
          : expression.includes('elementFromPoint')
            ? [10, 20]
            : true
    await chooseHit(single, 'Single')
    expect(single.presses).deep.equals([
      'click Swing in Play',
      'click Single',
      'field drag 100,200 100,188',
      'field tap 100,200'
    ])
    const homeRun = fakeScoring()
    homeRun.field.evaluate = async (expression: string): Promise<any> =>
      expression.includes('getBoundingClientRect') &&
      !expression.includes('[aria-label^="Drag up')
        ? expression.includes('[r.x, r.y')
          ? [0, 0, 100, 200]
          : [50, 100]
        : true
    await chooseHit(homeRun, 'Home Run')
    expect(homeRun.presses.slice(0, 3)).deep.equals([
      'click Swing in Play',
      'click Home Run',
      'field drag 50,100 50,36'
    ])
  })

  it('holds, moves and lets go of the pointer', async function () {
    const s = fakeScoring()
    await pressAt(s, [10.4, 20.6])
    await moveTo(s, [30.2, 40.8], 3)
    await moveTo(s, [1, 2])
    await release(s)
    expect(s.steps).deep.equals([
      ['pointerDown', { x: 10, y: 21 }],
      ['pointerMove', { x: 30, y: 41, steps: 3 }],
      ['pointerMove', { x: 1, y: 2, steps: 1 }],
      ['pointerUp', {}]
    ])
  })

  it('reads the server through the API as the scorer', async function () {
    const cleared: unknown[] = []
    const fetched: string[] = []
    const realFetch = globalThis.fetch
    globalThis.fetch = (async (url: URL, init: RequestInit) => {
      fetched.push(
        `${String(url)} ${new Headers(init.headers).get('authorization')}`
      )
      return new Response('{"plays":[]}', { status: 200 })
    }) as any
    try {
      const s = fakeScoring()
      s.ctx = {
        stack: {
          origin: 'https://stack.example.test',
          control: {
            rateLimits: async (body: unknown) => {
              cleared.push(body)
            }
          }
        }
      } as any
      const answer = await apiRead(s, '/games/G/events', async api => {
        expect(api).equals('https://stack.example.test/api/v1')
        return 'token'
      })
      expect(answer).deep.equals({ plays: [] })
      expect(cleared).length(1)
      expect(fetched).deep.equals([
        'https://stack.example.test/api/v1/games/G/events Bearer token'
      ])
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('closes the screen after work that passed, and leaves a failed one up', async function () {
    const passed = fakeScoring()
    let worked = false
    await withScoring(
      {} as any,
      {},
      async () => {
        worked = true
      },
      async () => passed
    )
    expect(worked).equals(true)
    expect(passed.presses).deep.equals(['finished', 'closed'])
    const failed = fakeScoring()
    let failure: unknown
    await withScoring(
      {} as any,
      {},
      async () => {
        throw new Error('broke')
      },
      async () => failed
    ).catch((error: unknown) => {
      failure = error
    })
    expect(String(failure)).contains('broke')
    expect(failed.presses).deep.equals([])
    await close(failed)
    expect(failed.presses).deep.equals(['closed'])
  })
})
