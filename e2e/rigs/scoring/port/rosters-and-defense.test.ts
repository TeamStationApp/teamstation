import { expect } from 'chai'
import { describe, it } from 'mocha'

import { fakeMason } from '../fakeMason'
import { type FakeNetwork, fakeNetwork, sessionOver } from '../fakeNetwork'
import { enabled } from '../webScorer'
import {
  addPlaceholders,
  centre,
  cssColor,
  emulateSafeArea,
  HAPTICS_RECORDER,
  keyName,
  openOn,
  openPlaceholderSheet,
  openRosters,
  overlaps,
  revealScript,
  type Rosters,
  rostersOn,
  scrollScript,
  seedSql,
  signInSize,
  unexpectedWrite
} from './rosters-and-defense'

/**
 * A page whose reads answer from `answer` in turn (the last one again once
 * they run out), and which records its waits and CDP sends.
 */
function fakePage(answers: unknown[] = [null]): any {
  let at = 0
  const page = {
    reads: [] as unknown[][],
    waits: [] as unknown[][],
    failWait: false,
    async evaluateOnNewDocument() {},
    async evaluate(...args: unknown[]) {
      page.reads.push(args)
      const answer = answers[Math.min(at, answers.length - 1)]
      at++
      return typeof answer === 'function' ? answer(...args) : answer
    },
    async waitForFunction(...args: unknown[]) {
      page.waits.push(args)
      if (page.failWait) throw new Error('waited too long')
      return 'handle'
    },
    setDefaultTimeout() {}
  }
  return page
}

function fakeDevice(): { m: any; steps: unknown[][] } {
  const steps: unknown[][] = []
  const record =
    (name: string) =>
    async (options?: unknown): Promise<void> => {
      steps.push([name, options])
    }
  return {
    steps,
    m: {
      tapOnPoint: record('tapOnPoint'),
      evalBrowserScript: record('evalBrowserScript'),
      tapOn: record('tapOn'),
      eraseText: record('eraseText'),
      openLink: record('openLink'),
      pressKey: record('pressKey'),
      inputText: record('inputText'),
      pointerDown: record('pointerDown'),
      pointerMove: record('pointerMove'),
      pointerUp: record('pointerUp'),
      scrollAt: record('scrollAt'),
      takeScreenshot: record('takeScreenshot')
    }
  }
}

const WORLD_IDS = { game: 'g9', away1: '501', home2: '602', awayTeam: 't1' }

function fakeContext(control: any = {}): any {
  const checkpoints: unknown[][] = []
  return {
    checkpoints,
    stack: { origin: 'https://stack.example.test', control },
    artifact: (name: string) => `/run/${name}`,
    checkpoint: async (id: string, spec: any, on: unknown) => {
      checkpoints.push([id, on])
      await spec.readBack?.()
    }
  }
}

function rostersWith(
  answers: unknown[] = [null],
  ctx: any = fakeContext()
): { r: Rosters; page: any; steps: unknown[][]; log: FakeNetwork } {
  const page = fakePage(answers)
  const { m, steps } = fakeDevice()
  const log = fakeNetwork()
  const r = rostersOn({
    ctx,
    world: { world: 'scoring-field', nonce: 'n', accounts: {}, ids: WORLD_IDS },
    web: sessionOver(m, page, { network: log.network }),
    asked: { observeNetwork: true },
    pause: async () => undefined
  })
  return { r, page, steps, log }
}

