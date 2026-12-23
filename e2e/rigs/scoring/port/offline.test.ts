import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import type { FixtureManifest } from '../../../core/fixtures'
import {
  cameraAtRest,
  dragHomeSafe,
  homeRun,
  never,
  noHandleAtHome,
  offenseDrawn,
  onlyOffense,
  openScoring,
  overrideBases,
  playerId,
  present,
  runnerNearBase,
  scoreLine,
  type ScoringWeb,
  setupStatements,
  single,
  tapUntil,
  unexpectedWrite,
  until,
  withScoring
} from './offline'

const world: FixtureManifest = {
  world: 'scoring-field',
  nonce: 'n1',
  accounts: {
    scorer: {
      role: 'scorer',
      email: 'scorer@example.test',
      password: 'pw',
      userId: 'u-scorer'
    } as any
  },
  ids: {
    game: 'G7',
    awayTeam: 'TA',
    homeTeam: 'TH',
    away1: '501',
    away2: '502',
    home1: '601',
    awayUser1: 'ua1',
    homeUser1: 'uh1'
  }
}

type Listener = (item: any) => void

/**
 * A page that answers `evaluate` from `answer`, records its listeners, and
 * waits for nothing unless `waits` throws for the selector or script.
 */
function fakePage(answer: (script: string) => unknown = () => undefined): any {
  const listeners = new Map<string, Listener[]>()
  return {
    listeners,
    evaluated: [] as string[],
    waited: [] as Array<[string, unknown]>,
    refuse: new Set<string>(),
    on(event: string, listener: Listener) {
      listeners.set(event, [...(listeners.get(event) ?? []), listener])
    },
    async evaluate(script: unknown, ...args: unknown[]) {
      const text = String(script)
      this.evaluated.push(text)
      if (typeof script === 'function') return script(...args)
      return answer(text)
    },
    async waitForSelector(css: string, options: unknown) {
      this.waited.push([css, options])
      if (this.refuse.has(css) === true) throw new Error(`no ${css}`)
      return {}
    },
    async waitForFunction(script: string, options: unknown) {
      this.waited.push([script, options])
      if ([...this.refuse].some(part => script.includes(part)))
        throw new Error(`never ${script}`)
      return {}
    },
    async evaluateOnNewDocument() {},
    setDefaultTimeout() {}
  }
}

function fakeDevice(fail = new Set<string>()): {
  m: any
  steps: Array<[string, unknown]>
} {
  const steps: Array<[string, unknown]> = []
  const record =
    (name: string) =>
    async (options: unknown): Promise<unknown> => {
      steps.push([name, options])
      if (fail.has(name)) throw new Error(`${name} failed`)
      return undefined
    }
  return {
    steps,
    m: {
      tapOnPoint: record('tapOnPoint'),
      evalBrowserScript: record('evalBrowserScript'),
      openLink: record('openLink'),
      pressKey: record('pressKey'),
      inputText: record('inputText'),
      back: record('back'),
      takeScreenshot: record('takeScreenshot'),
      pointerDown: record('pointerDown'),
      pointerMove: record('pointerMove'),
      pointerUp: record('pointerUp'),
      dragAndDrop: record('dragAndDrop'),
      run: async (flow: Array<Record<string, unknown>>) => {
        const name = Object.keys(flow[0])[0]
        steps.push([name, flow[0][name]])
        if (fail.has(name)) throw new Error(`${name} failed`)
      },
      vars: async () => ({ fieldProbe: 'null' })
    }
  }
}

interface FakeCtx {
  ctx: any
  sql: Array<[string, unknown[]]>
  calls: unknown[][]
  faults: Array<string | null>
  closed: number
}

