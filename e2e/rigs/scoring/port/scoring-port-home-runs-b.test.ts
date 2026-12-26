import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  chooseHit,
  finishDefense,
  type HitSteps,
  literal,
  openFieldGame,
  overrideBases,
  present,
  stays,
  undo,
  unexpectedWrite,
  waitReady,
  watchWrites
} from './scoring-port-home-runs-b'
import { stubGlobal } from './stubGlobal'

type Listener = (request: any) => void

/** A scorer that records what it pressed. */
function fakeScorer(): { scorer: any; pressed: string[] } {
  const pressed: string[] = []
  return {
    pressed,
    scorer: {
      click: async (label: string) => {
        pressed.push(label)
      },
      press: async (_css: string, what?: string) => {
        pressed.push(`press ${what}`)
      }
    }
  }
}

/**
 * A page whose `waitForSelector` answers for selectors `shows` accepts and
 * times out for the rest, recording each.
 */
function fakePage(
  shows: (css: string) => boolean = () => true,
  label: string | null = null
): any {
  const listeners = new Map<string, Listener[]>()
  return {
    listeners,
    waited: [] as string[],
    functions: 0,
    found: new Set<string>(),
    on(event: string, listener: Listener) {
      listeners.set(event, [...(listeners.get(event) ?? []), listener])
    },
    async waitForSelector(css: string) {
      this.waited.push(css)
      if (!shows(css)) throw new Error(`timed out on ${css}`)
      return { evaluate: async () => label }
    },
    async waitForFunction(fn: () => boolean) {
      this.functions++
      this.predicate = fn
    },
    async $(css: string) {
      return (this.found as Set<string>).has(css) ? {} : null
    },
    async evaluateOnNewDocument() {},
    setDefaultTimeout() {}
  }
}

function request(method: string, url: string): any {
  return { method: () => method, url: () => url }
}

