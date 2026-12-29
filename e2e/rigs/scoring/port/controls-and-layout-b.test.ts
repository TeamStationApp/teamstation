import { expect } from 'chai'
import { describe, it } from 'mocha'

import { fakeNetwork, sessionOver } from '../fakeNetwork'
import {
  field,
  fieldReady,
  frames,
  gone,
  hold,
  holds,
  moveTo,
  opacityOf,
  openScoringScreen,
  overrideBases,
  present,
  press,
  projected,
  readGuide,
  rect,
  reducedMotion,
  release,
  resize,
  restingRect,
  sameRect,
  scene,
  shot,
  shown,
  steady,
  tap,
  unexpectedWrite
} from './controls-and-layout-b'

const BOX = { x: 1, y: 2, width: 3, height: 4, bottom: 6, right: 4 }

/**
 * A page that answers a control's location with a still box, and any other
 * script with `answer`; it records what it was asked.
 */
function fakePage(answer: (script: string) => unknown = () => null): any {
  return {
    evaluated: [] as string[],
    waited: [] as unknown[][],
    nodes: new Set<string>(),
    async evaluate(script: unknown) {
      const text = String(script)
      this.evaluated.push(text)
      if (text.includes('checkVisibility')) return [10, 20, 30, 40]
      return answer(text)
    },
    async waitForSelector(css: string, options: unknown) {
      this.waited.push([css, options])
      return {}
    },
    async waitForFunction(...args: unknown[]) {
      this.waited.push(args)
    },
    async $(css: string) {
      return (this.nodes as Set<string>).has(css) ? {} : null
    },
    async $eval(css: string, fn: (node: any) => unknown) {
      return fn({
        getBoundingClientRect: () => ({
          x: 1,
          y: 2,
          width: 3,
          height: 4,
          bottom: 6,
          right: 4
        })
      })
    },
    async evaluateOnNewDocument() {},
    setDefaultTimeout() {}
  }
}

function fakeDevice(vars: Record<string, string> = {}): {
  m: any
  steps: unknown[][]
} {
  const steps: unknown[][] = []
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
      pointerDown: record('pointerDown'),
      pointerMove: record('pointerMove'),
      pointerUp: record('pointerUp'),
      takeScreenshot: record('takeScreenshot'),
      vars: async () => vars
    }
  }
}