describe('rosters-and-defense', function () {
  this.timeout(10000)

  it('reads theme colours as computed style does', function () {
    expect(cssColor('#102030')).equals('rgb(16, 32, 48)')
    expect(cssColor('#10203080')).equals('rgba(16, 32, 48, 0.5)')
  })

  it('tells a stray write from a save', function () {
    expect(unexpectedWrite('GET', '/api/v1/games/1')).equals(false)
    expect(unexpectedWrite('POST', '/socket')).equals(false)
    expect(unexpectedWrite('POST', '/api/v1/games/1/events')).equals(false)
    expect(unexpectedWrite('PUT', '/api/v1/games/1/swap-sides')).equals(false)
    expect(unexpectedWrite('PUT', '/api/v1/games/1/roster-players')).equals(
      false
    )
    expect(unexpectedWrite('POST', '/api/v1/teams/1/guest-players')).equals(
      false
    )
    expect(unexpectedWrite('POST', '/api/v1/analytics/events')).equals(false)
    expect(unexpectedWrite('PATCH', '/api/v1/games/1')).equals(true)
    expect(unexpectedWrite('PUT', '/api/v1/games/1/events')).equals(true)
  })

  it("names keys as Mason's web driver does", function () {
    expect(keyName('ArrowDown')).equals('arrow_down')
    expect(keyName('Space')).equals('space')
    expect(() => keyName('F13')).throws('No Mason name for the key F13')
  })

  it('measures boxes and points', function () {
    expect(centre({ x: 10, y: 20, width: 30, height: 40 })).deep.equals({
      x: 25,
      y: 40
    })
    expect(signInSize({ width: 320, height: 400 })).deep.equals({
      width: 320,
      height: 844
    })
    expect(signInSize({ width: 1200, height: 900 })).deep.equals({
      width: 1200,
      height: 900
    })
    expect(scrollScript({ x: 1.4, y: 2.6 }, 80.4)).includes(
      'document.elementFromPoint(1, 3)'
    )
    expect(scrollScript({ x: 1, y: 1 }, 80.4)).includes('scrollBy(0, 80)')
    expect(revealScript('[aria-label="First base"]')).includes(
      'document.querySelectorAll("[aria-label=\\"First base\\"]")'
    )
    expect(revealScript('x')).includes("scrollIntoView({ block: 'center' })")
    const a = { x: 0, y: 0, width: 10, height: 10 }
    expect(overlaps(a, { x: 10, y: 0, width: 10, height: 10 })).equals(false)
    expect(overlaps(a, { x: 0, y: 10, width: 10, height: 10 })).equals(false)
    expect(overlaps(a, { x: 5, y: 5, width: 10, height: 10 })).equals(true)
  })

  it('records only stray writes', async function () {
    const { r, log } = rostersWith()
    await r.unexpected.begin()
    log.send('GET', 'https://s.example.test/api/v1/games/1')
    log.send('PATCH', 'https://s.example.test/api/v1/games/1')
    expect(await r.unexpected()).deep.equals(['PATCH /api/v1/games/1'])
  })

  it("answers a player's id, and refuses one the world lacks", function () {
    const { r } = rostersWith()
    expect(r.player('away', 1)).equals('501')
    expect(() => r.player('home', 9)).throws('The world has no home9')
  })

  it('presses, types and keys through Mason', async function () {
    const { r, steps } = rostersWith([[10, 20, 30, 40]])
    await r.tap('Ball')
    await r.press('#x', 'x')
    await r.press('#y')
    await r.key('Enter')
    await r.type('First Name', 'Alex')
    const tapped = steps.filter(([name]) => name === 'tapOnPoint')
    expect(tapped).deep.equals([
      ['tapOnPoint', { point: '25,40' }],
      ['tapOnPoint', { point: '25,40' }],
      ['tapOnPoint', { point: '25,40' }]
    ])
    expect(steps).deep.include(['pressKey', { key: 'enter' }])
    expect(steps).deep.include(['inputText', { text: 'Alex' }])
    // Typing taps the named field first, through typeIntoField.
    const typing = steps.findIndex(([name]) => name === 'inputText')
    expect(steps.slice(0, typing).some(([name]) => name === 'tapOn')).equals(
      true
    )
    // Each press first brings a hidden control into view.
    expect(steps[0]).deep.equals([
      'evalBrowserScript',
      { script: revealScript(enabled('Ball')), output: 'revealed' }
    ])
  })

  it('types a player field by the id the app gives it, and any other field by its label', async function () {
    const { m, steps } = fakeDevice()
    m.hierarchy = async () => ({
      children: [
        { id: 'playerEntryFirstName', type: 'textbox' },
        { id: 'Nickname', type: 'textbox' }
      ]
    })
    const r = rostersOn({
      ctx: fakeContext(),
      world: {
        world: 'scoring-field',
        nonce: 'n',
        accounts: {},
        ids: WORLD_IDS
      },
      web: sessionOver(m, fakePage([null])),
      pause: async () => undefined
    })
    await r.type('First Name', 'Alex')
    await r.type('Nickname', 'Al')
    expect(steps.filter(([name]) => name === 'tapOn')).deep.equals([
      ['tapOn', { id: 'playerEntryFirstName' }],
      ['tapOn', { id: 'Nickname' }]
    ])
  })

  it('waits on the page with a deadline, and says what for', async function () {
    const { r, page } = rostersWith()
    expect(await r.until('x', () => true, [1], { polling: 'raf' })).equals(
      'handle'
    )
    expect(page.waits[0][1]).deep.equals({ timeout: 15000, polling: 'raf' })
    await r.shown('#a', 5000)
    expect(page.waits[1][1]).deep.equals({ timeout: 5000, polling: 100 })
    await r.gone('#a')
    await r.idle()
    expect(page.waits).length(4)
    page.failWait = true
    let error: unknown
    await r
      .until('the card', () => true)
      .catch((e: unknown) => {
        error = e
      })
    expect(String(error)).includes('Timed out waiting for the card')
  })

  it('reads boxes, and waits for one to stop moving', async function () {
    const box = { x: 1, y: 2, width: 3, height: 4 }
    const moved = { x: 5, y: 2, width: 3, height: 4 }
    const { r } = rostersWith([box, moved, moved, moved, moved])
    expect(await r.box('#a')).deep.equals(box)
    expect(await r.still('#a')).deep.equals(moved)
    const { r: empty } = rostersWith([null])
    let error: unknown
    await empty.box('#none').catch((e: unknown) => {
      error = e
    })
    expect(String(error)).includes('Nothing on the page is #none')
  })

  it('gives up on a box that never stops moving', async function () {
    let n = 0
    const { r } = rostersWith([() => ({ x: n++, y: 0, width: 1, height: 1 })])
    const real = Date.now
    let clock = real()
    Date.now = () => (clock += 1000)
    try {
      let error: unknown
      await r.still('#a').catch((e: unknown) => {
        error = e
      })
      expect(String(error)).includes('#a never stopped moving')
    } finally {
      Date.now = real
    }
  })

  it('opens the scoring menu and the roster sheet on a tab', async function () {
    const { r, steps, page } = rostersWith([[0, 0, 10, 10]])
    await r.rosters('Defense')
    await r.rosters()
    expect(steps.filter(([name]) => name === 'tapOnPoint')).length(5)
    expect(page.waits.length).equals(2)
  })

  it('holds, moves and lets go of a mouse or a finger', async function () {
    const { r, steps } = rostersWith()
    let error: unknown
    await r.move({ x: 1, y: 1 }).catch((e: unknown) => {
      error = e
    })
    expect(String(error)).includes('No press is held to move')
    await r.up().catch((e: unknown) => {
      error = e
    })
    expect(String(error)).includes('No press is held to let go')
    await r.down({ x: 1.2, y: 2.7 }, 'touch')
    await r.move({ x: 3, y: 4 }, 5)
    await r.up()
    await r.down({ x: 1, y: 1 })
    await r.move({ x: 2, y: 2 })
    await r.up()
    expect(steps).deep.equals([
      ['pointerDown', { x: 1, y: 3, pointerType: 'touch' }],
      ['pointerMove', { x: 3, y: 4, pointerType: 'touch', steps: 5 }],
      ['pointerUp', { pointerType: 'touch' }],
      ['pointerDown', { x: 1, y: 1, pointerType: 'mouse' }],
      ['pointerMove', { x: 2, y: 2, pointerType: 'mouse', steps: 1 }],
      ['pointerUp', { pointerType: 'mouse' }]
    ])
  })

  it('scrolls the scroller under a point until the page is done', async function () {
    const { r, steps } = rostersWith([false, false, true])
    await r.wheel('scrolled', { x: 10, y: 20 }, -5, () => true)
    const turn = [
      'evalBrowserScript',
      { script: scrollScript({ x: 10, y: 20 }, -500), output: 'scrolled' }
    ]
    expect(steps).deep.equals([turn, turn])
    const { r: stuck } = rostersWith([false])
    const real = Date.now
    let clock = real()
    Date.now = () => (clock += 1000)
    try {
      let error: unknown
      await stuck
        .wheel('scrolled', { x: 0, y: 0 }, 1, () => false)
        .catch((e: unknown) => {
          error = e
        })
      expect(String(error)).includes('The scroll never scrolled')
    } finally {
      Date.now = real
    }
  })

  it('checks through a checkpoint and keeps screenshots', async function () {
    const ctx = fakeContext()
    const { r, steps } = rostersWith([null], ctx)
    let ran = false
    await r.check('one', async () => {
      ran = true
    })
    await r.shot('picture')
    expect(ran).equals(true)
    expect(ctx.checkpoints[0][0]).equals('one')
    expect(steps).deep.include(['takeScreenshot', { path: '/run/picture.png' }])
  })

  it('emulates the safe area through Mason', async function () {
    const set: unknown[] = []
    const m = {
      setDeviceEmulation: async (value: unknown) => {
        set.push(value)
      },
      evalBrowserScript: async () => ({ data: '[0,0,34,0]' })
    }
    await emulateSafeArea({ m }, { bottom: 34 })
    expect(set).deep.equals([
      { safeAreaInsets: { top: 0, right: 0, bottom: 34, left: 0 } }
    ])
  })

  it('records haptics in a page script', function () {
    const window: any = {}
    const patterns: unknown[] = []
    const navigator: any = {
      vibrate: (pattern: unknown) => {
        patterns.push(pattern)
        return true
      }
    }
    // eslint-disable-next-line no-new-func, @typescript-eslint/no-implied-eval -- the page script, run on stand-ins
    new Function('window', 'navigator', HAPTICS_RECORDER)(window, navigator)
    expect(window.gestureHapticsRecorded).equals(true)
    navigator.vibrate(8)
    expect(window.gestureHaptics).deep.equals([8])
    expect(patterns).deep.equals([8])
    const without: any = {}
    // eslint-disable-next-line no-new-func, @typescript-eslint/no-implied-eval -- the page script, run on stand-ins
    new Function('window', 'navigator', HAPTICS_RECORDER)(without, {})
    expect(without.gestureHapticsRecorded).equals(false)
  })

  it('seeds SQL, and blocks without a database', async function () {
    const statements: unknown[] = []
    const ctx = fakeContext({
      sql: async (text: string, values: unknown[]) => {
        statements.push([text, values])
        return { rows: [], rowCount: 0 }
      }
    })
    await seedSql(ctx, 'update', [1])
    expect(statements).deep.equals([['update', [1]]])
    let error: unknown
    await seedSql({ stack: {} } as any, 'update', []).catch((e: unknown) => {
      error = e
    })
    expect(String(error)).includes('needs a stack whose database')
  })

  it('opens the game signed in as the scorer, on a fresh world', async function () {
    const page = fakePage()
    const { m, steps } = fakeDevice()
    const cleared: unknown[] = []
    const prepared: unknown[] = []
    const ctx: any = {
      ...fakeContext({
        rateLimits: async (body: unknown) => {
          cleared.push(body)
        }
      }),
      fixture: async () => ({
        world: 'scoring-field',
        nonce: 'n',
        accounts: {},
        ids: WORLD_IDS
      }),
      browser: async (size: unknown, emulation: unknown) => {
        steps.push(['browser', size, emulation])
        return sessionOver(m, page, {
          resize: async (to: unknown) => {
            steps.push(['resize', to])
          }
        })
      },
      signIn: async (role: string) => {
        steps.push(['signIn', role])
      }
    }
    const r = await openRosters(
      ctx,
      { width: 390, height: 844 },
      { observeNetwork: true, reducedMotion: true },
      async world => {
        prepared.push(world.ids.game)
      }
    )
    expect(r.world.ids.game).equals('g9')
    expect(prepared).deep.equals(['g9'])
    expect(cleared).deep.equals([{ clear: ['password', 'passwordParameters'] }])
    expect(steps).deep.equals([
      [
        'browser',
        { width: 390, height: 844 },
        { observeNetwork: true, reducedMotion: true }
      ],
      ['openLink', { link: 'https://stack.example.test/' }],
      ['signIn', 'scorer'],
      ['openLink', { link: 'https://stack.example.test/games/g9/score' }]
    ])
    // A short window signs in at a phone's height, then takes its own size.
    steps.length = 0
    await openRosters(
      ctx,
      { width: 320, height: 400 },
      { observeNetwork: true }
    )
    expect(steps.slice(0, 4)).deep.equals([
      ['browser', { width: 320, height: 844 }, { observeNetwork: true }],
      ['openLink', { link: 'https://stack.example.test/' }],
      ['signIn', 'scorer'],
      ['resize', { width: 320, height: 400 }]
    ])
    let error: unknown
    await openOn({ ...ctx, stack: {} }, r.world, { width: 1, height: 1 }).catch(
      (e: unknown) => {
        error = e
      }
    )
    expect(String(error)).includes('no rateLimits control')
  })

  /**
   * A page where a control's press always finds its box, and each other
   * read answers the next of `shows` (the last one again once they run out).
   */
  const routed = (shows: boolean[]): unknown[] => {
    let at = 0
    return [
      (script: unknown) =>
        typeof script === 'string'
          ? [0, 0, 10, 10]
          : shows[Math.min(at++, shows.length - 1)]
    ]
  }

  it('opens the placeholder sheet from wherever the roster is', async function () {
    // Neither the form nor Create Player shows: Roster, then Create Player.
    const { r, steps } = rostersWith(routed([false, false, false]))
    await openPlaceholderSheet(r)
    expect(steps.filter(([name]) => name === 'tapOnPoint')).length(3)
    // The form is open already: only Create Placeholder Player.
    const { r: open, steps: openSteps } = rostersWith(routed([true, true]))
    await openPlaceholderSheet(open)
    expect(openSteps.filter(([name]) => name === 'tapOnPoint')).length(1)
  })

  it('adds a batch of placeholders from the keyboard', async function () {
    // The form stays open after Create: Escape closes it.
    const { r, steps } = rostersWith(routed([true, true, true]))
    await addPlaceholders(r, 16)
    expect(steps).deep.include(['pressKey', { key: 'end' }])
    expect(steps).deep.include(['pressKey', { key: 'escape' }])
    // Create closed the form itself.
    const { r: one, steps: oneSteps } = rostersWith(routed([true, true, false]))
    await addPlaceholders(one, 1)
    expect(oneSteps).deep.include(['pressKey', { key: 'home' }])
    expect(oneSteps).not.deep.include(['pressKey', { key: 'escape' }])
  })

  it('signs in at a phone’s height, then sizes the page of a Mason browser to the short window', async function () {
    const { session, steps, window } = fakeMason(
      '<div aria-label="Open scoring menu"></div>'
    )
    const short = { width: 320, height: 400 }
    const ctx: any = {
      stack: {
        origin: 'https://stack.example.test',
        control: { rateLimits: async () => undefined }
      },
      fixture: async () => ({ ids: { game: 'g9' }, accounts: {} }),
      browser: async (size: unknown) => {
        steps.push(['browser', size])
        return session
      },
      signIn: async () => {
        steps.push(['signIn', undefined])
      }
    }
    await openRosters(ctx, short)
    const order = steps.filter(([name]) =>
      ['browser', 'openLink', 'signIn', 'resize'].includes(name)
    )
    expect(order).deep.equals([
      ['browser', signInSize(short)],
      ['openLink', { link: 'https://stack.example.test/' }],
      ['signIn', undefined],
      ['resize', short],
      ['openLink', { link: 'https://stack.example.test/games/g9/score' }]
    ])
    expect([window.innerWidth, window.innerHeight]).deep.equals([320, 400])
  })
})
