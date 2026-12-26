import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  acrossPlate,
  choiceCopy,
  dragOnField,
  type FieldGame,
  fillOf,
  jordanBats,
  labelHolding,
  labelled,
  LOADED,
  openFieldGame,
  overrideBases,
  present,
  shot,
  shown,
  unexpectedWrite,
  waitReady,
  withFieldGame
} from './batter-and-runners'
import { stubGlobal } from './stubGlobal'

type Listener = (request: any) => void

/** A page whose selectors in `missing` never show, recording what it is asked. */
function fakePage(missing: string[] = []): any {
  const listeners = new Map<string, Listener[]>()
  return {
    listeners,
    waited: [] as string[],
    functions: 0,
    on(event: string, listener: Listener) {
      listeners.set(event, [...(listeners.get(event) ?? []), listener])
    },
    async waitForSelector(css: string) {
      this.waited.push(css)
      if (missing.includes(css)) throw new Error('Waiting failed')
    },
    async waitForFunction(fn: () => boolean) {
      this.functions++
      return fn
    },
    async $(css: string) {
      return missing.includes(css) ? null : {}
    },
    async $eval(css: string, fn: (node: any) => unknown) {
      this.evaled = css
      const child = { style: 'child' }
      const restore = stubGlobal('getComputedStyle', () => ({
        fontSize: '10.5px',
        textAlign: 'center',
        backgroundColor: 'rgb(43, 66, 33)'
      }))
      try {
        return fn({
          textContent: 'SafeAt First',
          lastElementChild: child,
          firstElementChild: child
        })
      } finally {
        restore()
      }
    },
    evaluateOnNewDocument: async () => undefined,
    setDefaultTimeout: () => undefined
  }
}

function fakeScorer(): { scorer: any; pressed: string[] } {
  const pressed: string[] = []
  return {
    pressed,
    scorer: {
      click: async (label: string) => {
        pressed.push(label)
      },
      press: async (_css: string, what: string) => {
        pressed.push(`press ${what}`)
      }
    }
  }
}

/** A field whose probe answers `answers` in turn, then true. */
function fakeField(answers: unknown[] = []): any {
  const drags: unknown[] = []
  const scripts: string[] = []
  return {
    drags,
    scripts,
    evaluate: async (script: string) => {
      scripts.push(script)
      return answers.length > 0 ? answers.shift() : true
    },
    tap: async () => undefined,
    drag: async (from: unknown, to: unknown) => {
      drags.push([from, to])
    }
  }
}