describe('controls-and-layout-b rig', function () {
  this.timeout(20000)

  it('counts only writes that are no save as unexpected', function () {
    expect(unexpectedWrite('GET', '/api/v1/games/1')).equals(false)
    expect(unexpectedWrite('HEAD', '/api/v1/games/1')).equals(false)
    expect(unexpectedWrite('OPTIONS', '/api/v1/games/1')).equals(false)
    expect(unexpectedWrite('POST', '/assets/x')).equals(false)
    expect(unexpectedWrite('POST', '/api/v1/games/1/events')).equals(false)
    expect(unexpectedWrite('POST', '/api/v1/games/1/swap-sides')).equals(false)
    expect(unexpectedWrite('PUT', '/api/v1/teams/1/roster-players')).equals(
      false
    )
    expect(unexpectedWrite('POST', '/api/v1/teams/1/guest-players')).equals(
      false
    )
    expect(unexpectedWrite('POST', '/api/v1/analytics/events')).equals(false)
    expect(unexpectedWrite('PATCH', '/api/v1/games/1')).equals(true)
  })

  it('opens a set-up world on its scoring screen, signed in, watching writes', async function () {
    const page = fakePage()
    const { m, steps } = fakeDevice()
    const sql: unknown[][] = []
    const opened: unknown[] = []
    const signedIn: unknown[] = []
    const ctx: any = {
      stack: {
        origin: 'https://stack.example.test/',
        control: {
          sql: async (text: string, values: unknown[]) => {
            sql.push([text, values])
            return { rows: [], rowCount: 0 }
          }
        }
      },
      fixture: async (name: string) => ({
        world: name,
        ids: { game: 'g9', awayUser1: 'u1', awayTeam: 't1' }
      }),
      browser: async (size: unknown, emulation: unknown) => {
        opened.push([size, emulation])
        return sessionOver(m, page, { network: log.network })
      },
      signIn: async (role: string, on: unknown) => {
        signedIn.push([role, on === m])
        // The sign-in form's own write, before the scoring screen's.
        log.send('POST', 'https://x.test/api/v1/auth/password')
      }
    }
    const log = fakeNetwork()
    const s = await openScoringScreen(ctx, {
      size: { width: 390, height: 844 },
      touch: true,
      phoneLayout: true,
      bats: 'left',
      awayTeamName: 'Long Name',
      observeNetwork: true
    })
    expect(s.world.ids.game).equals('g9')
    expect(sql).deep.equals([
      ['update users set bats = $1 where id = $2', ['left', 'u1']],
      ['update teams set name = $1 where id = $2', ['Long Name', 't1']]
    ])
    expect(opened).deep.equals([
      [
        { width: 390, height: 844 },
        {
          observeNetwork: true,
          touch: { width: 390, height: 844 },
          phoneLayout: true
        }
      ]
    ])
    expect(signedIn).deep.equals([['scorer', true]])
    expect(steps).deep.equals([
      ['openLink', { link: 'https://stack.example.test/' }],
      ['openLink', { link: 'https://stack.example.test/games/g9/score' }]
    ])
    log.send('PATCH', 'https://x.test/api/v1/games/g9')
    log.send('POST', 'https://x.test/api/v1/games/g9/events')
    expect(await s.unexpected()).deep.equals(['PATCH /api/v1/games/g9'])

    const plain = await openScoringScreen(
      { ...ctx, stack: { ...ctx.stack } },
      { observeNetwork: true }
    )
    log.send('GET', 'https://x.test/api/v1/games/g9')
    expect(await plain.unexpected()).deep.equals([])
    expect(opened[1]).deep.equals([
      { width: 1200, height: 900 },
      { observeNetwork: true }
    ])
    expect(sql).length(2)
  })

  it('blocks without a stack whose database can be set up', async function () {
    const ctx: any = { stack: { origin: 'https://x.test' } }
    let thrown: unknown
    try {
      await openScoringScreen(ctx)
    } catch (error) {
      thrown = error
    }
    expect(String(thrown)).includes('needs a stack whose database')
  })

  it('presses controls by label or selector, once still', async function () {
    const page = fakePage()
    const { m, steps } = fakeDevice()
    await tap({ m, page }, 'Ball')
    await press({ m, page }, '[aria-label^="Undo "]')
    expect(steps.filter(([name]) => name === 'tapOnPoint')).deep.equals([
      ['tapOnPoint', { point: '25,40' }],
      ['tapOnPoint', { point: '25,40' }]
    ])
  })

  it('waits for an element to show or go, and says whether it is there', async function () {
    const page = fakePage()
    const { m } = fakeDevice()
    await shown({ m, page }, '.a')
    await gone({ m, page }, '.b', 500)
    expect(page.waited).deep.equals([
      ['.a', { timeout: 15000 }],
      ['.b', { hidden: true, timeout: 500 }]
    ])
    page.nodes.add('.c')
    expect(await present({ m, page }, '.c')).equals(true)
    expect(await present({ m, page }, '.d')).equals(false)
    await fieldReady({ m, page })
    expect(page.waited.at(-1)).deep.equals([
      'canvas[data-field-ready="true"]',
      { timeout: 30000 }
    ])
  })

  it('measures a box, and where it comes to rest', async function () {
    const page = fakePage()
    const { m } = fakeDevice()
    expect(await rect({ m, page }, '.a')).deep.equals(BOX)
    expect(await restingRect({ m, page }, '.a')).deep.equals(BOX)
    expect(sameRect(BOX, { ...BOX, x: 1.2 })).equals(true)
    expect(sameRect(BOX, { ...BOX, y: 3 })).equals(false)
  })

  it('reads until two reads agree, and fails when they never do', async function () {
    const reads = [1, 2, 2]
    expect(
      await steady(async () => reads.shift(), 'n', undefined, 1000, 1)
    ).equals(2)
    let n = 0
    let thrown: unknown
    try {
      await steady(async () => n++, 'the count', undefined, 30, 5)
    } catch (error) {
      thrown = error
    }
    expect(String(thrown)).includes('the count never came to rest')
  })

  it('checks a state holds for a while, and fails when it breaks', async function () {
    let asked = 0
    await holds(
      async () => {
        asked++
      },
      40,
      10
    )
    expect(asked).greaterThan(1)
    let thrown: unknown
    try {
      await holds(
        async () => {
          if (asked++ > 6) throw new Error('broke')
        },
        2000,
        5
      )
    } catch (error) {
      thrown = error
    }
    expect(String(thrown)).includes('broke')
  })

  it('resizes and waits for the new layout', async function () {
    const page = fakePage()
    const sizes: unknown[] = []
    await resize(
      {
        page,
        session: {
          resize: async (size: unknown) => {
            sizes.push(size)
          }
        } as any
      },
      { width: 844, height: 390 }
    )
    expect(sizes).deep.equals([{ width: 844, height: 390 }])
    expect(page.waited[0][0]).equals(
      'window.innerWidth === 844 && window.innerHeight === 390'
    )
    expect(page.evaluated[0]).includes('requestAnimationFrame')
  })

  it('sets the motion setting', async function () {
    const page = fakePage()
    const set: unknown[] = []
    const m = {
      setDeviceEmulation: async (value: unknown) => {
        set.push(value)
      },
      evalBrowserScript: async () => ({ data: '[]' })
    }
    await reducedMotion({ m, page }, true)
    await reducedMotion({ m, page }, false)
    expect(set).deep.equals([
      { mediaFeatures: { 'prefers-reduced-motion': 'reduce' } },
      { mediaFeatures: { 'prefers-reduced-motion': 'no-preference' } }
    ])
  })

  it('reads the scene, frames and projections', async function () {
    const page = fakePage(script => {
      if (script.includes('ball-arc')) return { bearing: 3, x: 1, z: 2 }
      if (script.includes('return project(')) return [5, 6]
      if (script.includes('performance.now')) return [1, 0.5]
      return 'other'
    })
    const { m } = fakeDevice()
    const s = { m, page }
    expect(await readGuide(s)).deep.equals({ bearing: 3, x: 1, z: 2 })
    expect(await projected(s, 1, 2, 3)).deep.equals({ x: 5, y: 6 })
    expect(page.evaluated.at(-1)).includes('return project(1, 2, 3)')
    expect(await frames(s, opacityOf('.hint'), 100)).deep.equals([1, 0.5])
    expect(page.evaluated.at(-1)).includes(
      'Number(getComputedStyle(document.querySelector(".hint")).opacity)'
    )
    expect(await scene(s, 'return 1')).equals('other')
    expect(page.evaluated.at(-1)).includes('No field scene')
  })

  it('holds, moves and lets go of a press, and keeps pictures', async function () {
    const page = fakePage()
    const { m, steps } = fakeDevice()
    await hold({ m, page }, { x: 1.4, y: 2.6 })
    await hold({ m, page }, { x: 1, y: 2 }, 'touch')
    await moveTo({ m, page }, { x: 3.2, y: 4.8 }, 8)
    await moveTo({ m, page }, { x: 3, y: 4 })
    await release({ m, page })
    await shot(
      { m, ctx: { artifact: (name: string) => `/run/${name}` } as any },
      'one'
    )
    expect(steps).deep.equals([
      ['pointerDown', { x: 1, y: 3 }],
      ['pointerDown', { x: 1, y: 2, pointerType: 'touch' }],
      ['pointerMove', { x: 3, y: 5, steps: 8 }],
      ['pointerMove', { x: 3, y: 4, steps: 1 }],
      ['pointerUp', {}],
      ['takeScreenshot', { path: '/run/one.png' }]
    ])
  })

  it('drives the field through Mason', async function () {
    const page = fakePage()
    const { m, steps } = fakeDevice({ fieldProbe: '[7,8]' })
    const driver = field({ m, page })
    expect(await driver.evaluate('1')).deep.equals([7, 8])
    await driver.tap([1, 2])
    expect(steps.at(-1)).deep.equals(['tapOnPoint', { point: '1,2' }])
  })

  it('puts players on bases through Overrides', async function () {
    const page = fakePage()
    const { m, steps } = fakeDevice()
    await overrideBases({ m, page }, [['First base', 'Player 6']])
    expect(page.waited.map((call: unknown[]) => call[0])).deep.equals([
      '[aria-label="Overrides"]:not([aria-disabled="true"]):not(:disabled)',
      '[aria-label^="Choose First base "]'
    ])
    expect(steps.filter(([name]) => name === 'tapOnPoint')).length(5)
    const pressed = page.evaluated.filter((text: string) =>
      text.includes('checkVisibility')
    )
    expect(
      pressed.some((text: string) =>
        text.includes('Choose First base Player 6 #')
      )
    ).equals(true)
    expect(pressed.at(-1)).includes('Apply Override')
  })
})
