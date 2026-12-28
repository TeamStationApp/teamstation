import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  gameUnreadable,
  labelled,
  openField,
  overrideBases,
  rosterOutage,
  sampleScript,
  sceneScript,
  ScoringField,
  setupStatements,
  unexpectedWrite,
  withField
} from './controls-and-layout-a'

const BOX = { x: 10, y: 20, width: 30, height: 40, bottom: 60, right: 40 }

const world: any = {
  nonce: 'n',
  ids: {
    game: 'gam1',
    awayTeam: 'tm1',
    homeTeam: 'tm2',
    awayUser1: 'usr1',
    home1: '201'
  },
  accounts: {}
}

/** A page that answers what the rig reads: boxes, values, and listeners. */
function fakePage(answers: unknown[] = []): any {
  const listeners = new Map<string, Array<(item: any) => void>>()
  let rects = [BOX]
  return {
    listeners,
    evaluated: [] as string[],
    waited: [] as unknown[][],
    found: null as unknown,
    timeout: 0,
    setRects(next: Array<typeof BOX>) {
      rects = next
    },
    async evaluateOnNewDocument() {},
    on(event: string, listener: (item: any) => void) {
      listeners.set(event, [...(listeners.get(event) ?? []), listener])
    },
    async evaluate(script: string) {
      this.evaluated.push(script)
      if (script.includes('qaRoots')) return answers.shift()
      if (script.includes('checkVisibility')) return [10, 20, 30, 40]
      if (script.includes('getBoundingClientRect')) {
        const next = rects[0]
        if (rects.length > 1) rects = rects.slice(1)
        return next
      }
      return answers.shift()
    },
    async waitForSelector(...args: unknown[]) {
      this.waited.push(['selector', ...args])
      return {}
    },
    async waitForFunction(...args: unknown[]) {
      this.waited.push(['function', ...args])
    },
    async $(css: string) {
      this.waited.push(['$', css])
      return this.found
    },
    setDefaultTimeout(ms: number) {
      this.timeout = ms
    }
  }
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
      openLink: record('openLink'),
      tapOnPoint: record('tapOnPoint'),
      pointerDown: record('pointerDown'),
      pointerMove: record('pointerMove'),
      pointerUp: record('pointerUp'),
      takeScreenshot: record('takeScreenshot'),
      setDeviceEmulation: record('setDeviceEmulation'),
      evalBrowserScript: record('evalBrowserScript'),
      dragAndDrop: record('dragAndDrop'),
      vars: async () => ({ fieldProbe: '1' })
    }
  }
}

function fakeCtx(
  page: any,
  m: any,
  control: any = fakeControl()
): { ctx: any; calls: unknown[][] } {
  const calls: unknown[][] = []
  return {
    calls,
    ctx: {
      stack: { origin: 'https://stack.example.test', control },
      artifact: (name: string) => `/run/${name}`,
      fixture: async (name: string) => {
        calls.push(['fixture', name])
        return world
      },
      browser: async (size: unknown, emulation: unknown) => {
        calls.push(['browser', size, emulation])
        return { m, page }
      },
      signIn: async (role: string) => {
        calls.push(['signIn', role])
      }
    }
  }
}

function fakeControl(): any {
  const calls: unknown[][] = []
  return {
    calls,
    sql: async (text: string, values: unknown[]) => {
      calls.push(['sql', text, values])
      return { rows: [], rowCount: 0 }
    },
    call: async (...args: unknown[]) => {
      calls.push(['call', ...args])
    },
    rateLimits: async (body: unknown) => {
      calls.push(['rateLimits', body])
    }
  }
}

function fieldOn(page = fakePage()): {
  field: ScoringField
  steps: unknown[][]
  page: any
  control: any
} {
  const { m, steps } = fakeDevice()
  const control = fakeControl()
  const { ctx } = fakeCtx(page, m, control)
  return {
    field: new ScoringField(ctx, world, { m, page } as any, {
      observeNetwork: true
    }),
    steps,
    page,
    control
  }
}

