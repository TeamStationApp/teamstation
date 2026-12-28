import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import { isWaitTimeout } from '../../core/masonPage'
import { BlockedError } from '../../core/result'
import {
  FAKE_PNG,
  type FakeWeb,
  fakeWeb,
  here,
  meshSession
} from '../umpires/web.test'
import {
  bodyText,
  contains,
  fill,
  gateNow,
  labeled,
  measure,
  navigationWindow,
  pathOf,
  PHONE,
  settle,
  tapCss,
  tapText,
  tapTopCss
} from './stackWeb'

/** What `run` throws, or undefined when it does not. */
async function thrown(run: Promise<unknown>): Promise<any> {
  return await run.then(
    () => undefined,
    (error: unknown) => error
  )
}

/** The steps `web` was sent, its page reads left out. */
function steps(web: FakeWeb): Array<[string, unknown]> {
  return web.calls.filter(([name]) => name !== 'evalBrowserScript')
}

/** A context whose files go to a directory of its own. */
function fakeCtx(parts: Record<string, unknown> = {}): any {
  const dir = mkdtempSync(join(tmpdir(), 'stack-web-'))
  return { artifact: (name: string) => join(dir, name), ...parts }
}

describe('the navigation specs’ browser window', function () {
  it('reads the page through web', async function () {
    const web = fakeWeb(
      '<b aria-label="Back">Your Home</b>',
      'https://stack.example.test/teams/t_1?tab=team'
    )
    for (const read of [web, here(web)]) {
      await contains(read, 'Your Home')
      expect(await pathOf(read)).equals('/teams/t_1?tab=team')
      expect(await bodyText(read)).equals('Your Home')
      expect(await labeled(read, 'Back')).equals(true)
      expect(await labeled(read, 'Forward')).equals(false)
    }
    expect(steps(web)).deep.equals([])
  })

  it('contains runs out as a failed check on a page that answers', async function () {
    const web = fakeWeb('<b>Your Home</b>')
    const error = await thrown(contains(web, 'Schedule'))
    expect(isWaitTimeout(error)).equals(true)
    expect(error.lastError).equals(undefined)
    expect(web.clock.now).equals(30000)
  })

  describe('settle', function () {
    it('waits for the text, then until no scene or page is sliding', async function () {
      const web = fakeWeb('<div data-scene-role="incoming">Hawks</div>')
      const scene = web.dom.window.document.querySelector('div')!
      const answer = web.m.evalBrowserScript
      web.m.evalBrowserScript = async (step: { script: string }) => {
        if (web.clock.now >= 200) scene.dataset.sceneRole = 'top'
        return await answer(step)
      }
      await settle(web, 'Hawks')
      expect(web.clock.now).equals(200)
      expect(steps(web), 'it only reads the page').deep.equals([])
      await settle(here(web), 'Hawks')
    })

    it('runs out while a scene never lands', async function () {
      const web = fakeWeb('<div data-page-role="outgoing">Hawks</div>')
      const error = await thrown(settle(web, 'Hawks'))
      expect(isWaitTimeout(error)).equals(true)
      expect(web.clock.now).equals(10000)
    })
  })

  it('taps a selector once it is there, and a name by its role', async function () {
    const web = fakeWeb('<i id="a"></i>')
    await tapCss(web, '#a')
    await tapText(web, 'Score')
    await tapText(web, 'Past', 'tab')
    expect(steps(web)).deep.equals([
      ['tapOn', { css: '#a', timeout: 15000 }],
      ['tapOn', { text: 'Score', role: 'button', timeout: 15000 }],
      ['tapOn', { text: 'Past', role: 'tab', timeout: 15000 }]
    ])
  })

  describe('tapTopCss', function () {
    /** `reachable` is the element any point lands on. */
    function covered(html: string, reachable: string): FakeWeb {
      const web = fakeWeb(html)
      const { window } = web.dom
      window.HTMLElement.prototype.scrollIntoView = function () {}
      window.document.elementFromPoint = () =>
        window.document.querySelector(reachable)
      return web
    }

    it('marks the top scene’s reachable match, taps it and clears the mark', async function () {
      for (const local of [false, true]) {
        const web = covered(
          '<div data-scene-role="covered"><b class="row" id="under"></b></div><div data-scene-role="top"><b class="row" id="first"></b><b class="row" id="second"><i id="hit"></i></b></div>',
          '#hit'
        )
        const { document } = web.dom.window
        let tapped: string | undefined
        web.m.tapOn = async (value: { css: string }) => {
          web.calls.push(['tapOn', value])
          tapped = document.querySelector(value.css)?.id
        }
        await tapTopCss(local ? here(web) : web, '.row')
        expect(tapped).equals('second')
        expect(steps(web)).deep.equals([
          ['tapOn', { css: '[data-e2e-tap="here"]', timeout: 15000 }]
        ])
        expect(document.querySelector('[data-e2e-tap]')).equals(null)
      }
    })

    it('taps the selector itself when no match is reachable', async function () {
      const web = covered('<b class="row"></b><i id="over"></i>', '#over')
      await tapTopCss(web, '.row')
      expect(steps(web)).deep.equals([
        ['tapOn', { css: '.row', timeout: 15000 }]
      ])
    })
  })

  describe('fill', function () {
    const bare = '[aria-label="Search"]:is(input, textarea)'
    const top = `[data-scene-role="top"] ${bare}`

    it('types into the top screen’s field and waits for its value', async function () {
      for (const local of [false, true]) {
        const web = fakeWeb(
          '<input aria-label="Search" id="under"><div data-scene-role="top"><input aria-label="Search" id="top"></div>'
        )
        await fill(local ? here(web) : web, 'Search', 'Hawks')
        expect(steps(web)).deep.equals([
          ['tapOn', { css: top, timeout: 10000 }],
          ['inputText', { text: 'Hawks', css: top }]
        ])
        const field = (id: string): string =>
          (web.dom.window.document.getElementById(id) as HTMLInputElement).value
        expect(field('top')).equals('Hawks')
        expect(field('under')).equals('')
      }
    })

    it('takes the only field when the top screen has none', async function () {
      const web = fakeWeb('<input aria-label="Search">')
      await fill(web, 'Search', 'Hawks')
      expect(steps(web)[0]).deep.equals([
        'tapOn',
        { css: bare, timeout: 10000 }
      ])
      expect(web.clock.now, 'after the top screen’s wait').equals(10000)
    })

    it('throws a read that broke, rather than taking the other field', async function () {
      const web = fakeWeb('<input aria-label="Search">')
      web.m.evalBrowserScript = async () => {
        throw new Error('the page is gone')
      }
      const error = await thrown(fill(web, 'Search', 'Hawks'))
      expect(isWaitTimeout(error)).equals(true)
      expect(String(error.lastError)).contains('the page is gone')
      expect(steps(web)).deep.equals([])
    })
  })

  describe('measure', function () {
    const SAMPLES = [
      { t: 1, key: 'a:player:1', role: 'incoming', x: 200, y: 0 }
    ]

    /** A page with the gate's globals; `move` is the action that starts a move, holding it when `holds`. */
    function gated(holds: boolean): {
      web: FakeWeb
      win: any
      move: () => Promise<void>
    } {
      const web = fakeWeb('<b>Player</b>')
      const win = web.dom.window as any
      win.__hold = false
      win.__release = () => {
        win.__hold = false
        win.released = true
      }
      const move = async (): Promise<void> => {
        win.sampled = win.__sample
        win.__samples = SAMPLES
        win.__hold = holds
      }
      return { web, win, move }
    }

    it('holds the move half way, takes its still, checks it and lets it go', async function () {
      for (const local of [false, true]) {
        const { web, win, move } = gated(true)
        const ctx = fakeCtx()
        const read = local ? here(web) : web
        let checked: unknown
        const samples = await measure(ctx, read, 'W1', '[data-scene]', move, {
          log: 'samples.log',
          screenshot: 'held.png',
          check: async held => {
            checked = held
            expect(win.__hold, 'checked while held').equals(true)
            return 'nav on top=true'
          }
        })
        expect(samples).deep.equals(SAMPLES)
        expect(checked).equals(read)
        expect(win.sampled).equals('[data-scene]')
        expect(win.released).equals(true)
        expect(win.__sample).equals(null)
        expect(steps(web)).deep.equals([
          ['takeScreenshot', { path: ctx.artifact('held.png') }]
        ])
        expect(readFileSync(ctx.artifact('held.png')).equals(FAKE_PNG)).equals(
          true
        )
        expect(readFileSync(ctx.artifact('samples.log'), 'utf8')).equals(
          'W1: held=true nav on top=true\n  t=1 incoming a:player:1 x=200 y=0\n'
        )
      }
    })

    it('fails a held check that saw something wrong', async function () {
      const { web, move } = gated(true)
      const error = await thrown(
        measure(fakeCtx(), web, 'W1', '[data-scene]', move, {
          log: 'samples.log',
          check: async () => 'nav on top=false'
        })
      )
      expect(error.name).equals('AssertionError')
      expect(error.message).equals('W1: nav on top=false')
    })

    it('fails a move that never reached half way, taking no still', async function () {
      const { web, win, move } = gated(false)
      const error = await thrown(
        measure(fakeCtx(), web, 'W1', '[data-scene]', move, {
          log: 'samples.log',
          screenshot: 'held.png'
        })
      )
      expect(error.name).equals('AssertionError')
      expect(error.message).equals('W1: never reached half way')
      expect(web.clock.now).equals(5000)
      expect(win.released).equals(true)
      expect(steps(web)).deep.equals([])
    })
  })

  describe('navigationWindow', function () {
    /** A context whose browser is `session`, recording what it was asked for. */
    function windowCtx(session: unknown): { ctx: any; asked: unknown[] } {
      const asked: unknown[] = []
      const ctx = fakeCtx({
        browser: async (size: unknown, emulation: unknown) => {
          asked.push(size, emulation)
          return session
        },
        signIn: async (role: string) => {
          asked.push(role)
        },
        stack: {
          origin: 'https://stack.example.test/',
          control: { rateLimits: async () => undefined }
        }
      })
      return { ctx, asked }
    }

    it('signs in in a phone-sized touch window', async function () {
      const session = meshSession(fakeWeb(''))
      const { ctx, asked } = windowCtx(session)
      expect(await navigationWindow(ctx, 'reader')).equals(session)
      expect(asked).deep.equals([PHONE, { touch: PHONE }, 'reader'])
      expect(session.calls).deep.equals([
        ['openLink', { link: 'https://stack.example.test/' }]
      ])
    })

    /** Gives a fake session Mason's emulation: what it was asked for, and a page that wants reduced motion until told not to. */
    const emulating = (
      session: Pick<FakeWeb, 'm' | 'dom'>,
      takes = true
    ): unknown[] => {
      const set: unknown[] = []
      let reduced = true
      const win = session.dom.window as unknown as Record<string, any>
      win.matchMedia = (query: string) => ({
        matches: query.includes('no-preference') ? !reduced : reduced
      })
      Object.assign(session.m, {
        setDeviceEmulation: async (value: unknown) => {
          set.push(value)
          if (takes) reduced = false
        }
      })
      return set
    }
    const FULL_MOTION = {
      mediaFeatures: { 'prefers-reduced-motion': 'no-preference' }
    }

    it('with the gate, asks the browser for full motion before the first page', async function () {
      const session = meshSession(fakeWeb(''))
      const set = emulating(session)
      const { ctx, asked } = windowCtx(session)
      await navigationWindow(ctx, 'reader', { gate: true })
      expect(asked[1]).to.have.keys('touch', 'beforeLoad')
      expect(set).deep.equals([FULL_MOTION])
      expect(session.calls.map(([name]) => name)).deep.equals([
        'evalBrowserScript',
        'openLink'
      ])
    })

    it('with the gate, is Blocked and closes the window when the browser still wants reduced motion', async function () {
      const session = meshSession(fakeWeb(''))
      emulating(session, false)
      const { ctx } = windowCtx(session)
      const error = await thrown(
        navigationWindow(ctx, 'reader', { gate: true })
      )
      expect(error).instanceOf(BlockedError)
      expect(error.message).equals(
        'mason-gap:browser-emulation: setDeviceEmulation did not set (prefers-reduced-motion: no-preference)'
      )
      expect(session.calls.at(-1)).deep.equals(['close', undefined])
    })

    it('gates an open page once the browser wants full motion', async function () {
      const session = meshSession(fakeWeb(''))
      const set = emulating(session)
      const win = session.dom.window as unknown as Record<string, any>
      win.requestAnimationFrame = () => 0
      await gateNow(session)
      expect(set).deep.equals([FULL_MOTION])
      expect(typeof win.__release).equals('function')
    })
  })
})