function fakeCtx(
  page: any,
  m: any,
  options: { control?: boolean; setFault?: boolean } = {}
): FakeCtx {
  const out: FakeCtx = {
    ctx: undefined,
    sql: [],
    calls: [],
    faults: [],
    closed: 0
  }
  const control = {
    sql: async (text: string, values: unknown[]) => {
      out.sql.push([text, values])
      return { rows: [{ home_team_id: 'TA' }], rowCount: 1 }
    },
    call: async (...args: unknown[]) => {
      out.calls.push(args)
      return {}
    },
    rateLimits: async () => ({})
  }
  out.ctx = {
    stack: {
      origin: 'https://stack.example.test',
      ...(options.setFault === false
        ? {}
        : {
            setFault: async (fault: string | null) => {
              out.faults.push(fault)
            }
          }),
      ...(options.control === false ? {} : { control })
    },
    fixture: async () => world,
    signIn: async () => world.accounts.scorer,
    artifact: (name: string) => `/run/${name}`,
    browser: async () => ({
      m,
      page,
      close: async () => {
        out.closed++
      }
    })
  }
  return out
}

/** A scoring screen on fakes, signed in to a fake API. */
async function opened(
  answer?: (script: string) => unknown,
  fail?: Set<string>
): Promise<{
  s: ScoringWeb
  page: any
  steps: Array<[string, unknown]>
  fake: FakeCtx
}> {
  const page = fakePage(answer)
  const { m, steps } = fakeDevice(fail)
  const fake = fakeCtx(page, m)
  const s = await openScoring(fake.ctx, {
    path: game => `/games/${game}`,
    observeNetwork: true
  })
  s.signIn = async () => 'token'
  return { s, page, steps, fake }
}

/** A page whose buttons all sit, still, in view at 10,20 40×30. */
const box = (script: string): unknown =>
  script.includes('checkVisibility') ? [10, 20, 40, 30] : undefined

