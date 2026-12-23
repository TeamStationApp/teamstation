import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  countOf,
  FIELD_READY,
  fieldPlays,
  HISTORY,
  labelHas,
  labelIs,
  labelStarts,
  openFieldPlays,
  strayWrite,
  styleScript,
  UNDO,
  until,
  withFieldPlays
} from './field-plays'

type Listener = (request: any) => void

/** A page whose selectors are present when `present` says so. */
function fakePage(present: (css: string) => boolean = () => true): any {
  const listeners = new Map<string, Listener[]>()
  return {
    listeners,
    waits: [] as unknown[],
    on(event: string, listener: Listener) {
      listeners.set(event, [...(listeners.get(event) ?? []), listener])
    },
    emit(event: string, request: unknown) {
      for (const listener of listeners.get(event) ?? []) listener(request)
    },
    async waitForSelector(css: string, options: unknown) {
      this.waits.push([css, options])
      const hidden = (options as { hidden?: boolean }).hidden === true
      if (present(css) === hidden) throw new Error(`Waiting for ${css}`)
      return {}
    },
    async $(css: string) {
      return present(css) ? {} : null
    },
    async $$eval(_css: string, fn: (nodes: unknown[]) => unknown) {
      return fn([
        { getAttribute: () => 'Error by Player 5' },
        { getAttribute: () => null }
      ])
    },
    async waitForFunction(fn: () => unknown) {
      this.waits.push(['function'])
      return fn
    },
    async evaluateOnNewDocument() {},
    setDefaultTimeout() {},
    async evaluate() {
      return [0, 0, 40, 20]
    }
  }
}

/** A field that answers each probe as a field at rest would. */
function fakeField(steps: unknown[]): any {
  return {
    evaluate: async (expression: string) => {
      if (expression.includes('selectableIds')) return ['defense-6']
      if (expression.includes('return [r.x, r.y, r.width, r.height]'))
        return [0, 0, 100, 100]
      if (expression.includes('return [r.x + r.width / 2')) return [50, 50]
      if (expression.includes('data-nameplate=')) return [10, 10]
      return true
    },
    tap: async (at: unknown) => {
      steps.push(['tap', at])
    },
    drag: async (from: unknown, to: unknown) => {
      steps.push(['drag', from, to])
    }
  }
}

function fakeScorer(page: any, steps: unknown[]): any {
  const m = {
    longPressOn: async (options: unknown) => {
      steps.push(['longPressOn', options])
    },
    evalBrowserScript: async (options: unknown) => {
      steps.push(['evalBrowserScript', options])
    }
  }
  const field = fakeField(steps)
  return {
    m,
    page,
    session: {
      close: async () => {
        steps.push(['close'])
      }
    },
    click: async (label: string) => {
      steps.push(['click', label])
    },
    press: async (css: string, what: string) => {
      steps.push(['press', what, css])
    },
    field: () => field,
    go: async (path: string) => {
      steps.push(['go', path])
    }
  }
}

function fakeCtx(
  steps: unknown[],
  overrides: Record<string, unknown> = {}
): any {
  return {
    stack: {
      origin: 'https://stack.example.test',
      control: {
        rateLimits: async (body: unknown) => {
          steps.push(['rateLimits', body])
        },
        sql: async (text: string, values: unknown[]) => {
          steps.push(['sql', text, values])
          return { rows: [], rowCount: 1 }
        }
      }
    },
    fixture: async (name: string) => {
      steps.push(['fixture', name])
      return { ids: { game: 'G7', awayUser1: 'U1' }, accounts: {} }
    },
    signIn: async (role: string) => {
      steps.push(['signIn', role])
    },
    checkpoint: async (id: string, spec: any, on: unknown) => {
      steps.push(['checkpoint', id, on != null])
      await spec.readBack()
    },
    ...overrides
  }
}