describe('controls-and-layout-a', function () {
  this.timeout(20000)

  it('refuses one game read, or both teams roster reads', function () {
    expect(gameUnreadable('gam1')).deep.equals({
      method: 'GET',
      pattern: '^/api/v1/games/gam1$',
      status: 404
    })
    const outage = rosterOutage(['tm1', 'tm2'])
    expect(outage.status).equals(503)
    expect(new RegExp(outage.pattern).test('/api/v1/teams/tm2/roster')).equals(
      true
    )
    expect(new RegExp(outage.pattern).test('/api/v1/teams/tm3/roster')).equals(
      false
    )
  })

  it('counts only writes that are no save as unexpected', function () {
    expect(unexpectedWrite('GET', '/api/v1/games/g')).equals(false)
    expect(unexpectedWrite('POST', '/assets/x')).equals(false)
    expect(unexpectedWrite('POST', '/api/v1/games/g/events')).equals(false)
    expect(unexpectedWrite('PUT', '/api/v1/games/g/swap-sides')).equals(false)
    expect(unexpectedWrite('POST', '/api/v1/analytics/events')).equals(false)
    expect(unexpectedWrite('PATCH', '/api/v1/games/g')).equals(true)
  })

  it('names a control by its whole label', function () {
    expect(labelled("Fielder's Choice")).equals(
      `[aria-label="Fielder's Choice"]`
    )
  })

  it('sets up the batting side, a scored game and a team name', function () {
    expect(
      setupStatements(world, { size: { width: 1, height: 1 } })
    ).deep.equals([])
    const all = setupStatements(world, {
      size: { width: 1, height: 1 },
      bats: 'right',
      awayScore: 7,
      awayName: 'Long',
      liveVideo: 'vid1'
    })
    expect(all.map(([, values]) => values)).deep.equals([
      ['right', 'usr1'],
      [7, 'gam1'],
      ['Long', 'tm1'],
      ['gam1'],
      ['vid1', 'gam1']
    ])
    expect(all[4][0]).includes("'live'")
  })

  it('writes the page scripts that sample and read the scene', function () {
    expect(sampleScript('1', 500)).includes('< 500')
    expect(sampleScript('1', 500)).includes('values.push(1)')
    const scene = sceneScript('return three.camera')
    expect(scene).includes('return three.camera')
    expect(scene).includes('No field scene')
  })

  it('opens the world, signs in, refuses and goes to the score screen', async function () {
    const page = fakePage()
    const { m, steps } = fakeDevice()
    const control = fakeControl()
    const { ctx, calls } = fakeCtx(page, m, control)
    const field = await openField(ctx, {
      size: { width: 390, height: 844 },
      touch: true,
      bats: 'right',
      refuse: 'game',
      observeNetwork: true
    })
    expect(calls[0]).deep.equals(['fixture', 'scoring-field'])
    expect(calls[1][2]).deep.include({
      observeNetwork: true,
      touch: { width: 390, height: 844 }
    })
    expect(calls[2]).deep.equals(['signIn', 'scorer'])
    expect(field.watching).equals(true)
    expect(page.timeout).equals(30000)
    expect(control.calls.map((c: unknown[]) => c[0])).deep.equals([
      'sql',
      'rateLimits',
      'call'
    ])
    expect(steps.map(s => s[1])).deep.equals([
      { link: 'https://stack.example.test/' },
      { link: 'https://stack.example.test/games/gam1/score' }
    ])
    await field.close()
    expect(control.calls.at(-1)).deep.equals(['call', 'PUT', 'refuse', null])
    // A second close lifts nothing.
    await field.close()
    expect(control.calls.length).equals(4)
  })

  it('opens on a roster outage, or on the game page, and lifts the refusal', async function () {
    const page = fakePage()
    const { m, steps } = fakeDevice()
    const control = fakeControl()
    const { ctx } = fakeCtx(page, m, control)
    let ran = false
    await withField(
      ctx,
      {
        size: { width: 1, height: 1 },
        refuse: 'rosters',
        path: '',
        observeNetwork: true
      },
      async () => {
        ran = true
      }
    )
    expect(ran).equals(true)
    expect(steps.at(-1)?.[1]).deep.equals({
      link: 'https://stack.example.test/games/gam1'
    })
    const refusals = control.calls.filter((c: unknown[]) => c[0] === 'call')
    expect(refusals[0][3].pattern).includes('tm1|tm2')
    expect(refusals[1][3]).equals(null)
  })

  it('blocks without control routes', async function () {
    const { m } = fakeDevice()
    const { ctx } = fakeCtx(fakePage(), m, null)
    let error: unknown
    await openField(ctx, { size: { width: 1, height: 1 } }).catch(
      (caught: unknown) => {
        error = caught
      }
    )
    expect(String(error)).includes('database')
    const field = new ScoringField(ctx, world, { m } as any)
    let refused: unknown
    await field.refuse(null).catch((caught: unknown) => {
      refused = caught
    })
    expect(String(refused)).includes('fault server')
  })

  it('records writes that are no save', function () {
    const { field, page } = fieldOn()
    const request = (method: string, url: string): any => ({
      method: () => method,
      url: () => url
    })
    // Before the game's page, the sign-in form's writes are not counted.
    for (const listener of page.listeners.get('request'))
      listener(request('POST', 'https://s/api/v1/auth/password'))
    field.watching = true
    for (const listener of page.listeners.get('request'))
      listener(request('PATCH', 'https://s/api/v1/games/g'))
    for (const listener of page.listeners.get('request'))
      listener(request('POST', 'https://s/api/v1/games/g/events'))
    expect(field.unexpected).deep.equals(['PATCH /api/v1/games/g'])
  })

  it('presses, waits and reads through the page and Mason', async function () {
    const { field, steps, page } = fieldOn(fakePage(['/games/gam1']))
    expect(field.gamePath('/score')).equals('/games/gam1/score')
    expect(field.page).equals(page)
    expect(typeof field.field.tap).equals('function')
    await field.click('Ball')
    expect(steps.at(-1)).deep.equals(['tapOnPoint', { point: '25,40' }])
    await field.press('[aria-label^="Undo "]', 'Undo')
    await field.press('[aria-label="x"]')
    await field.shown('a')
    await field.gone('b', 5)
    await field.until('true')
    await field.ready()
    expect(page.waited.some((w: unknown[]) => w[1] === 'b')).equals(true)
    expect(await field.has('c')).equals(false)
    page.found = {}
    expect(await field.has('c')).equals(true)
    expect(await field.rect('d')).deep.equals(BOX)
    expect(await field.centre('Ball')).deep.equals({ x: 25, y: 40 })
    expect(await field.read('location.pathname')).equals('/games/gam1')
  })

  it('reads the scene and samples frames in the page', async function () {
    const { field, page } = fieldOn(fakePage([{ apex: 16 }, [1, 2]]))
    expect(await field.scene('return 1')).deep.equals({ apex: 16 })
    expect(await field.sample('1', 100)).deep.equals([1, 2])
    expect(page.evaluated.at(-1)).includes('requestAnimationFrame')
  })

  it('waits for a box to hold still, or fails when it never does', async function () {
    const { field, page } = fieldOn()
    page.setRects([BOX, { ...BOX, y: 30 }, { ...BOX, y: 30 }])
    expect((await field.still('e')).y).equals(30)
    let n = 0
    page.evaluate = async () => ({ ...BOX, y: n++ })
    let error: unknown
    await field.still('e', 150).catch((caught: unknown) => {
      error = caught
    })
    expect(String(error)).includes('never held still')
  })

  it('holds a mouse or a finger down between commands', async function () {
    const { field, steps } = fieldOn()
    const mouse = field.pointer('mouse')
    await mouse.down({ x: 1.4, y: 2.6 })
    await mouse.move({ x: 3, y: 4 }, 20)
    await mouse.move({ x: 5, y: 6 })
    await mouse.up()
    const finger = field.pointer('touch')
    await finger.down({ x: 1, y: 2 })
    await finger.move({ x: 3, y: 4 })
    await finger.up()
    expect(steps).deep.equals([
      ['pointerDown', { x: 1, y: 3 }],
      ['pointerMove', { x: 3, y: 4, steps: 20 }],
      ['pointerMove', { x: 5, y: 6 }],
      ['pointerUp', {}],
      ['pointerDown', { x: 1, y: 2, pointerType: 'touch' }],
      ['pointerMove', { x: 3, y: 4, pointerType: 'touch' }],
      ['pointerUp', { pointerType: 'touch' }]
    ])
  })

  it('sets reduced motion and takes pictures', async function () {
    const { field, steps } = fieldOn()
    field.m.evalBrowserScript = async () => ({ data: '[]' })
    await field.reducedMotion(true)
    await field.reducedMotion(false)
    expect(steps).deep.equals([
      [
        'setDeviceEmulation',
        { mediaFeatures: { 'prefers-reduced-motion': 'reduce' } }
      ],
      [
        'setDeviceEmulation',
        { mediaFeatures: { 'prefers-reduced-motion': 'no-preference' } }
      ]
    ])
    await field.shot('x')
    expect(steps.at(-1)).deep.equals(['takeScreenshot', { path: '/run/x.png' }])
  })

  it('overrides the bases through the Overrides sheet', async function () {
    const { field, steps, page } = fieldOn()
    await overrideBases(field, [['First base', 'Player 6']])
    expect(steps.filter(s => s[0] === 'tapOnPoint').length).equals(5)
    expect(
      page.waited.some((w: unknown[]) =>
        String(w[1]).includes('Choose First base Player 6 #')
      )
    ).equals(true)
  })
})
