import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import {
  act,
  ballDisabled,
  ballEnabledAt,
  cameraStill,
  checkpoint,
  chooseHit,
  enabled,
  fieldReady,
  gone,
  holdRunner,
  labelled,
  openField,
  overrideBases,
  pageClockPasses,
  pageNow,
  picture,
  present,
  press,
  project,
  ready,
  runnerNear,
  runnerReaches,
  shown,
  signer,
  tap,
  tapText,
  tapUntil,
  unexpectedWrite
} from './scoring-port-small'

type Answer = (script: string) => unknown

/**
 * A page that answers each `evaluate` from `answer`, records what it was
 * asked, and lets a wait pass or time out by selector.
 */
function fakePage(answer: Answer, missing: string[] = []): any {
  const listeners = new Map<string, Array<(item: any) => void>>()
  const page = {
    evaluated: [] as string[],
    waited: [] as unknown[],
    listeners,
    async evaluateOnNewDocument() {},
    on(event: string, listener: (item: any) => void) {
      listeners.set(event, [...(listeners.get(event) ?? []), listener])
      return page
    },
    async evaluate(script: string) {
      page.evaluated.push(script)
      return answer(script)
    },
    async waitForSelector(css: string, options: unknown) {
      page.waited.push(['selector', css, options])
      if (missing.some(m => css.includes(m)))
        throw new Error(`Timed out waiting for ${css}`)
      return {}
    },
    async waitForFunction(script: string, options: unknown) {
      page.waited.push(['function', script, options])
      if (missing.some(m => script.includes(m)))
        throw new Error('Timed out waiting for a function')
      return {}
    },
    async $(css: string) {
      return missing.some(m => css.includes(m)) ? null : {}
    }
  }
  return page
}

/** A Mason browser that records each step, and answers field probes. */
function fakeDevice(probe: Answer = () => true): any {
  const steps: Array<[string, unknown]> = []
  let last = ''
  const record =
    (name: string) =>
    async (options?: any): Promise<void> => {
      steps.push([name, options])
      if (name === 'evalBrowserScript') last = String(options?.script)
    }
  return {
    steps,
    names: () => steps.map(([name]) => name),
    openBrowser: record('openBrowser'),
    setCookies: record('setCookies'),
    tapOnPoint: record('tapOnPoint'),
    tapOn: record('tapOn'),
    evalBrowserScript: record('evalBrowserScript'),
    pointerDown: record('pointerDown'),
    pointerMove: record('pointerMove'),
    pointerUp: record('pointerUp'),
    pressKey: record('pressKey'),
    openTab: record('openTab'),
    closeTab: record('closeTab'),
    takeScreenshot: record('takeScreenshot'),
    dragAndDrop: record('dragAndDrop'),
    vars: async () => ({ fieldProbe: JSON.stringify(probe(last)) })
  }
}

const BOX = [10, 20, 30, 40]