describe('scoring port: offline', function () {
  this.timeout(20000)

  const realFetch = globalThis.fetch
  let fetched: string[] = []
  let answers: Record<string, unknown> = {}
  beforeEach(() => {
    fetched = []
    answers = {}
    globalThis.fetch = async (url: unknown) => {
      const path = new URL(url instanceof Request ? url.url : String(url))
        .pathname
      fetched.push(path)
      return new Response(JSON.stringify(answers[path] ?? null), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    }
  })
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('tells a save, a swap and a player from other writes', function () {
    expect(unexpectedWrite('GET', '/api/v1/games/1')).equals(false)
    expect(unexpectedWrite('POST', '/socket')).equals(false)
    expect(unexpectedWrite('POST', '/api/v1/games/1/events')).equals(false)
    expect(unexpectedWrite('PUT', '/api/v1/games/1/swap-sides')).equals(false)
    expect(unexpectedWrite('POST', '/api/v1/teams/1/roster-players')).equals(
      false
    )
    expect(unexpectedWrite('POST', '/api/v1/analytics/events')).equals(false)
    expect(unexpectedWrite('PATCH', '/api/v1/games/1')).equals(true)
  })

  it('sets a world up as scored or with a hidden opponent', function () {
    expect(setupStatements(world, { path: () => '' })).deep.equals([])
    const scored = setupStatements(world, { path: () => '', scored: true })
    expect(scored).length(1)
    expect(scored[0][1]).deep.equals(['G7'])
    const hidden = setupStatements(world, {
      path: () => '',
      hiddenOpponent: true
    })
    expect(hidden.map(([, values]) => values)).deep.equals([
      ['u-scorer', 'TA'],
      ['u-scorer', 'TA']
    ])
  })

  it("names the world's players and the score line", function () {
    expect(playerId(world, 102)).equals('502')
    expect(playerId(world, 201)).equals('601')
    expect(() => playerId(world, 209)).throws('no player 209')
    expect(scoreLine(4)).equals('[aria-label*="Owls 4 · Hawks 0"]')
    expect(present('[a="b"]')).equals(
      'document.querySelector("[a=\\"b\\"]") != null'
    )
  })

  it('opens the address on a seeded world, signed in, and notes stray writes', async function () {
    const page = fakePage()
    const { m, steps } = fakeDevice()
    const fake = fakeCtx(page, m)
    const s = await openScoring(fake.ctx, {
      path: game => `/games/${game}/score`,
      scored: true,
      observeNetwork: true
    })
    expect(fake.sql).length(1)
    expect(steps.at(-1)).deep.equals([
      'openLink',
      { link: 'https://stack.example.test/games/G7/score' }
    ])
    expect(s.game).equals('G7')
    expect(s.path('/score')).equals('/games/G7/score')
    expect(s.field()).property('drag')
    for (const listener of page.listeners.get('request') ?? []) {
      listener({
        url: () => 'https://x.test/api/v1/games/G7',
        method: () => 'PATCH'
      })
      listener({
        url: () => 'https://x.test/api/v1/games/G7',
        method: () => 'GET'
      })
    }
    expect(s.unexpected).deep.equals(['PATCH /api/v1/games/G7'])
  })

  it('blocks a setup on a stack with no database', async function () {
    const { m } = fakeDevice()
    const fake = fakeCtx(fakePage(), m, { control: false })
    let error: unknown
    await openScoring(fake.ctx, { path: () => '/', scored: true }).catch(
      (thrown: unknown) => {
        error = thrown
      }
    )
    expect(String(error)).includes('database can be set up')
  })

  it('reads and waits on the page, and acts through Mason', async function () {
    const { s, page, steps } = await opened(script =>
      script === 'location.pathname'
        ? '/games/G7'
        : script.includes('getAttribute')
          ? 'Undo Ball'
          : script.includes('!= null')
            ? true
            : box(script)
    )
    await s.shown('canvas', 10)
    await s.gone('[x]')
    await s.at('/games/G7')
    await s.says('Not sent')
    expect(await s.has('canvas')).equals(true)
    expect(await s.pathname()).equals('/games/G7')
    expect(await s.label('[aria-label^="Undo"]')).equals('Undo Ball')
    await s.back()
    await s.key('escape')
    await s.shot('proof')
    await s.tap('Ball')
    await s.startScoring()
    expect(page.waited.map(([what]: [string]) => what)).includes('canvas')
    expect(steps.map(([name]) => name)).includes.members([
      'back',
      'pressKey',
      'takeScreenshot',
      'tapOnPoint'
    ])
    expect(steps.find(([name]) => name === 'takeScreenshot')![1]).deep.equals({
      path: '/run/proof.png'
    })
  })

  it('holds and lets the API go, and refuses and allows saves', async function () {
    const { s, fake } = await opened()
    await s.hang(true)
    await s.refuseSaves(true)
    await s.close(true)
    expect(fake.faults).deep.equals(['api-hang', null])
    expect(fake.calls.map(call => call[2] == null)).deep.equals([false, true])
    expect(fake.calls[0][2]).property('status', 403)
    expect(fake.closed).equals(0)
    await s.close(false)
    expect(fake.closed).equals(1)
  })

  it('blocks a fault on a stack that cannot be set', async function () {
    const page = fakePage()
    const { m } = fakeDevice()
    const fake = fakeCtx(page, m, { setFault: false })
    const s = await openScoring(fake.ctx, { path: () => '/' })
    const errors: string[] = []
    await s.hang(true).catch((error: unknown) => errors.push(String(error)))
    delete fake.ctx.stack.control
    await s
      .refuseSaves(true)
      .catch((error: unknown) => errors.push(String(error)))
    await s
      .serverSwapped()
      .catch((error: unknown) => errors.push(String(error)))
    expect(errors).length(3)
    expect(errors[0]).includes('fault server can be set')
    expect(errors[1]).includes('can refuse requests')
    expect(errors[2]).includes('database can be read')
  })

  it("reads the server's count, sides and new players", async function () {
    const { s, fake } = await opened()
    answers['/api/v1/games/G7/events'] = {
      currentPlay: { count: { balls: 2, strikes: 0, outs: 0 } }
    }
    answers['/api/v1/teams/TA/roster'] = [
      { userId: 'ua1', shortName: 'Seeded' },
      { userId: 'new', shortName: 'Mookie B' }
    ]
    answers['/api/v1/teams/TH/roster'] = []
    expect(await s.serverCount()).deep.equals({ balls: 2, strikes: 0, outs: 0 })
    expect(await s.serverSwapped()).equals(true)
    expect(fake.sql.at(-1)![1]).deep.equals(['G7'])
    expect(await s.createdPlayers()).deep.equals(['Mookie B'])
    expect(fetched.filter(path => path.includes('roster'))).length(2)
  })

  it('signs the scorer in through the real API client by default', async function () {
    const { m } = fakeDevice()
    const fake = fakeCtx(fakePage(), m)
    const s = await openScoring(fake.ctx, { path: () => '/' })
    // The fake API answers the sign-in with null: it gives no token.
    const error = await s
      .signIn('https://stack.example.test/api/v1', {
        email: 'a@example.test',
        password: 'b'
      })
      .then(
        () => undefined,
        (thrown: unknown) => thrown
      )
    expect(fetched.some(path => path.includes('/auth'))).equals(true)
    expect(error === undefined || error instanceof Error).equals(true)
  })

  it('tells whether a reload asks to leave', async function () {
    const asked = await opened()
    expect(await asked.s.unloadAsked(10)).equals(true)
    expect(asked.steps.map(([name]) => name)).deep.equals([
      'openLink',
      'openLink',
      'evalBrowserScript',
      'javascriptDialog',
      'answerJavascriptDialog'
    ])
    const quiet = await opened(undefined, new Set(['javascriptDialog']))
    expect(await quiet.s.unloadAsked(10)).equals(false)
  })

  it('closes the browser after a passing body, and keeps it after a failure', async function () {
    const page = fakePage()
    const { m } = fakeDevice()
    const fake = fakeCtx(page, m)
    await withScoring(fake.ctx, { path: () => '/' }, async s => {
      await s.hang(true)
    })
    expect(fake.closed).equals(1)
    expect(fake.faults).deep.equals(['api-hang', null])
    const error = await withScoring(fake.ctx, { path: () => '/' }, async () => {
      throw new Error('red')
    }).then(
      () => undefined,
      (thrown: unknown) => thrown
    )
    expect(String(error)).includes('red')
    expect(fake.closed).equals(1)
  })

  it('waits for a condition, and fails naming the last answer', async function () {
    let n = 0
    await until(async () => ++n >= 3, 'three', 1000, 1)
    expect(n).equals(3)
    const error = await until(
      async () => false,
      'never true',
      5,
      1,
      async () => 'still false'
    ).then(
      () => undefined,
      (thrown: unknown) => thrown
    )
    expect(String(error)).includes('never true: still false')
    const bare = await until(async () => false, 'bare', 5, 1).then(
      () => undefined,
      (thrown: unknown) => thrown
    )
    expect(String(bare)).equals('Error: bare')
    await never(async () => false, 'stays false', 5, 1)
    const broke = await never(async () => true, 'went true', 5, 1).then(
      () => undefined,
      (thrown: unknown) => thrown
    )
    expect(String(broke)).includes('went true')
  })

  it('reads the offense players, a runner by a base, and the camera', async function () {
    const answers = [['b', 'a'], ['a'], ['a', 'b']]
    let read = 0
    const field: any = {
      evaluate: async (script: string) => {
        if (script.includes('matrixWorld')) return [read++ < 2 ? read : 9]
        if (script.includes('best < 36')) return true
        return answers[Math.min(read++, answers.length - 1)]
      }
    }
    expect(await offenseDrawn(field)).deep.equals(['a', 'b'])
    await onlyOffense(field, ['a'], 1000)
    read = 0
    await onlyOffense(field, ['b', 'a'], 1000)
    const error = await onlyOffense(field, ['z'], 5).then(
      () => undefined,
      (thrown: unknown) => thrown
    )
    expect(String(error)).includes('never drew offense ["z"]')
    expect(await runnerNearBase(field, 3)).equals(true)
    read = 0
    await cameraAtRest(field, 10, 2000)
    // A camera that never rests is used where it is at the deadline.
    const moving: any = { evaluate: async () => [Math.random()] }
    await cameraAtRest(moving, 1000, 20)
  })

  describe('on the field', function () {
    /** A scorer whose page answers points, labels and boxes. */
    async function fieldScorer(
      refuse: string[] = [],
      html = ''
    ): Promise<{
      s: ScoringWeb
      steps: Array<[string, unknown]>
      page: any
    }> {
      const made = await opened(script =>
        script.includes('outerHTML')
          ? html.includes('Runner did not advance')
          : script.includes('Safe drag target')
            ? [100, 200]
            : box(script)
      )
      for (const css of refuse) made.page.refuse.add(css)
      // Every ground point projects to 50,60; every probe answers null.
      made.s.field = () =>
        ({
          evaluate: async (script: string) =>
            script.includes('getBoundingClientRect')
              ? [50, 60]
              : script.includes('trajectory'),
          tap: async () => undefined,
          drag: async () => undefined
        }) as any
      return { s: made.s, steps: made.steps, page: made.page }
    }

    it('drags a home run, held until its type shows', async function () {
      const { s, steps, page } = await fieldScorer()
      await homeRun(s, true)
      expect(steps.map(([name]) => name)).includes.members([
        'pointerDown',
        'pointerMove',
        'pointerUp'
      ])
      expect(page.waited.map(([what]: [string]) => what)).includes(
        '[aria-label="Home run type: Home Run"]'
      )
      await homeRun(s, false)
      expect(page.waited.map(([what]: [string]) => what)).includes(
        '[aria-label="Home run type: In-the-park Home Run"]'
      )
    })

    it('lets the pointer go when the home run type never shows', async function () {
      const { s, steps } = await fieldScorer([
        '[aria-label="Home run type: Home Run"]'
      ])
      const error = await homeRun(s, true).then(
        () => undefined,
        (thrown: unknown) => thrown
      )
      expect(String(error)).includes('Home run type')
      expect(steps.at(-1)![0]).equals('pointerUp')
    })

    it('drags from the home queue and sees no runner sent back', async function () {
      const quiet = await fieldScorer()
      await noHandleAtHome(quiet.s, 1)
      expect(quiet.steps.at(-1)).deep.equals([
        'dragAndDrop',
        {
          from: { point: '50,60' },
          to: { point: '50,60' },
          holdDuration: 400,
          duration: 100
        }
      ])
      const sent = await fieldScorer([], '<div>Runner did not advance</div>')
      const error = await noHandleAtHome(sent.s, 1).then(
        () => undefined,
        (thrown: unknown) => thrown
      )
      expect(String(error)).includes('sent a runner back')
    })

    it('drags the runner home onto the Safe target', async function () {
      const { s, steps } = await fieldScorer()
      await dragHomeSafe(s)
      const moves = steps.filter(([name]) => name === 'pointerMove')
      expect(moves.at(-1)![1]).deep.equals({
        x: 100,
        y: 200,
        pointerType: 'touch'
      })
      expect(steps.at(-1)).deep.equals(['pointerUp', { pointerType: 'touch' }])
    })

    it('scores a single and sets bases through Overrides', async function () {
      const { s, page } = await fieldScorer()
      // The field offers player 7, and the trajectory control shows.
      s.field = () =>
        ({
          evaluate: async (script: string) =>
            script.includes('selectableIds')
              ? ['7']
              : script.includes('data-moving')
                ? true
                : script.includes('trajectory')
                  ? true
                  : [50, 60],
          tap: async () => undefined,
          drag: async () => undefined
        }) as any
      await single(s)
      await overrideBases(s, [['Second base', 'Player 7']])
      expect(page.waited.map(([what]: [string]) => what)).includes(
        '[aria-label^="Choose Second base "]'
      )
    })

    it('presses again until what it opens shows', async function () {
      const { s, steps } = await fieldScorer(['[never]'])
      await tapUntil(s, 'Open scoring menu', '[never]', 2)
      expect(steps.filter(([name]) => name === 'tapOnPoint')).length(2)
    })
  })
})
