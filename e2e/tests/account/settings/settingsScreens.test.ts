import { expect } from 'chai'
import { describe, it } from 'mocha'

import { isWaitTimeout } from '../../../core/masonPage'
import { isAssertion } from '../../../core/result'
import type { HarnessContext } from '../../../core/spec'
import { type FakeWeb, fakeWeb } from '../../../rigs/umpires/web.test'
import {
  api,
  CANCEL_BLUE,
  CANCEL_RED,
  cancelGeometry,
  contains,
  cookies,
  DESKTOP,
  evaluate,
  EVENING_CLOCK,
  exists,
  expectCancel,
  expression,
  fill,
  gone,
  hasButton,
  labelled,
  openAs,
  openSettings,
  PHONE,
  tap,
  waitForCss,
  type Web
} from './settingsScreens'

/** How many `evalBrowserScript` calls `web` has recorded. */
function scripts(web: FakeWeb): number {
  return web.calls.filter(([name]) => name === 'evalBrowserScript').length
}

/** What `run` throws, or undefined when it does not. */
async function thrown(run: Promise<unknown>): Promise<any> {
  return await run.then(
    () => undefined,
    (error: unknown) => error
  )
}

/** Runs `change` on the page before its first script at or after `at` ms. */
function changeAt(web: FakeWeb, at: number, change: () => void): void {
  const answer = web.m.evalBrowserScript
  let done = false
  web.m.evalBrowserScript = async (step: { script: string }) => {
    if (!done && web.clock.now >= at) {
      done = true
      change()
    }
    return await answer(step)
  }
}

/** Makes the page throw for every script while `broken` answers true. */
function breakWhile(web: FakeWeb, broken: () => boolean): void {
  const answer = web.m.evalBrowserScript
  web.m.evalBrowserScript = async (step: { script: string }) => {
    if (broken()) throw new Error('Execution context was destroyed')
    return await answer(step)
  }
}

/** Gives the element `css` a drawn box: JSDOM lays nothing out. */
function draw(
  web: FakeWeb,
  css: string,
  box: { x?: number; y?: number; width: number; height: number }
): void {
  const node = web.dom.window.document.querySelector(css)!
  const rect: Partial<DOMRect> = { x: 0, y: 0, ...box }
  node.getBoundingClientRect = () => rect as DOMRect
}

/**
 * `web`, with each function sent to the page called here on the same DOM
 * instead of from its source: a mistake in one throws where it is written,
 * and coverage counts its lines. A wait takes one poll.
 */
function here(web: FakeWeb): Web {
  const { document, getComputedStyle } = web.dom.window
  const page = { document, getComputedStyle }
  const run = (fn: (...args: any[]) => any, args: unknown[]): any => {
    const saved = Object.keys(page).map(
      name => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const
    )
    for (const [name, value] of Object.entries(page))
      Object.defineProperty(globalThis, name, { value, configurable: true })
    try {
      return fn(...args)
    } finally {
      for (const [name, before] of saved)
        if (before === undefined) Reflect.deleteProperty(globalThis, name)
        else Object.defineProperty(globalThis, name, before)
    }
  }
  return {
    m: web.m,
    web: {
      ...web.web,
      evaluate: async (fn, ...args) => run(fn, args),
      waitFor: async (fn, _options, ...args) => {
        const value = run(fn, args)
        if (value !== true) throw new Error('not yet')
        return value
      }
    }
  }
}