describe('scoring-port-home-runs-b', function () {
  this.timeout(10000)

  it('tells unexpected writes from the scoring screen’s own', function () {
    expect(unexpectedWrite('GET', '/api/v1/games/1')).equals(false)
    expect(unexpectedWrite('HEAD', '/api/v1/games/1')).equals(false)
    expect(unexpectedWrite('OPTIONS', '/api/v1/games/1')).equals(false)
    expect(unexpectedWrite('POST', '/assets/x')).equals(false)
    expect(unexpectedWrite('POST', '/api/v1/games/1/events')).equals(false)
    expect(unexpectedWrite('PUT', '/api/v1/games/1/events')).equals(true)
    expect(unexpectedWrite('POST', '/api/v1/games/1/swap-sides')).equals(false)
    expect(unexpectedWrite('PUT', '/api/v1/teams/1/roster-players')).equals(
      false
    )
    expect(unexpectedWrite('POST', '/api/v1/games/1/guest-players')).equals(
      false
    )
    expect(unexpectedWrite('POST', '/api/v1/analytics/events')).equals(false)
    expect(unexpectedWrite('PATCH', '/api/v1/games/1')).equals(true)
  })

  it('notes the unexpected writes a page sends', function () {
    const page = fakePage()
    const into: string[] = []
    watchWrites(page, into)
    for (const listener of page.listeners.get('request')) {
      listener(request('GET', 'https://stack.test/api/v1/games/1'))
      listener(request('POST', 'https://stack.test/api/v1/games/1/events'))
      listener(request('DELETE', 'https://stack.test/api/v1/games/1?x=1'))
    }
    expect(into).deep.equals(['DELETE /api/v1/games/1'])
  })

  it('opens a seeded game signed in, at a touch size when asked', async function () {
    const steps: unknown[] = []
    const page = fakePage()
    const m = {
      openLink: async (options: unknown) => {
        steps.push(['openLink', options])
      }
    }
    const opened: unknown[] = []
    const ctx: any = {
      fixture: async (name: string) => {
        steps.push(['fixture', name])
        return { ids: { game: 'G7' } }
      },
      stack: {
        origin: 'https://stack.test',
        control: {
          rateLimits: async (body: unknown) => {
            steps.push(['rateLimits', body])
          }
        }
      },
      browser: async (size: unknown, emulation: unknown) => {
        opened.push([size, emulation])
        return { m, page }
      },
      signIn: async (role: string, on: unknown) => {
        steps.push(['signIn', role, on === m])
      }
    }
    const game = await openFieldGame(ctx, { width: 390, height: 844 }, true, {
      observeNetwork: true
    })
    expect(opened).deep.equals([
      [
        { width: 390, height: 844 },
        { observeNetwork: true, touch: { width: 390, height: 844 } }
      ]
    ])
    expect(steps).deep.equals([
      ['fixture', 'scoring-field'],
      ['rateLimits', { clear: ['password', 'passwordParameters'] }],
      ['openLink', { link: 'https://stack.test/' }],
      ['signIn', 'scorer', true],
      ['openLink', { link: 'https://stack.test/games/G7/score' }]
    ])
    expect(game.gameId).equals('G7')
    expect(game.m).equals(m)
    expect(game.unexpected).deep.equals([])
    expect(typeof game.field.drag).equals('function')

    opened.length = 0
    ctx.stack.control = undefined
    await openFieldGame(ctx, undefined, undefined, { observeNetwork: true })
    expect(opened).deep.equals([
      [{ width: 1200, height: 900 }, { observeNetwork: true }]
    ])
  })

  it('sets the bases through Overrides, tapping again until each opens', async function () {
    const { scorer, pressed } = fakeScorer()
    let menuTries = 0
    let baseTries = 0
    const page = fakePage(css => {
      if (css === '[aria-label="Overrides"]') return ++menuTries > 1
      if (css === '[aria-label^="Choose First base "]') return ++baseTries > 2
      return true
    })
    await overrideBases({ scorer, page, field: {} as any }, [
      ['First base', 'Player 6'],
      ['Third base', 'Player 8']
    ])
    expect(pressed).deep.equals([
      'Open scoring menu',
      'Open scoring menu',
      'Overrides',
      'First base',
      'First base',
      'First base',
      'press Choose First base Player 6',
      'Third base',
      'press Choose Third base Player 8',
      'Apply Override'
    ])
    expect(page.waited).to.include(
      '[aria-label="Overrides"]:not([aria-disabled="true"])'
    )
  })

  it('gives up re-tapping after the last try and carries on', async function () {
    const { scorer, pressed } = fakeScorer()
    const page = fakePage(css => !css.startsWith('[aria-label^="Choose'))
    const shut = fakePage(css => css !== '[aria-label="Overrides"]')
    await overrideBases({ scorer, page, field: {} as any }, [
      ['Second base', 'Player 7']
    ])
    expect(pressed.filter(one => one === 'Second base')).length(3)
    await overrideBases({ scorer, page: shut, field: {} as any }, [
      ['Second base', 'Player 7']
    ]).catch(() => undefined)
    expect(
      shut.waited.filter((css: string) => css === '[aria-label="Overrides"]')
    ).length(4)
  })

  it('sets nothing for no bases', async function () {
    const { scorer, pressed } = fakeScorer()
    await overrideBases({ scorer, page: fakePage(), field: {} as any }, [])
    expect(pressed).deep.equals([])
  })

  it('chooses a hit: a home run aimed, anything else placed', async function () {
    const done: string[] = []
    const steps: HitSteps = {
      aim: async () => {
        done.push('aim')
      },
      place: async () => {
        done.push('place')
      },
      trajectory: async () => {
        done.push('trajectory')
      }
    }
    const home = fakeScorer()
    const homePage = fakePage()
    await chooseHit(
      { scorer: home.scorer, page: homePage, field: {} as any },
      'Home Run',
      steps
    )
    expect(home.pressed).deep.equals(['Swing in Play', 'Home Run'])
    expect(homePage.waited).deep.equals([
      'canvas[data-field-ready="true"]',
      '[aria-label^="Drag where the ball was hit"]'
    ])
    const hit = fakeScorer()
    const hitPage = fakePage()
    await chooseHit(
      { scorer: hit.scorer, page: hitPage, field: {} as any },
      'Batter Interference',
      steps
    )
    expect(hit.pressed).deep.equals([
      'Swing in Play',
      'Batter Out',
      'Batter Interference'
    ])
    expect(hitPage.waited[1]).equals(
      '[aria-label^="Tap or drag a player to where the ball was fielded"]'
    )
    expect(done).deep.equals(['aim', 'trajectory', 'place', 'trajectory'])
  })

  it('chooses a hit through the real field steps', async function () {
    const drags: unknown[] = []
    const field: any = {
      evaluate: async (expression: string) => {
        if (expression.includes('selectableIds')) return ['defense-1']
        if (expression.includes('getBoundingClientRect(); return [r.x, r.y'))
          return [0, 0, 100, 200]
        if (expression.includes("const r = document.querySelector('canvas')"))
          return [50, 100]
        if (expression.includes('defense-1')) return [10, 20]
        return true
      },
      tap: async (at: unknown) => {
        drags.push(['tap', at])
      },
      drag: async (from: unknown, to: unknown) => {
        drags.push(['drag', from, to])
      }
    }
    const { scorer } = fakeScorer()
    await chooseHit({ scorer, page: fakePage(), field }, 'Home Run')
    await chooseHit({ scorer, page: fakePage(), field }, 'Single')
    expect(drags).deep.equals([
      ['drag', [50, 100], [50, 36]],
      ['tap', [50, 100]],
      ['drag', [10, 20], [10, 8]],
      ['tap', [50, 100]]
    ])
  })

  it('waits for Ball to be enabled', async function () {
    const page = fakePage()
    await waitReady(page)
    expect(page.functions).equals(1)
    const ball = { disabled: 'true' as string | null }
    const restore = stubGlobal('document', {
      querySelector: () =>
        ball.disabled === 'none' ? null : { getAttribute: () => ball.disabled }
    })
    try {
      expect(page.predicate()).equals(false)
      ball.disabled = 'false'
      expect(page.predicate()).equals(true)
      ball.disabled = 'none'
      expect(page.predicate()).equals(false)
    } finally {
      restore()
    }
  })

  it('presses the latest Undo', async function () {
    const { scorer, pressed } = fakeScorer()
    await undo({ scorer })
    expect(pressed).deep.equals(['press Undo'])
  })

  it('finishes the defense only when the play has not ended itself', async function () {
    const finish = fakeScorer()
    expect(
      await finishDefense({
        scorer: finish.scorer,
        page: fakePage(undefined, 'Finish defensive play')
      })
    ).equals('finished')
    expect(finish.pressed).deep.equals(['Finish defensive play'])
    const ended = fakeScorer()
    expect(
      await finishDefense({
        scorer: ended.scorer,
        page: fakePage(undefined, 'Undo Out by Player 1')
      })
    ).equals('ended')
    expect(ended.pressed).deep.equals([])
  })

  it('holds while a check stays true, and fails once it does not', async function () {
    let asked = 0
    await stays(
      async () => {
        asked++
        return true
      },
      30,
      'it',
      5
    )
    expect(asked).greaterThan(1)
    let left = 2
    const error = await stays(
      async () => left-- > 0,
      1000,
      'The prompt',
      5
    ).then(
      () => null,
      (e: unknown) => e as Error
    )
    expect(error?.message).match(/^The prompt went away after \d+ ms of 1000$/)
  })

  it('reads whether a selector matches', async function () {
    const page = fakePage()
    page.found.add('[aria-label="Safe"]')
    expect(await present(page, '[aria-label="Safe"]')).equals(true)
    expect(await present(page, '[aria-label="Out"]')).equals(false)
  })

  it('escapes a label for a Mason text selector', function () {
    expect(literal('Owls 4 · Hawks 0')).equals('Owls 4 · Hawks 0')
    expect(literal('Jordan K. (00)')).equals('Jordan K\\. \\(00\\)')
  })
})
