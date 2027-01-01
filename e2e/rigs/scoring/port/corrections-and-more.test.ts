import { expect } from 'chai'
import { JSDOM } from 'jsdom'
import { describe, it } from 'mocha'

import type { NetworkLog } from '../../../core/networkLog'
import { staying } from '../../staying'
import { fakeNetwork, sessionOver } from '../fakeNetwork'
import {
  attribute,
  boxOf,
  centreOf,
  check,
  chooseHit,
  type Desk,
  fromMenu,
  gone,
  hiddenWatch,
  hold,
  holds,
  key,
  labelled,
  MOVE_PREVIEW,
  movePreview,
  moveTo,
  onElement,
  openGame,
  overrideBases,
  present,
  press,
  pressUncovered,
  reach,
  ready,
  release,
  SCORE_SIZE,
  shot,
  shown,
  stroke,
  styleOf,
  toBackground,
  toFront,
  UNCOVERED,
  undoLabel,
  unexpectedWrite,
  until,
  watchHidden,
  withGame
} from './corrections-and-more'

type Answer = (script: string) => unknown

/** A page that answers `evaluate` through `answer` and waits as `waits` say. */
function fakePage(
  answer: Answer = () => null,
  waits: { missing?: Set<string>; failFirst?: Map<string, number> } = {}
): any {
  const calls: unknown[][] = []
  return {
    calls,
    async evaluate(script: string) {
      calls.push(['evaluate', script])
      return answer(script)
    },
    async evaluateOnNewDocument(script: string) {
      calls.push(['preload', script.length > 0])
    },
    setDefaultTimeout(ms: number) {
      calls.push(['timeout', ms])
    },
    async $(css: string) {
      calls.push(['$', css])
      return waits.missing?.has(css) === true ? null : {}
    },
    async waitForSelector(css: string, options: unknown) {
      calls.push(['waitForSelector', css, options])
      const left = waits.failFirst?.get(css) ?? 0
      if (left > 0) {
        waits.failFirst!.set(css, left - 1)
        throw new Error(`Timed out waiting for ${css}`)
      }
      return {}
    },
    async waitForFunction(test: string, options: unknown) {
      calls.push(['waitForFunction', test, options])
    }
  }
}

/** A Mason browser that records its steps and answers field probes. */
function fakeDevice(probe: Answer = () => null): { m: any; steps: any[] } {
  const steps: any[] = []
  let last = ''
  const record =
    (name: string) =>
    async (options: any): Promise<void> => {
      steps.push([name, options])
      if (name === 'evalBrowserScript') last = String(options.script)
    }
  return {
    steps,
    m: {
      tapOnPoint: record('tapOnPoint'),
      dragAndDrop: record('dragAndDrop'),
      evalBrowserScript: record('evalBrowserScript'),
      pointerDown: record('pointerDown'),
      pointerMove: record('pointerMove'),
      pointerUp: record('pointerUp'),
      pressKey: record('pressKey'),
      openLink: record('openLink'),
      openTab: record('openTab'),
      closeTab: record('closeTab'),
      switchTab: record('switchTab'),
      takeScreenshot: record('takeScreenshot'),
      inputText: record('inputText'),
      vars: async () => ({ fieldProbe: JSON.stringify(probe(last)) })
    }
  }
}

function fakeCtx(
  page: any,
  m: any,
  options: {
    pagesOrigin?: string
    control?: boolean
    network?: NetworkLog
  } = {}
): { ctx: any; log: unknown[][] } {
  const log: unknown[][] = []
  const ctx = {
    stack: {
      origin: 'https://stack.example.test',
      pagesOrigin: options.pagesOrigin,
      control:
        options.control === false
          ? undefined
          : {
              sql: async (text: string, values: unknown[]) => {
                log.push(['sql', text, values])
                return { rows: [], rowCount: 1 }
              }
            }
    },
    fixture: async (name: string) => {
      log.push(['fixture', name])
      return { ids: { game: 'G7', awayUser1: 'U1' }, accounts: {} }
    },
    browser: async (size: unknown, emulation: unknown) => {
      log.push(['browser', size, emulation])
      return sessionOver(m, page, {
        network: options.network ?? fakeNetwork().network,
        close: async () => {
          log.push(['close'])
        }
      })
    },
    signIn: async (role: string) => {
      log.push(['signIn', role])
    },
    checkpoint: async (id: string, spec: any, on: unknown) => {
      log.push(['checkpoint', id, on === m])
      await spec.readBack()
    },
    artifact: (name: string) => `/run/${name}`
  }
  return { ctx, log }
}

