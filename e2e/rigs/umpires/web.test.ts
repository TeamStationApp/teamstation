import { expect } from 'chai'
import { JSDOM } from 'jsdom'
import { describe, it } from 'mocha'

import {
  address,
  allText,
  api,
  attribute,
  bodyText,
  checkedBoxes,
  chooseTime,
  contains,
  element,
  fill,
  fitsWidth,
  focus,
  inOrderOf,
  literal,
  present,
  reveal,
  saveSettled,
  script,
  tap,
  tapCss,
  textOf,
  umpireGolden
} from './web'

/**
 * A page and a maestro-d device over JSDOM, for the rig's mocha cases: the
 * page's functions and maestro-d's scripts run in the DOM, and every
 * maestro-d command is recorded.
 */
export interface FakeWeb {
  dom: JSDOM
  calls: Array<[string, unknown]>
  m: any
  page: any
}

export function fakeWeb(
  html: string,
  url = 'https://stack.example.test/umpires/lea_1'
): FakeWeb {
  const dom = new JSDOM(`<!doctype html><body>${html}</body>`, {
    url,
    runScripts: 'outside-only'
  })
  const win = dom.window as unknown as Record<string, any>
  Object.defineProperty(win.HTMLElement.prototype, 'innerText', {
    get(this: HTMLElement) {
      return this.textContent
    }
  })
  win.Response = Response
  Object.defineProperty(win.document, 'fonts', {
    value: { ready: Promise.resolve() }
  })
  const run = (fn: unknown, args: unknown[]): unknown =>
    win.eval(`(${String(fn)})`)(...args)
  const calls: Array<[string, unknown]> = []
  const record =
    (name: string) =>
    async (value: unknown): Promise<undefined> => {
      calls.push([name, value])
      return undefined
    }
  const m = {
    tapOn: record('tapOn'),
    inputText: async (value: { text: string; css?: string }) => {
      calls.push(['inputText', value])
      const input =
        value.css == null
          ? win.document.activeElement
          : win.document.querySelector(value.css)
      if (input != null) input.value = String(input.value) + value.text
    },
    openLink: record('openLink'),
    pressKey: record('pressKey'),
    evalBrowserScript: async (value: { script: string }) => {
      calls.push(['evalBrowserScript', value.script])
      return { data: await win.eval(`(async () => { ${value.script} })()`) }
    }
  }
  const page = {
    evaluate: async (fn: unknown, ...args: unknown[]) => await run(fn, args),
    waitForFunction: async (
      fn: unknown,
      _options: unknown,
      ...args: unknown[]
    ) => {
      if ((await run(fn, args)) !== true)
        throw new Error(`never true: ${String(fn)}`)
    },
    url: () => String(win.location.href)
  }
  return { dom, calls, m, page }
}