describe('field-plays', function () {
  this.timeout(10000)

  it('builds selectors and counts as the screen labels them', function () {
    expect(labelHas('1 outs')).equals('[aria-label*="1 outs"]')
    expect(labelStarts('Undo ')).equals('[aria-label^="Undo "]')
    expect(labelIs("Fielder's Choice")).equals(
      '[aria-label="Fielder\'s Choice"]'
    )
    expect(countOf(1, 2, 0)).equals('1 balls 2 strikes 0 outs')
    expect(UNDO).equals('[aria-label^="Undo "]')
    expect(HISTORY).includes('scoring-tag-history')
    expect(FIELD_READY).includes('data-field-ready')
  })

  it('tells a stray write from a play, a read and a page', function () {
    expect(strayWrite('GET', '/api/v1/games/1')).equals(false)
    expect(strayWrite('POST', '/assets/x')).equals(false)
    expect(strayWrite('POST', '/api/v1/games/1/events')).equals(false)
    expect(strayWrite('PUT', '/api/v1/games/1/swap-sides')).equals(false)
    expect(strayWrite('POST', '/api/v1/teams/1/roster-players')).equals(false)
    expect(strayWrite('POST', '/api/v1/games/1/guest-players')).equals(false)
    expect(strayWrite('PUT', '/api/v1/analytics/events')).equals(false)
    expect(strayWrite('PATCH', '/api/v1/games/1')).equals(true)
    expect(strayWrite('PUT', '/api/v1/games/1/events')).equals(true)
  })

  it('adds a style sheet through a page script', function () {
    const script = styleScript('a{color:red}')
    expect(script).includes("createElement('style')")
    expect(script).includes('a{color:red}')
  })

  it('waits on a condition until it holds, or names it', async function () {
    let n = 0
    await until(async () => ++n === 3, 'three', 1000, 1)
    expect(n).equals(3)
    const failed = await until(async () => false, 'never', 5, 1).catch(
      (error: unknown) => (error as Error).message
    )
    expect(failed).equals('Timed out waiting for never')
  })

  it('reads, waits and acts on an open scorer', async function () {
    const steps: unknown[] = []
    const page = fakePage(css => !css.includes('absent'))
    const f = fieldPlays(fakeCtx(steps), fakeScorer(page, steps), {
      observeNetwork: true
    })
    page.emit('request', {
      url: () => 'https://stack.example.test/api/v1/games/1',
      method: () => 'PATCH'
    })
    page.emit('request', {
      url: () => 'https://stack.example.test/api/v1/games/1/events',
      method: () => 'POST'
    })
    expect(f.stray).deep.equals(['PATCH /api/v1/games/1'])
    await f.click('Ball')
    await f.shown('present')
    await f.gone('absent')
    expect(await f.has('present')).equals(true)
    expect(await f.has('absent')).equals(false)
    expect(await f.labels('[aria-label^="Error by "]')).deep.equals([
      'Error by Player 5',
      'null'
    ])
    await f.ready()
    await f.holdUndo()
    await f.style('b{}')
    await f.verify('checked', () => undefined)
    expect(steps).deep.include(['click', 'Ball'])
    expect(steps).deep.include(['longPressOn', { css: UNDO, duration: 1100 }])
    expect(steps).deep.include(['checkpoint', 'checked', true])
    const failed = await f
      .verify('fails', () => {
        throw new Error('not shown')
      })
      .catch((error: unknown) => (error as Error).message)
    expect(failed).equals('not shown')
  })

  it('chooses each kind of hit and places it', async function () {
    const steps: unknown[] = []
    const f = fieldPlays(fakeCtx(steps), fakeScorer(fakePage(), steps))
    await f.chooseHit('Batter Interference')
    expect(steps.slice(0, 3)).deep.equals([
      ['click', 'Swing in Play'],
      ['click', 'Batter Out'],
      ['click', 'Batter Interference']
    ])
    expect(steps.filter(step => (step as unknown[])[0] === 'drag')).has.length(
      1
    )
    steps.length = 0
    await f.chooseHit('Home Run')
    expect(steps).deep.include(['click', 'Home Run'])
    expect(steps).deep.include(['drag', [50, 50], [50, 18]])
  })

  it('overrides bases, tapping again where a tap opened nothing', async function () {
    const steps: unknown[] = []
    let menuTaps = 0
    const page = fakePage(css => {
      if (css === '[aria-label="Overrides"]') return menuTaps >= 2
      return true
    })
    const scorer = fakeScorer(page, steps)
    const click = scorer.click
    scorer.click = async (label: string) => {
      if (label === 'Open scoring menu') menuTaps++
      await click(label)
    }
    const f = fieldPlays(fakeCtx(steps), scorer)
    await f.overrideBases([['Third base', 'Player 8']])
    expect(menuTaps).equals(2)
    expect(steps).deep.include(['click', 'Third base'])
    const press = steps.find(step => (step as unknown[])[0] === 'press') as [
      string,
      string,
      string
    ]
    expect(press[1]).equals('Choose Third base Player 8')
    expect(press[2]).includes('[aria-label^="Choose Third base Player 8 #"]')
    expect(steps.at(-1)).deep.equals(['click', 'Apply Override'])
  })

  it('opens a fresh world on its game, with the batter set', async function () {
    const steps: unknown[] = []
    const page = fakePage()
    const m = {
      openLink: async (options: unknown) => {
        steps.push(['openLink', options])
      }
    }
    const ctx = fakeCtx(steps, {
      browser: async (size: unknown) => {
        steps.push(['browser', size])
        return { m, page, close: async () => steps.push(['close']) }
      }
    })
    const f = await openFieldPlays(ctx, {
      bats: 'left',
      size: { width: 390, height: 844 },
      observeNetwork: true
    })
    expect(steps).deep.include(['fixture', 'scoring-field'])
    expect(steps).deep.include([
      'sql',
      'update users set bats = $1 where id = $2',
      ['left', 'U1']
    ])
    expect(steps).deep.include(['browser', { width: 390, height: 844 }])
    expect(steps).deep.include(['signIn', 'scorer'])
    expect(steps).deep.include([
      'openLink',
      { link: 'https://stack.example.test/games/G7/score' }
    ])
    expect(f.m).equals(m)
    steps.length = 0
    await withFieldPlays(ctx, { observeNetwork: true }, async plays => {
      steps.push(['body', plays.page === page])
    })
    expect(steps).deep.include(['browser', { width: 1200, height: 900 }])
    expect(steps).not.deep.include(['sql'])
    expect(steps).deep.include(['body', true])
    expect(steps.at(-1)).deep.equals(['close'])
  })

  it('blocks a batter change on a stack with no database control', async function () {
    const steps: unknown[] = []
    const ctx = fakeCtx(steps)
    ctx.stack.control = undefined
    const failed = await openFieldPlays(ctx, { bats: 'right' }).catch(
      (error: unknown) => (error as Error).message
    )
    expect(failed).equals('needs a stack whose database can be set up')
  })
})