/** A desk over fakes, its scorer recording what it pressed. */
function fakeDesk(
  page: any,
  m: any,
  extra: Partial<Desk> = {}
): { desk: Desk; pressed: string[]; log: unknown[][] } {
  const pressed: string[] = []
  const { ctx, log } = fakeCtx(page, m, { pagesOrigin: 'https://pages.test' })
  const desk = {
    ctx,
    world: { ids: { game: 'G7' }, accounts: {} },
    session: { m, page, close: async () => undefined },
    scorer: {
      click: async (label: string) => {
        pressed.push(label)
      },
      press: async (css: string, what?: string) => {
        pressed.push(`css ${what ?? css}`)
      },
      type: async (text: string) => {
        pressed.push(`type ${text}`)
      }
    },
    m,
    page,
    field: {
      evaluate: async () => true,
      tap: async () => undefined,
      drag: async () => undefined
    },
    scorePath: '/games/G7/score',
    unexpected: async () => [],
    ...extra
  } as unknown as Desk
  return { desk, pressed, log }
}

describe('corrections-and-more rig', function () {
  this.timeout(10000)

  it('counts only writes that are no save as unexpected', function () {
    expect(unexpectedWrite('GET', '/api/v1/games/g')).equals(false)
    expect(unexpectedWrite('POST', '/assets/x')).equals(false)
    expect(unexpectedWrite('POST', '/api/v1/games/g/events')).equals(false)
    expect(unexpectedWrite('POST', '/api/v1/analytics/events')).equals(false)
    expect(unexpectedWrite('POST', '/api/v1/teams/t/roster-players')).equals(
      false
    )
    expect(unexpectedWrite('DELETE', '/api/v1/games/g')).equals(true)
  })

  it('names a control by its exact label', function () {
    expect(labelled("Catcher's Interference")).equals(
      `[aria-label="Catcher's Interference"]`
    )
  })

  it('opens a fresh game signed in, at its size, and notes stray writes', async function () {
    const page = fakePage()
    const { m, steps } = fakeDevice()
    const network = fakeNetwork()
    const { ctx, log } = fakeCtx(page, m, { network: network.network })
    const desk = await openGame(ctx, {
      bats: 'right',
      touch: true,
      size: { width: 390, height: 844 },
      observeNetwork: true
    })
    expect(log[0]).deep.equals(['fixture', 'scoring-field'])
    expect(log[1]).deep.equals([
      'sql',
      'update users set bats = $1 where id = $2',
      ['right', 'U1']
    ])
    expect(log[2]).deep.equals([
      'browser',
      { width: 390, height: 844 },
      { observeNetwork: true, touch: { width: 390, height: 844 } }
    ])
    expect(log).deep.includes(['signIn', 'scorer'])
    expect(desk.scorePath).equals('/games/G7/score')
    expect(steps.map(step => step[1].link)).deep.equals([
      'https://stack.example.test/',
      'https://stack.example.test/games/G7/score'
    ])
    network.send('POST', 'https://s.test/api/v1/games/G7/events')
    network.send('GET', 'https://s.test/api/v1/games/G7')
    network.send('DELETE', 'https://s.test/api/v1/games/G7')
    expect(await desk.unexpected()).deep.equals(['DELETE /api/v1/games/G7'])
  })

  it('opens at the desktop size, leaving a switch hitter as the world has him', async function () {
    const page = fakePage()
    const { m } = fakeDevice()
    const { ctx, log } = fakeCtx(page, m)
    await openGame(ctx, { bats: 'switch', observeNetwork: true })
    expect(log.some(entry => entry[0] === 'sql')).equals(false)
    expect(log[1]).deep.equals([
      'browser',
      SCORE_SIZE,
      { observeNetwork: true }
    ])
  })

  it('refuses to set the batter on a stack with no control routes', async function () {
    const { m } = fakeDevice()
    const { ctx } = fakeCtx(fakePage(), m, { control: false })
    let error: unknown
    await openGame(ctx, { bats: 'left' }).catch((e: unknown) => {
      error = e
    })
    expect(String(error)).includes('no control routes')
  })

  it('closes the browser after the work, and not after a failure', async function () {
    const page = fakePage()
    const { m } = fakeDevice()
    const { ctx, log } = fakeCtx(page, m)
    let seen: Desk | undefined
    await withGame(ctx, { observeNetwork: true }, async desk => {
      seen = desk
    })
    expect(seen?.page).equals(page)
    expect(log.at(-1)).deep.equals(['close'])
    const failing = fakeCtx(page, m)
    let error: unknown
    await withGame(failing.ctx, { observeNetwork: true }, async () => {
      throw new Error('no')
    }).catch((e: unknown) => {
      error = e
    })
    expect(String(error)).includes('no')
    expect(failing.log.some(entry => entry[0] === 'close')).equals(false)
  })

  it('waits for, reads and measures what the page shows', async function () {
    const page = fakePage(
      script => {
        if (script.includes('getAttribute(')) return 'Undo Ball'
        if (script.includes('getBoundingClientRect'))
          return { x: 10, y: 20, right: 50, bottom: 60, width: 40, height: 40 }
        if (script.includes('getComputedStyle'))
          return { fontSize: '13px', fontWeight: '700' }
        return null
      },
      { missing: new Set([staying('#gone')]) }
    )
    const { m } = fakeDevice()
    const { desk } = fakeDesk(page, m)
    await shown(desk, '#a', 100)
    await gone(desk, '#b')
    await until(desk, 'true', 5)
    await ready(desk)
    expect(await present(desk, '#a')).equals(true)
    expect(await present(desk, '#gone')).equals(false)
    expect(await attribute(desk, '#a', 'aria-label')).equals('Undo Ball')
    expect(await undoLabel(desk)).equals('Undo Ball')
    expect(await centreOf(desk, '#a')).deep.equals([30, 40])
    expect(await styleOf(desk, '#a', ['fontSize'], true)).deep.equals({
      fontSize: '13px',
      fontWeight: '700'
    })
    expect(page.calls).deep.includes([
      'waitForSelector',
      '#b',
      { hidden: true, timeout: 15000 }
    ])
    const ballWait = page.calls.find(
      (call: unknown[]) =>
        call[0] === 'waitForFunction' && String(call[1]).includes('"Ball"')
    )
    expect(ballWait[2]).deep.equals({ timeout: 30000 })
  })

  it('names what it cannot find to measure', async function () {
    const { m } = fakeDevice()
    const { desk } = fakeDesk(fakePage(), m)
    for (const read of [
      async () => await boxOf(desk, '#x'),
      async () => await styleOf(desk, '#x', ['color'])
    ]) {
      let error: unknown
      await read().catch((e: unknown) => {
        error = e
      })
      expect(String(error)).includes('Nothing on the page matches #x')
    }
  })

  it('presses, keys, holds, moves, strokes and lets go through Mason', async function () {
    const { m, steps } = fakeDevice()
    const { desk, pressed } = fakeDesk(fakePage(), m)
    await press(desk, 'Ball')
    await key(desk, 'escape')
    await hold(desk, [10.4, 20.6])
    await hold(desk, [1, 2], 'touch')
    await moveTo(desk, [5, 6])
    await release(desk)
    await stroke(desk, [0, 0], [0, 30], 1)
    await onElement(desk, '#f', 'target.click()')
    await shot(desk, 'after')
    expect(pressed).deep.equals(['Ball'])
    expect(steps.slice(0, 5)).deep.equals([
      ['pressKey', { key: 'escape' }],
      ['pointerDown', { x: 10, y: 21 }],
      ['pointerDown', { x: 1, y: 2, pointerType: 'touch' }],
      ['pointerMove', { x: 5, y: 6, steps: 1 }],
      ['pointerUp', {}]
    ])
    expect(steps.slice(5, 8)).deep.equals([
      ['pointerDown', { x: 0, y: 0 }],
      ['pointerMove', { x: 0, y: 30, steps: 1 }],
      ['pointerUp', {}]
    ])
    expect(steps[8][0]).equals('evalBrowserScript')
    expect(steps[8][1].script).includes('target.click()')
    expect(steps[9]).deep.equals(['takeScreenshot', { path: '/run/after.png' }])
  })

  it('scrolls a row out from under a footer once it is there', async function () {
    const { m, steps } = fakeDevice()
    const page = fakePage()
    const { desk } = fakeDesk(page, m)
    await reach(desk, 'Add Mike T to Lineup')
    expect(page.calls[0][1]).equals('[aria-label="Add Mike T to Lineup"]')
    expect(steps[0][1].script).includes("scrollIntoView({ block: 'center' })")
  })

  it('taps a backdrop where nothing covers it, and says when all of it is', async function () {
    const { m, steps } = fakeDevice()
    const { desk } = fakeDesk(
      fakePage(script =>
        script.includes('elementFromPoint') ? [10.4, 20.6] : null
      ),
      m
    )
    await pressUncovered(desk, '#backdrop')
    expect(steps).deep.equals([['tapOnPoint', { point: '10,21' }]])
    const covered = fakeDesk(fakePage(), m)
    let error: unknown
    await pressUncovered(covered.desk, '#backdrop').catch((e: unknown) => {
      error = e
    })
    expect(String(error)).includes('#backdrop is covered everywhere')
  })

  it('finds the first point of an element nothing covers', function () {
    const dom = new JSDOM('<div id="backdrop"></div><div id="menu"></div>', {
      runScripts: 'outside-only'
    })
    const { document } = dom.window
    const backdrop = document.getElementById('backdrop')!
    const box = new dom.window.DOMRect(0, 0, 100, 100)
    backdrop.getBoundingClientRect = () => box
    // A menu over the left half of the backdrop.
    document.elementFromPoint = (x: number) =>
      x < 50 ? document.getElementById('menu') : backdrop
    const find = dom.window.eval(`(${UNCOVERED})`) as (
      css: string
    ) => [number, number] | null
    const [x, y] = find('#backdrop')!
    expect(x).closeTo(50, 0.5)
    expect(y).closeTo(10, 0.5)
    expect(find('#none')).equals(null)
    document.elementFromPoint = () => null
    expect(find('#backdrop')).equals(null)
  })

  it('runs a page script on an element, as a browser would', async function () {
    const dom = new JSDOM('<button aria-label="Ball">Ball</button>', {
      runScripts: 'outside-only'
    })
    const { desk } = fakeDesk(fakePage(), {
      evalBrowserScript: async ({ script }: { script: string }) =>
        dom.window.eval(`(() => { ${script} })()`)
    })
    await onElement(desk, '[aria-label="Ball"]', 'target.dataset.hit = "yes"')
    expect(
      dom.window.document.querySelector('button')!.getAttribute('data-hit')
    ).equals('yes')
    let error: unknown
    await onElement(desk, '#none', '').catch((e: unknown) => {
      error = e
    })
    expect(String(error)).includes('Nothing matches #none')
  })

  it('answers whether a reading held, and stops at its first change', async function () {
    let n = 0
    const steady = await holds(async () => 7, 30, 5)
    expect(steady).deep.equals({ held: true, first: 7, last: 7 })
    const moving = await holds(async () => n++, 1000, 5)
    expect(moving).deep.equals({ held: false, first: 0, last: 1 })
  })

  it('states a checkpoint on its browser', async function () {
    const { m } = fakeDevice()
    const { desk, log } = fakeDesk(fakePage(), m)
    let ran = false
    await check(desk, 'seen', async () => {
      ran = true
    })
    expect(ran).equals(true)
    expect(log).deep.includes(['checkpoint', 'seen', true])
  })

  it('opens a tab in front and brings the scoring tab back', async function () {
    const { m, steps } = fakeDevice()
    const { desk } = fakeDesk(fakePage(), m)
    await toBackground(desk)
    await toFront(desk)
    expect(steps).deep.equals([
      [
        'openTab',
        { url: 'https://pages.test/background', tabLabel: 'background' }
      ],
      ['closeTab', undefined],
      ['switchTab', { url: '/games/G7/score' }]
    ])
    const bare = fakeDesk(fakePage(), m)
    ;(bare.desk.ctx.stack as any).pagesOrigin = undefined
    await toBackground(bare.desk)
    expect(steps.at(-1)[1].url).equals('about:blank')
  })

  it('has the page keep a reading only while it is hidden', async function () {
    const { window } = new JSDOM('<div id="left" aria-valuenow="4"></div>', {
      runScripts: 'outside-only'
    })
    const { document } = window
    const show = (hidden: boolean): void => {
      Object.defineProperty(document, 'hidden', {
        value: hidden,
        configurable: true
      })
      document.dispatchEvent(new window.Event('visibilitychange'))
    }
    try {
      const { desk } = fakeDesk(
        fakePage(script => window.eval(script)),
        fakeDevice().m
      )
      await watchHidden(desk, '#left', 'aria-valuenow')
      expect(await hiddenWatch(desk)).deep.include({
        hiddenAt: null,
        shownAt: null,
        readings: []
      })
      show(true)
      document.querySelector('#left')!.remove()
      await new Promise(resolve => setTimeout(resolve, 300))
      show(false)
      const kept = await hiddenWatch(desk)
      expect(kept.readings[0]).equals('4')
      expect(kept.readings.at(-1)).equals(null)
      expect(kept.shownAt! - kept.hiddenAt!).at.least(250)
      expect(kept.now).at.least(kept.shownAt!)
      await new Promise(resolve => setTimeout(resolve, 300))
      expect((await hiddenWatch(desk)).readings).length(kept.readings.length)
    } finally {
      window.close()
    }
  })

  it('reads the run preview, and says when the field draws none', async function () {
    const preview = { x: 1, z: 2, line: true }
    const { m } = fakeDevice()
    const { desk } = fakeDesk(
      fakePage(script => (script === MOVE_PREVIEW ? preview : null)),
      m
    )
    expect(await movePreview(desk)).deep.equals(preview)
    const empty = fakeDesk(fakePage(), m)
    let error: unknown
    await movePreview(empty.desk).catch((e: unknown) => {
      error = e
    })
    expect(String(error)).includes('no move preview')
  })

  it('reads the run preview from a drawn scene', function () {
    const dom = new JSDOM('', { runScripts: 'outside-only' })
    const object = (name: string, extra: object = {}): any => ({
      name,
      ...extra,
      children: [] as any[],
      getObjectByName(this: any, wanted: string): any {
        for (const child of this.children as any[]) {
          if (child.name === wanted) return child
          const deeper = child.getObjectByName(wanted)
          if (deeper != null) return deeper
        }
        return undefined
      }
    })
    const scene = object('scene')
    const guide = object('move-preview')
    guide.children.push(
      object('destination-marker', { position: { x: 3, z: -4 } }),
      object('runner-transition-line', { visible: false })
    )
    scene.children.push(guide)
    const fiber = {
      memoizedProps: { value: { getState: () => ({ scene }) } }
    }
    ;(dom.window as any).qaRoots = [{ current: { child: fiber } }]
    expect(dom.window.eval(MOVE_PREVIEW)).deep.equals({
      x: 3,
      z: -4,
      line: false
    })
    ;(dom.window as any).qaRoots = []
    expect(dom.window.eval(MOVE_PREVIEW)).equals(null)
  })

  it('opens a menu item, pressing the menu again until it shows', async function () {
    const page = fakePage(undefined, {
      failFirst: new Map([[labelled('Overrides'), 2]])
    })
    const { m } = fakeDevice()
    const { desk, pressed } = fakeDesk(page, m)
    await fromMenu(desk, 'Overrides')
    expect(pressed).deep.equals([
      'Open scoring menu',
      'Open scoring menu',
      'Open scoring menu',
      'Overrides'
    ])
    const never = fakeDesk(
      fakePage(undefined, {
        failFirst: new Map([[labelled('Settings'), 9]])
      }),
      m
    )
    let error: unknown
    await fromMenu(never.desk, 'Settings').catch((e: unknown) => {
      error = e
    })
    expect(String(error)).includes('Timed out')
    expect(never.pressed).has.length(4)
  })

  it('puts players on bases through Overrides', async function () {
    const page = fakePage(undefined, {
      failFirst: new Map([['[aria-label^="Choose First base "]', 1]])
    })
    const { m } = fakeDevice()
    const { desk, pressed } = fakeDesk(page, m)
    await overrideBases(desk, [
      ['First base', 'Player 6'],
      ['Third base', 'Player 8']
    ])
    expect(pressed).deep.equals([
      'Open scoring menu',
      'Overrides',
      'First base',
      'First base',
      'css Choose First base Player 6',
      'Third base',
      'css Choose Third base Player 8',
      'Apply Override'
    ])
    const stuck = fakeDesk(
      fakePage(undefined, {
        failFirst: new Map([['[aria-label^="Choose Second base "]', 9]])
      }),
      m
    )
    let error: unknown
    await overrideBases(stuck.desk, [['Second base', 'Player 7']]).catch(
      (e: unknown) => {
        error = e
      }
    )
    expect(String(error)).includes('Timed out')
  })

  it('scores a hit: the outcome, its fielder and the trajectory shown', async function () {
    const { m, steps } = fakeDevice(script => {
      if (script.includes('selectableIds')) return ['defense-6']
      if (script.includes('const cover')) return [100, 200]
      if (script.includes("querySelector('canvas')")) return [300, 400]
      return true
    })
    const { maestroDriver } = await import('../../fieldPointer')
    const { desk, pressed } = fakeDesk(fakePage(), m, {
      field: maestroDriver(m)
    })
    await chooseHit(desk, 'Single')
    expect(pressed).deep.equals(['Swing in Play', 'Single'])
    expect(steps.find(step => step[0] === 'dragAndDrop')[1]).deep.equals({
      from: { point: '100,200' },
      to: { point: '100,188' },
      duration: 600
    })
    expect(
      steps.filter(step => step[0] === 'tapOnPoint').at(-1)[1]
    ).deep.equals({ point: '300,400' })
  })
})