describe('the settings screens rig', function () {
  describe('waiting for text', function () {
    it('contains resolves once the page holds the text, and gone once it does not', async function () {
      const web = fakeWeb('<p id="a">Loading</p>')
      const p = web.dom.window.document.getElementById('a')!
      changeAt(web, 500, () => {
        p.textContent = 'EMAIL ADDRESSES'
      })
      await contains(web, 'EMAIL ADDRESSES')
      expect(web.clock.now).equals(500)
      expect(scripts(web)).equals(3)

      changeAt(web, 1000, () => {
        p.textContent = ''
      })
      await gone(web, 'EMAIL ADDRESSES')
      expect(web.clock.now).equals(1000)
    })

    it('contains fails as an assertion naming the text and what showed instead', async function () {
      const web = fakeWeb('<p>Something else</p>')
      const error = await thrown(contains(web, 'Devices', 1000))
      expect(error.name).equals('AssertionError')
      expect(error.message.startsWith('"Devices" never showed: ')).equals(true)
      expect(error.message).contains('was not true within 1000 ms')
      expect(error.message).contains('Something else')
    })

    it('contains still fails as an assertion when only an early poll threw', async function () {
      const web = fakeWeb('<p>Something else</p>')
      breakWhile(web, () => web.clock.now === 0)
      const error = await thrown(contains(web, 'Devices', 1000))
      expect(error.name).equals('AssertionError')
      expect(error.message).contains('Something else')
    })

    it('contains still fails as an assertion when the page cannot be read after the wait', async function () {
      const web = fakeWeb('<p>Something else</p>')
      let polls = 0
      breakWhile(web, () => ++polls > 5)
      const error = await thrown(contains(web, 'Devices', 1000))
      expect(error.name).equals('AssertionError')
      expect(error.message).not.contains('Something else')
    })

    it('contains hands on the error of a page that broke', async function () {
      const web = fakeWeb('<p>Something else</p>')
      breakWhile(web, () => web.clock.now >= 1000)
      const error = await thrown(contains(web, 'Devices', 1000))
      expect(isWaitTimeout(error)).equals(true)
      expect(error.name).equals('Error')
      expect(String(error.lastError)).contains(
        'Execution context was destroyed'
      )
    })
  })

  describe('waitForCss', function () {
    it('waits for an element to be in the page, drawn or not', async function () {
      const web = fakeWeb('')
      changeAt(web, 500, () => {
        web.dom.window.document.body.innerHTML = '<i id="a"></i>'
      })
      await waitForCss(web, '#a')
      expect(web.clock.now).equals(500)
    })

    it('waits for a visible element: a box with an area and a visibility that shows it', async function () {
      const web = fakeWeb('<i id="a" style="visibility: collapse"></i>')
      const node = web.dom.window.document.getElementById('a')!
      const never = async (): Promise<void> => {
        const error = await thrown(
          waitForCss(web, '#a', { visible: true, timeout: 500 })
        )
        expect(isWaitTimeout(error)).equals(true)
      }
      await never()
      draw(web, '#a', { width: 10, height: 10 })
      await never()
      node.style.visibility = 'hidden'
      await never()
      node.style.visibility = 'visible'
      await waitForCss(web, '#a', { visible: true, timeout: 500 })
      draw(web, '#a', { width: 10, height: 0 })
      await never()
      const missing = await thrown(
        waitForCss(web, '#b', { visible: true, timeout: 500 })
      )
      expect(isWaitTimeout(missing)).equals(true)
    })

    it('waits for a hidden element: missing or not drawn', async function () {
      const web = fakeWeb('<i id="a"></i>')
      const node = web.dom.window.document.getElementById('a')!
      await waitForCss(web, '#missing', { hidden: true })
      await waitForCss(web, '#a', { hidden: true })
      draw(web, '#a', { width: 10, height: 10 })
      const error = await thrown(
        waitForCss(web, '#a', { hidden: true, timeout: 500 })
      )
      expect(isWaitTimeout(error)).equals(true)
      for (const visibility of ['hidden', 'collapse']) {
        node.style.visibility = visibility
        await waitForCss(web, '#a', { hidden: true, timeout: 500 })
      }
    })

    it('judges an element drawn by its box and its visibility', async function () {
      const cases: Array<[string, number, number, boolean]> = [
        ['visible', 10, 10, true],
        ['hidden', 10, 10, false],
        ['collapse', 10, 10, false],
        ['visible', 0, 10, false],
        ['visible', 10, 0, false]
      ]
      for (const [visibility, width, height, drawn] of cases) {
        const web = fakeWeb(`<i id="a" style="visibility: ${visibility}"></i>`)
        draw(web, '#a', { width, height })
        const name = `${visibility} ${width}x${height}`
        const seen = await thrown(
          waitForCss(here(web), '#a', { visible: true })
        )
        const unseen = await thrown(
          waitForCss(here(web), '#a', { hidden: true })
        )
        expect(seen === undefined, name).equals(drawn)
        expect(unseen === undefined, name).equals(!drawn)
        await waitForCss(here(web), '#a')
      }
    })

    it('costs one Mason call when it holds, and at most 121 over its 30 s', async function () {
      const held = fakeWeb('<i id="a"></i>')
      await waitForCss(held, '#a')
      expect(scripts(held)).equals(1)

      const web = fakeWeb('')
      const error = await thrown(waitForCss(web, '#a'))
      expect(String(error)).contains('was not true within 30000 ms')
      expect(web.clock.now).equals(30000)
      expect(scripts(web)).at.most(1 + Math.ceil(30000 / 250))
    })
  })

  it('exists and labelled answer what is in the page now', async function () {
    const web = fakeWeb('<i id="a" aria-label="Edit photo"></i>')
    expect(await exists(web, '#a')).equals(true)
    expect(await exists(web, '#b')).equals(false)
    expect(await labelled(web, 'Edit photo')).equals(true)
    expect(await labelled(web, 'Edit')).equals(false)
    expect(scripts(web)).equals(4)
  })

  it('hasButton finds a button by its label, else by its text, and answers false when none comes', async function () {
    const web = fakeWeb(
      '<b role="button" aria-label="Save changes">Save</b><b role="button">Cancel</b>'
    )
    expect(await hasButton(web, 'Save changes')).equals(true)
    expect(await hasButton(web, 'Cancel')).equals(true)
    expect(web.clock.now).equals(0)
    expect(await hasButton(web, 'Save', 1000)).equals(false)
    expect(web.clock.now).equals(1000)
  })

  describe('tap', function () {
    it('taps the control by its role and whole name', async function () {
      const web = fakeWeb('')
      await tap(web, 'Save')
      expect(web.calls).deep.equals([
        ['tapOn', { text: 'Save', role: 'button', timeout: 15000 }]
      ])
    })

    /** A page whose covered Save refuses its first `refusals` taps. */
    function covered(refusals: number): { web: FakeWeb; steps: string[] } {
      const web = fakeWeb('<b role="button" aria-label="Save">Save</b>')
      draw(web, 'b', { width: 100, height: 48 })
      const steps: string[] = []
      const node = web.dom.window.document.querySelector('b')!
      node.scrollIntoView = () => {
        steps.push('scroll')
      }
      web.m.waitForAnimationToEnd = async () => {
        steps.push('settle')
      }
      web.m.tapOn = async () => {
        steps.push('tap')
        const taps = steps.filter(step => step === 'tap').length
        if (taps <= refusals) throw new Error(`refused ${taps}`)
      }
      return { web, steps }
    }

    it('brings a covered control to the middle and taps again, or fails with the first refusal', async function () {
      const once = covered(1)
      await tap(once.web, 'Save')
      expect(once.steps).deep.equals(['tap', 'scroll', 'settle', 'tap'])
      const always = covered(2)
      const error = await thrown(tap(always.web, 'Save'))
      expect(String(error)).equals('Error: refused 1')
    })
  })

  describe('fill', function () {
    /** The steps `web` recorded, with a read as its name alone. */
    function steps(web: FakeWeb): unknown[] {
      return web.calls.map(([name, value]) =>
        name === 'evalBrowserScript' ? 'read' : [name, value]
      )
    }

    it("empties the top scene's field with its Clear button, then types", async function () {
      const web = fakeWeb(
        '<input id="under" aria-label="Name" value="Under"><div data-scene-role="top"><input id="top" aria-label="Name" value="Old"></div>'
      )
      const field = (id: string): HTMLInputElement =>
        web.dom.window.document.getElementById(id) as HTMLInputElement
      const tapOn = web.m.tapOn
      web.m.tapOn = async (step: { text?: string }) => {
        await tapOn(step)
        if (step.text === 'Clear Name') field('top').value = ''
      }
      await fill(web, 'Name', 'New')
      expect(field('top').value).equals('New')
      expect(field('under').value).equals('Under')
      const css =
        '[data-scene-role="top"] [aria-label="Name"]:is(input, textarea)'
      expect(steps(web)).deep.equals([
        'read',
        ['tapOn', { css, timeout: 10000 }],
        'read',
        ['tapOn', { text: 'Clear Name', role: 'button', timeout: 10000 }],
        'read',
        ['tapOn', { css, timeout: 10000 }],
        ['inputText', { text: 'New', css }],
        'read'
      ])
    })

    it('types into an empty field of a page with no top scene', async function () {
      const web = fakeWeb('<textarea aria-label="Notes"></textarea>')
      await fill(here(web), 'Notes', 'Bring bats')
      const css = '[aria-label="Notes"]:is(input, textarea)'
      expect(steps(web).filter(step => step !== 'read')).deep.equals([
        ['tapOn', { css, timeout: 10000 }],
        ['inputText', { text: 'Bring bats', css }]
      ])
      expect(web.dom.window.document.querySelector('textarea')!.value).equals(
        'Bring bats'
      )
    })
  })

  describe('the Cancel footer', function () {
    /** A page whose last drawn Cancel is centred in its row, 48 high, in `color`. */
    function footer(color: string): FakeWeb {
      const web = fakeWeb(
        `<div id="row"><b role="button">Cancel</b><b id="cancel" role="button"><span style="color: ${color}">Cancel</span></b><b role="button">Cancel</b></div>`
      )
      draw(web, '#row', { x: 0, width: 400, height: 48 })
      draw(web, '#cancel', { x: 151, width: 100, height: 48 })
      return web
    }

    it('reads the last drawn Cancel', async function () {
      expect(await cancelGeometry(footer(CANCEL_RED))).deep.equals({
        delta: 1,
        color: CANCEL_RED,
        height: 48
      })
      const error = await thrown(cancelGeometry(fakeWeb('')))
      expect(String(error)).contains('No Cancel on screen')
    })

    it('expects blue beside a destructive action and red otherwise', async function () {
      await expectCancel(footer(CANCEL_RED), false)
      await expectCancel(footer(CANCEL_BLUE), true)
      const error = await thrown(expectCancel(footer(CANCEL_BLUE), false))
      expect(error.name).equals('AssertionError')
    })
  })

  it('api calls the API as the page, and answers the status and the JSON', async function () {
    const web = fakeWeb('')
    const sent: unknown[] = []
    ;(web.dom.window as any).fetch = async (route: string, init: unknown) => {
      sent.push([route, init])
      return {
        status: sent.length === 1 ? 201 : 204,
        text: async () => (sent.length === 1 ? '{"id":"team_1"}' : '')
      }
    }
    expect(await api(web, 'POST', '/teams', { name: 'Aces' })).deep.equals({
      status: 201,
      body: { id: 'team_1' }
    })
    expect(await api(web, 'DELETE', '/teams/team_1')).deep.equals({
      status: 204,
      body: null
    })
    expect(JSON.parse(JSON.stringify(sent))).deep.equals([
      [
        '/api/v1/teams',
        {
          method: 'POST',
          credentials: 'include',
          headers: { 'content-type': 'application/json' },
          body: '{"name":"Aces"}'
        }
      ],
      [
        '/api/v1/teams/team_1',
        { method: 'DELETE', credentials: 'include', headers: {} }
      ]
    ])
  })

  it('evaluates a function with its arguments, and an expression given as text', async function () {
    const web = fakeWeb('<p>1</p><p>2</p>')
    expect(
      await evaluate(
        web,
        (css: string, more: number) =>
          document.querySelectorAll(css).length + more,
        'p',
        3
      )
    ).equals(5)
    expect(
      await expression(
        web,
        '({ count: document.querySelectorAll("p").length })'
      )
    ).deep.equals({ count: 2 })
    expect(await expression(web, 'window.nothingHere')).equals(null)
  })

  it("reads the browser's cookies through Mason", async function () {
    const web = fakeWeb('')
    const held = [
      {
        name: 'session',
        value: 'placeholder',
        domain: 'stack.example.test',
        path: '/',
        httpOnly: true
      }
    ]
    const asked: unknown[] = []
    web.m.getCookies = async (step: unknown) => {
      asked.push(step)
      return { data: JSON.stringify(held) }
    }
    expect(await cookies(web)).deep.equals(held)
    expect(asked).deep.equals([{}])
  })

  it('reports a Mason step that fails under expression or cookies as the test breaking, not a failed check', async function () {
    const web = fakeWeb('')
    const refused = (): Error =>
      Object.assign(new Error('Execution context was destroyed'), {
        name: 'MasonError',
        code: 'COMMAND_FAILED'
      })
    web.m.evalBrowserScript = async () => {
      throw refused()
    }
    web.m.getCookies = async () => {
      throw refused()
    }
    const read = await thrown(expression(web, 'window.counters'))
    expect(read.message).equals('expression: Execution context was destroyed')
    expect(isAssertion(read)).equals(false)
    const held = await thrown(cookies(web))
    expect(held.message).equals('cookies: Execution context was destroyed')
    expect(isAssertion(held)).equals(false)
  })

  describe('opening a browser', function () {
    /** A context that records each browser it opens and each sign-in. */
    function context(): { ctx: HarnessContext; log: unknown[][] } {
      const log: unknown[][] = []
      let opened = 0
      const ctx = {
        stack: { origin: 'https://stack.example.test/' },
        fixture: async (world: string) => {
          log.push(['fixture', world])
          return { ids: { team: 'team_1' }, nonce: 'n1' }
        },
        browser: async (...args: unknown[]) => {
          const name = `browser${++opened}`
          log.push(['browser', ...args])
          return {
            m: {
              name,
              openLink: async (step: unknown) => {
                log.push([name, 'openLink', step])
              }
            }
          }
        },
        signIn: async (role: string, m: { name: string }) => {
          log.push([m.name, 'signIn', role])
        }
      }
      return { ctx: ctx as unknown as HarnessContext, log }
    }

    const link = 'https://stack.example.test/sign-in'

    it('asks for no touch at any width, and signs the role in on that browser', async function () {
      for (const size of [PHONE, DESKTOP]) {
        const { ctx, log } = context()
        const opened = await openSettings(ctx, { size })
        await openAs(ctx, opened, 'coach', size)
        expect(log).deep.equals([
          ['fixture', 'settings-league'],
          ['browser', size, {}],
          ['browser1', 'openLink', { link }],
          ['browser1', 'signIn', 'admin'],
          ['browser', size],
          ['browser2', 'openLink', { link }],
          ['browser2', 'signIn', 'coach']
        ])
        expect(opened.origin).equals('https://stack.example.test')
        expect(opened.ids).deep.equals({ team: 'team_1' })
      }
    })

    it('opens at phone width by default and passes the emulation asked for', async function () {
      const { ctx, log } = context()
      const world: any = { ids: {}, nonce: 'n2' }
      const opened = await openSettings(ctx, {
        world,
        role: 'player',
        emulation: { clock: EVENING_CLOCK }
      })
      await openAs(ctx, opened, 'coach')
      expect(log.filter(([name]) => name === 'fixture')).deep.equals([])
      expect(log.filter(([name]) => name === 'browser')).deep.equals([
        ['browser', PHONE, { clock: EVENING_CLOCK }],
        ['browser', PHONE]
      ])
      expect(log).deep.include(['browser1', 'signIn', 'player'])
      expect(opened.nonce).equals('n2')
    })
  })
})