describe('scoring-port-small', function () {
  this.timeout(20000)
  const realSignIn = signer.signIn
  afterEach(function () {
    signer.signIn = realSignIn
  })

  it('names controls by their label, and enabled ones only', function () {
    expect(labelled('Ball')).equals('[aria-label="Ball"]')
    expect(enabled('Ball')).equals(
      '[aria-label="Ball"]:not([aria-disabled="true"]):not(:disabled)'
    )
  })

  it('counts as unexpected only writes that are no save', function () {
    expect(unexpectedWrite('GET', '/api/v1/games/1')).equals(false)
    expect(unexpectedWrite('POST', '/favicon')).equals(false)
    expect(unexpectedWrite('POST', '/api/v1/games/1/events')).equals(false)
    expect(unexpectedWrite('PUT', '/api/v1/games/1/swap-sides')).equals(false)
    expect(unexpectedWrite('POST', '/api/v1/teams/1/roster-players')).equals(
      false
    )
    expect(unexpectedWrite('POST', '/api/v1/teams/1/guest-players')).equals(
      false
    )
    expect(unexpectedWrite('POST', '/api/v1/analytics/events')).equals(false)
    expect(unexpectedWrite('PATCH', '/api/v1/games/1')).equals(true)
  })

  it('opens the world signed in by cookie, and notes unexpected writes', async function () {
    const page = fakePage(() => null)
    const m = fakeDevice()
    const sql: unknown[] = []
    const opened: unknown[] = []
    signer.signIn = async (api, account) => {
      expect(api).equals('https://stack.example.test/api/v1')
      expect(account.email).equals('scorer@example.test')
      return 'token'
    }
    const ctx: any = {
      stack: {
        origin: 'https://stack.example.test',
        control: {
          sql: async (text: string, values: unknown[]) => {
            sql.push([text, values])
            return { rows: [], rowCount: 0 }
          },
          rateLimits: async () => ({})
        }
      },
      fixture: async () => ({
        ids: { game: 'g9', awayUser1: 'u1' },
        accounts: { scorer: { email: 'scorer@example.test', password: 'p' } }
      }),
      browser: async (size: unknown, emulation: any) => {
        opened.push([size, emulation])
        return { m, page }
      }
    }
    const f = await openField(ctx, {
      size: { width: 390, height: 844 },
      touch: true,
      bats: 'right',
      beforeLoad: 'window.x = 1',
      observeNetwork: true
    })
    expect(sql).deep.equals([
      ['update users set bats = $1 where id = $2', ['right', 'u1']]
    ])
    const [size, emulation] = opened[0] as [unknown, any]
    expect(size).deep.equals({ width: 390, height: 844 })
    expect(emulation.touch).deep.equals({ width: 390, height: 844 })
    expect(emulation.beforeLoad).equals('window.x = 1')
    expect(m.names()).deep.equals(['openBrowser', 'setCookies', 'openBrowser'])
    expect(m.steps[2][1].url).equals(
      'https://stack.example.test/games/g9/score'
    )
    const cookie = m.steps[1][1].cookies[0]
    expect(cookie).deep.include({
      name: 'ts_session',
      value: 'token',
      domain: 'stack.example.test',
      secure: true
    })
    const request = (method: string, url: string): unknown => ({
      method: () => method,
      url: () => url
    })
    for (const listener of page.listeners.get('request')) {
      listener(request('PATCH', 'https://stack.example.test/api/v1/games/g9'))
      listener(request('POST', 'https://stack.example.test/api/v1/x/events'))
    }
    expect(f.unexpected).deep.equals(['PATCH /api/v1/games/g9'])

    // The defaults: a desktop window, no touch, a switch-hitter.
    await openField(ctx, { observeNetwork: true })
    expect((opened[1] as any[])[0]).deep.equals({ width: 1200, height: 900 })
    expect((opened[1] as any[])[1].touch).equals(undefined)
    expect((sql[1] as any[])[1]).deep.equals(['switch', 'u1'])
  })

  it('blocks a stack whose database cannot be set up', async function () {
    const error = await openField({ stack: {} } as any).catch(
      (caught: unknown) => caught
    )
    expect(String(error)).contains('needs a stack whose database')
  })

  it('signs in through the API by default', async function () {
    // The real sign-in asks the API, which refuses an unreachable origin.
    const error = await realSignIn('http://127.0.0.1:9/api/v1', {
      email: 'a@example.test',
      password: 'p'
    }).catch((caught: unknown) => caught)
    expect(error).instanceOf(Error)
  })

  it('presses a control once it holds still, scrolling to it first', async function () {
    const answers: unknown[] = ['scroll', BOX, BOX, true, BOX]
    let at = 0
    const page = fakePage(script =>
      script.includes('requestAnimationFrame') ? true : answers[at++]
    )
    const m = fakeDevice()
    await press({ m, page }, enabled('Ball'), 'Ball')
    expect(m.names()).deep.equals(['evalBrowserScript', 'tapOnPoint'])
    expect(m.steps[1][1]).deep.equals({ point: '25,40' })
  })

  it('does not press a control that moves or is covered, until it times out', async function () {
    let n = 0
    const page = fakePage(script =>
      script.includes('requestAnimationFrame') ? true : [n++, 0, 10, 10]
    )
    const error = await press({ m: fakeDevice(), page }, '.x', 'X', 300).catch(
      (caught: unknown) => caught
    )
    expect(String(error)).contains('X is not on screen and still')
    const covered = fakePage(script =>
      script.includes('requestAnimationFrame') ? true : null
    )
    await tap({ m: fakeDevice(), page: covered }, 'Ball', 200).catch(
      (caught: unknown) => {
        expect(String(caught)).contains('Ball is not on screen')
      }
    )
  })

  it('taps by exact text, its pattern escaped', async function () {
    const m = fakeDevice()
    await tapText({ m }, 'Try again (1)')
    expect(m.steps[0][1]).deep.equals({
      text: '^Try again \\(1\\)$',
      timeout: 15000
    })
  })

  it('waits for what shows and goes, and reads what is there', async function () {
    const page = fakePage(
      script => (script.includes('Ball') ? 'true' : 1),
      ['Gone']
    )
    await shown({ page }, '.a')
    await gone({ page }, '.a')
    await fieldReady({ page })
    await ready({ page })
    expect(await present({ page }, '.a')).equals(true)
    expect(await present({ page }, '.Gone')).equals(false)
    expect(await ballDisabled({ page })).equals(true)
    expect(await pageNow({ page })).equals(1)
    await pageClockPasses({ page }, 10)
    expect(page.waited.length).equals(5)
    const empty = fakePage(() => undefined)
    expect(await ballEnabledAt({ page: empty })).deep.equals([])
    const shownAt = fakePage(() => [5])
    expect(await ballEnabledAt({ page: shownAt })).deep.equals([5])
  })

  it('acts through Mason, takes pictures and checkpoints', async function () {
    const m = fakeDevice()
    const checkpoints: unknown[] = []
    const ctx: any = {
      artifact: (name: string) => `/run/${name}`,
      checkpoint: async (id: string, spec: any, on: unknown) => {
        checkpoints.push([id, spec.expect, on])
        await spec.readBack()
      }
    }
    await act({ m }, 'window.a = 1')
    await picture({ m, ctx }, 'shot')
    let checked = false
    await checkpoint({ m, ctx }, 'one', async () => {
      checked = true
    })
    await checkpoint({ m, ctx }, 'two', async () => {}, [{ id: 'Ball' }])
    expect(m.steps[0]).deep.equals([
      'evalBrowserScript',
      { script: "window.a = 1; return ''" }
    ])
    expect(m.steps[1]).deep.equals([
      'takeScreenshot',
      { path: '/run/shot.png' }
    ])
    expect(checked).equals(true)
    expect(checkpoints).deep.equals([
      ['one', [], m],
      ['two', [{ id: 'Ball' }], m]
    ])
  })

  it('retries a press until what it opens shows, and gives up', async function () {
    const page = fakePage(script =>
      script.includes('requestAnimationFrame') ? true : BOX
    )
    const m = fakeDevice()
    await tapUntil({ m, page }, 'Open scoring menu', '.menu')
    expect(m.names()).deep.equals(['tapOnPoint'])
    const never = fakePage(
      script => (script.includes('requestAnimationFrame') ? true : BOX),
      ['.never']
    )
    const error = await tapUntil(
      { m: fakeDevice(), page: never },
      'Open scoring menu',
      '.never',
      2
    ).catch((caught: unknown) => caught)
    expect(String(error)).contains('never opened .never')
  })

  it('puts players on bases through Overrides', async function () {
    const page = fakePage(script =>
      script.includes('requestAnimationFrame') ? true : BOX
    )
    const m = fakeDevice()
    await overrideBases({ m, page } as any, [
      ['Second base', 'Player 7'],
      ['Third base', 'Player 8']
    ])
    // The menu, Overrides, each base and its player, and Apply.
    expect(m.names().filter((n: string) => n === 'tapOnPoint')).has.length(7)
    expect(page.evaluated.some((s: string) => s.includes('Player 8 #'))).equals(
      true
    )
  })

  it('plays a hit or a home run on the field', async function () {
    const probe: Answer = script => {
      if (script.includes('selectableIds')) return ['defense-6']
      if (script.includes('getBoundingClientRect(); return [r.x, r.y'))
        return [0, 0, 100, 100]
      if (script.includes('getBoundingClientRect(); return [r.x + r.width'))
        return [50, 50]
      if (script.includes('data-nameplate')) return [40, 40]
      return true
    }
    for (const outcome of ['Single', 'Home Run', 'Batter Interference']) {
      const page = fakePage(script =>
        script.includes('requestAnimationFrame') ? true : BOX
      )
      const m = fakeDevice(probe)
      const field = (await import('../../fieldPointer')).maestroDriver(m)
      await chooseHit({ m, page, field } as any, outcome)
      expect(m.names()).includes('dragAndDrop')
      expect(m.names().at(-1)).equals('tapOnPoint')
    }
  })

  it('projects through the field camera and finds runners near a base', async function () {
    const page = fakePage(script => {
      if (script.includes('best < 36')) return true
      if (script.includes('matrixWorld')) return '1,2,3'
      if (script.includes('requestAnimationFrame')) return true
      return [12.4, 30.6]
    })
    expect(await project({ page }, 0, 6, 0)).deep.equals([12.4, 30.6])
    expect(await runnerNear({ page }, 2)).equals(true)
    await runnerReaches({ page }, 2)
    await cameraStill({ page })
    const far = fakePage(() => false)
    const error = await runnerReaches({ page: far }, 3, 200).catch(
      (caught: unknown) => caught
    )
    expect(String(error)).contains('No runner reached base 3')
    let n = 0
    const moving = fakePage(script =>
      script.includes('matrixWorld') ? String(n++) : true
    )
    const still = await cameraStill({ page: moving }, 200).catch(
      (caught: unknown) => caught
    )
    expect(String(still)).contains('still moving')
  })

  it('holds a runner pressed over another base, and lets him go once', async function () {
    const page = fakePage(script => {
      if (script.includes('matrixWorld')) return '1'
      if (script.includes('requestAnimationFrame')) return true
      return [10.2, 20.7]
    })
    const m = fakeDevice()
    const held = await holdRunner({ m, page }, 3, 2)
    await held.release()
    await held.release()
    expect(m.steps).deep.equals([
      ['pointerDown', { x: 10, y: 21, pointerType: 'touch' }],
      ['pointerMove', { x: 10, y: 21, steps: 8, pointerType: 'touch' }],
      ['pointerUp', { pointerType: 'touch' }]
    ])
  })

  it('lets a runner go when the move fails', async function () {
    const page = fakePage(script => {
      if (script.includes('matrixWorld')) return '1'
      if (script.includes('requestAnimationFrame')) return true
      return [1, 1]
    })
    const m = fakeDevice()
    m.pointerMove = async () => {
      throw new Error('no move')
    }
    const error = await holdRunner({ m, page }, 1, 2, 'mouse').catch(
      (caught: unknown) => caught
    )
    expect(String(error)).contains('no move')
    expect(m.names()).deep.equals(['pointerDown', 'pointerUp'])
  })
})