describe('batter-and-runners rig', function () {
  it('counts only writes that are no save as unexpected', function () {
    expect(unexpectedWrite('GET', '/api/v1/games/1')).equals(false)
    expect(unexpectedWrite('HEAD', '/api/v1/x')).equals(false)
    expect(unexpectedWrite('OPTIONS', '/api/v1/x')).equals(false)
    expect(unexpectedWrite('POST', '/app.js')).equals(false)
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
    expect(unexpectedWrite('DELETE', '/api/v1/games/1/events')).equals(true)
  })

  it('names controls by their label, whole or in part', function () {
    expect(labelled('OK')).equals('[aria-label="OK"]')
    expect(labelHolding('Batter Player 2')).equals(
      '[aria-label*="Batter Player 2"]'
    )
    expect(jordanBats('left')).equals(
      '[aria-label*="Batter Jordan K left handed"], [aria-label*="Batter Jordan K. left handed"]'
    )
    expect(LOADED.map(([base]) => base)).deep.equals([
      'First base',
      'Second base',
      'Third base'
    ])
  })

  it('waits for what is shown, and names what never was', async function () {
    const page = fakePage(['#gone'])
    await shown(page, '#here')
    expect(page.waited).deep.equals(['#here'])
    let failure: unknown
    await shown(page, '#gone', 5).catch((error: unknown) => {
      failure = error
    })
    expect(String(failure)).contains('#gone was not shown within 5 ms')
    const plain = {
      waitForSelector: async () => {
        // eslint-disable-next-line @typescript-eslint/only-throw-error
        throw 'no page'
      }
    }
    failure = undefined
    await shown(plain as any, '#x').catch((error: unknown) => {
      failure = error
    })
    expect(String(failure)).contains('no page')
    expect(await present(page, '#here')).equals(true)
    expect(await present(page, '#gone')).equals(false)
  })

  it('waits until Ball takes a press', async function () {
    const page = fakePage()
    let check: (() => boolean) | undefined
    page.waitForFunction = async (fn: () => boolean) => {
      check = fn
    }
    await waitReady(page)
    const g = globalThis as any
    const restore = stubGlobal('document', { querySelector: () => null })
    try {
      expect(check!()).equals(false)
      g.document = {
        querySelector: () => ({ getAttribute: () => 'true' })
      }
      expect(check!()).equals(false)
      g.document = { querySelector: () => ({ getAttribute: () => null }) }
      expect(check!()).equals(true)
    } finally {
      restore()
    }
  })

  it('overrides each base through the scoring menu', async function () {
    const page = fakePage()
    const { scorer, pressed } = fakeScorer()
    await overrideBases({ scorer, page }, LOADED)
    expect(pressed).deep.equals([
      'Open scoring menu',
      'Overrides',
      'First base',
      'press Choose First base Player 6',
      'Second base',
      'press Choose Second base Player 7',
      'Third base',
      'press Choose Third base Player 8',
      'Apply Override'
    ])
  })

  it('presses the menu and a base again while they open nothing', async function () {
    const page = fakePage([
      '[aria-label="Overrides"]',
      '[aria-label^="Choose First base "]'
    ])
    const { scorer, pressed } = fakeScorer()
    await overrideBases({ scorer, page }, [['First base', 'Player 6']])
    expect(pressed.filter(p => p === 'Open scoring menu')).has.length(4)
    expect(pressed.filter(p => p === 'First base')).has.length(3)
    const none = fakePage()
    const again = fakeScorer()
    await overrideBases({ scorer: again.scorer, page: none }, [])
    expect(again.pressed).deep.equals([
      'Open scoring menu',
      'Overrides',
      'Apply Override'
    ])
  })

  it('drags across the plate from the batter’s own box', async function () {
    const field = fakeField([
      [10, 20],
      [30, 40],
      [50, 60],
      [70, 80]
    ])
    expect(await acrossPlate(field, 'right')).deep.equals({
      start: [10, 20],
      end: [30, 40]
    })
    expect(field.scripts[0]).contains('project(-4, 6, 0)')
    expect(field.scripts[1]).contains('project(7, 6, 0)')
    expect(await acrossPlate(field, 'left')).deep.equals({
      start: [50, 60],
      end: [70, 80]
    })
    expect(field.scripts[2]).contains('project(4, 6, 0)')
    expect(field.scripts[3]).contains('project(-7, 6, 0)')
    await dragOnField(field, [1, 2], [3, 4])
    expect(field.drags).deep.equals([
      [
        [1, 2],
        [3, 4]
      ]
    ])
  })

  it('reads a choice’s copy and a control’s fill', async function () {
    const page = fakePage()
    expect(await choiceCopy(page, 'Safe')).deep.equals({
      text: 'SafeAt First',
      subtitleSize: '10.5px',
      align: 'center'
    })
    expect(page.evaled).equals('[aria-label="Safe"]')
    expect(await fillOf(page, 'Bottom Finish at-bat')).equals('rgb(43, 66, 33)')
  })

  it('saves a picture in the run directory', async function () {
    const paths: string[] = []
    await shot(
      { artifact: name => `/run/${name}` },
      {
        takeScreenshot: async ({ path }) => {
          paths.push(path)
        }
      },
      'field'
    )
    expect(paths).deep.equals(['/run/field.png'])
  })

  it('opens a fresh world’s game, its leadoff batter batting as asked', async function () {
    const page = fakePage()
    const steps: unknown[] = []
    const sql: unknown[] = []
    const cleared: unknown[] = []
    const m = {
      openLink: async (options: unknown) => {
        steps.push(options)
      }
    }
    const ctx: any = {
      stack: {
        origin: 'https://stack.example.test',
        control: {
          sql: async (text: string, values: unknown[]) => {
            sql.push([text, values])
            return { rows: [], rowCount: 1 }
          },
          rateLimits: async (body: unknown) => {
            cleared.push(body)
          }
        }
      },
      fixture: async () => ({
        ids: { game: 'G', awayUser1: 'U' },
        accounts: {}
      }),
      browser: async (size: unknown) => ({
        m,
        page,
        size,
        close: async () => undefined
      }),
      signIn: async (role: string) => {
        steps.push(`sign in ${role}`)
      }
    }
    const game = await openFieldGame(ctx, {
      bats: 'left',
      observeNetwork: true
    })
    expect(sql).deep.equals([
      ['update users set bats = $1 where id = $2', ['left', 'U']]
    ])
    expect(cleared).has.length(1)
    expect(steps).deep.equals([
      { link: 'https://stack.example.test/' },
      'sign in scorer',
      { link: 'https://stack.example.test/games/G/score' }
    ])
    expect(page.waited).deep.equals(['canvas[data-field-ready="true"]'])
    for (const listener of page.listeners.get('request'))
      for (const [method, url] of [
        ['POST', 'https://stack.example.test/api/v1/games/G/events'],
        ['PATCH', 'https://stack.example.test/api/v1/games/G']
      ])
        listener({ method: () => method, url: () => url })
    expect(game.unexpected).deep.equals(['PATCH /api/v1/games/G'])
    const plain = await openFieldGame(ctx, { observeNetwork: true })
    expect(plain.world.ids.game).equals('G')
    expect((sql[1] as unknown[])[1]).deep.equals(['switch', 'U'])
    let failure: unknown
    await openFieldGame({ ...ctx, stack: { origin: 'x' } }).catch(
      (error: unknown) => {
        failure = error
      }
    )
    expect(String(failure)).contains('database can be set up')
  })

  it('closes the browser after a passing scenario and keeps it after a failure', async function () {
    let closed = 0
    let unsettled = false
    const game = {
      scorer: {
        finished: async () => {
          if (unsettled) throw new Error('never settled')
        },
        session: {
          close: async () => {
            closed++
          }
        }
      }
    } as unknown as FieldGame
    const open = async (): Promise<FieldGame> => game
    const ctx: any = {}
    let seen: FieldGame | undefined
    await withFieldGame(
      ctx,
      {},
      async g => {
        seen = g
      },
      open
    )
    expect(seen).equals(game)
    expect(closed).equals(1)
    // Work that passed with its page's writes unsettled is a failure too.
    unsettled = true
    let failure: unknown
    await withFieldGame(ctx, {}, async () => undefined, open).catch(
      (error: unknown) => {
        failure = error
      }
    )
    expect(String(failure)).contains('never settled')
    expect(closed).equals(1)
    await withFieldGame(
      ctx,
      {},
      async () => {
        throw new Error('red')
      },
      open
    ).catch((error: unknown) => {
      failure = error
    })
    expect(String(failure)).contains('red')
    expect(closed).equals(1)
  })
})