describe('the umpire web rig', function () {
  it('reads what the page shows', async function () {
    const web = fakeWeb(
      '<div id="a" data-x="1">Sign Up</div><div role="checkbox" aria-checked="true" aria-label="Select Ada Lee"></div><div role="checkbox" aria-checked="false" aria-label="Select Uma Lee"></div>',
      'https://stack.example.test/umpires/lea_1?days=5'
    )
    await contains(web, 'Sign Up')
    await element(web, '#a')
    await element(web, '#gone', true)
    expect(await present(web, '#a')).equals(true)
    expect(await present(web, '#gone')).equals(false)
    expect(await attribute(web, '#a', 'data-x')).equals('1')
    expect(await attribute(web, '#gone', 'data-x')).equals(null)
    expect(await textOf(web, '#a')).equals('Sign Up')
    expect(await textOf(web, '#gone')).equals(null)
    expect(await bodyText(web)).contains('Sign Up')
    expect(await allText(web)).contains('Sign Up')
    expect(address(web).searchParams.get('days')).equals('5')
    expect(await checkedBoxes(web)).deep.equals(['Select Ada Lee'])
    expect(await fitsWidth(web)).equals(true)
    let missed = false
    await contains(web, 'Confirm').catch(() => {
      missed = true
    })
    expect(missed).equals(true)
  })

  it('runs scripts through maestro-d and reads their answer', async function () {
    const web = fakeWeb('<input id="f">')
    expect(await script(web, 'return 1 + 1')).equals('2')
    expect(await script(web, 'document.title = "x"')).equals('')
    await focus(web, '#f')
    expect(web.dom.window.document.activeElement?.id).equals('f')
    web.dom.window.HTMLElement.prototype.scrollIntoView = function () {}
    await reveal(web, '#f')
    expect(literal('a"b')).equals('"a\\"b"')
  })

  it('taps by label, and the page’s own control over the sidebar’s', async function () {
    const plain = fakeWeb('<div role="button" aria-label="Save">Save</div>')
    await tap(plain, 'Save')
    expect(plain.calls.at(-1)).deep.equals([
      'tapOn',
      { text: 'Save', role: 'button', timeout: 15000 }
    ])
    await tapCss(plain, '#x')
    expect(plain.calls.at(-1)).deep.equals([
      'tapOn',
      { css: '#x', timeout: 15000 }
    ])
    const both = fakeWeb(
      '<nav data-testid="navigation-sidebar"><div role="tab" aria-label="Schedule">Schedule</div></nav><main><div id="own" role="tab">Schedule</div></main>'
    )
    const box: Pick<DOMRect, 'width'> = { width: 10 }
    both.dom.window.document.getElementById('own')!.getBoundingClientRect =
      () => box as DOMRect
    await tap(both, 'Schedule', 'tab')
    expect(both.calls.find(([name]) => name === 'tapOn')?.[1]).deep.equals({
      css: '[data-e2e-tap="page"]',
      timeout: 15000
    })
    expect(both.dom.window.document.querySelector('[data-e2e-tap]')).equals(
      null
    )
  })

  it('fills a field, emptying it first with its Clear button', async function () {
    const web = fakeWeb(
      '<div data-scene-role="top"><input aria-label="Type name" value="Old"></div>'
    )
    const input = web.dom.window.document.querySelector('input')!
    web.m.tapOn = async (value: unknown) => {
      web.calls.push(['tapOn', value])
      if ((value as { text?: string }).text === 'Clear Type name')
        input.value = ''
    }
    await fill(web, 'Type name', '1st')
    expect(input.value).equals('1st')
    expect(web.calls.map(([name]) => name)).deep.equals([
      'tapOn',
      'tapOn',
      'tapOn',
      'inputText'
    ])
    const empty = fakeWeb('<input aria-label="Level name">')
    await fill(empty, 'Level name', 'AA')
    expect(empty.dom.window.document.querySelector('input')!.value).equals('AA')
  })

  it('calls the API as the page, and reads its answer', async function () {
    const web = fakeWeb('')
    const sent: unknown[] = []
    const win = web.dom.window as unknown as Record<string, unknown>
    win.fetch = async (
      url: string,
      init: { method: string; body?: string }
    ) => {
      sent.push([url, init.method, init.body])
      const text =
        init.method === 'GET'
          ? '{"items":[1]}'
          : init.method === 'PUT'
            ? ''
            : 'oops'
      return { status: 200, text: async () => text }
    }
    expect(await api(web, 'GET', '/leagues/lea_1/umpire-settings')).deep.equals(
      { status: 200, body: { items: [1] } }
    )
    expect(await api(web, 'PUT', '/x', { sort: null })).deep.equals({
      status: 200,
      body: null
    })
    expect(await api(web, 'POST', '/y')).deep.equals({
      status: 200,
      body: 'oops'
    })
    expect(sent[1]).deep.equals(['/api/v1/x', 'PUT', '{"sort":null}'])
  })

  it('waits for Save to settle, and knows an order', async function () {
    await saveSettled(
      fakeWeb(
        '<div aria-label="Save" aria-disabled="true" aria-busy="false"></div>'
      )
    )
    expect(inOrderOf(['b', 'd'], ['a', 'b', 'c', 'd'])).equals(true)
    expect(inOrderOf(['d', 'b'], ['a', 'b', 'c', 'd'])).equals(false)
    expect(inOrderOf(['x'], ['a'])).equals(false)
  })

  it('picks a time on the 12-hour picker', async function () {
    const web = fakeWeb('')
    await chooseTime(web, 'Start time', '18:05')
    await chooseTime(web, 'End time', '00:30')
    expect(
      web.calls
        .filter(([name]) => name === 'tapOn')
        .map(([, value]) => (value as { text: string }).text)
    ).deep.equals([
      'Start time',
      'Hour 06',
      'Minute 05',
      'Period PM',
      'Use time',
      'End time',
      'Hour 12',
      'Minute 30',
      'Period AM',
      'Use time'
    ])
  })

  it("masks every drawn emblem after the golden's own masks", function () {
    const ticker = { css: '[data-testid="ticker-text"]' }
    const emblems = { css: '[data-testid="emblem"]', every: true }
    expect(umpireGolden()).deep.equals({ mask: [emblems] })
    expect(umpireGolden(ticker)).deep.equals({ mask: [ticker, emblems] })
  })
})
