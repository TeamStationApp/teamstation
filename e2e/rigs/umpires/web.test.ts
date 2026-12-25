import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { JSDOM } from 'jsdom'
import { describe, it } from 'mocha'

import { masonPage } from '../../core/masonPage'
import { pageGap } from '../../core/meshSession'
import { networkLog } from '../../core/networkLog'
import { BlockedError } from '../../core/result'
import type { WebSession } from '../../core/spec'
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
  evaluate,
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
  umpireGolden,
  until
} from './web'

/**
 * A Mason browser over JSDOM, for the rig's mocha cases: every Mason step
 * is recorded, `evalBrowserScript` runs its script in the DOM, and `web` is
 * masonPage over that device, on a clock that moves only when a wait sleeps
 * (`clock.now`). It has no puppeteer page, so a rig that read one would
 * throw.
 */
export interface FakeWeb {
  dom: JSDOM
  calls: Array<[string, unknown]>
  m: any
  web: ReturnType<typeof masonPage>
  clock: { now: number }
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
    uploadFile: record('uploadFile'),
    // Writes FAKE_PNG where it is told to, and answers it.
    takeScreenshot: async (value: { path?: string } = {}) => {
      calls.push(['takeScreenshot', value])
      if (value.path != null) writeFileSync(value.path, FAKE_PNG)
      return { data: FAKE_PNG.toString('base64') }
    },
    evalBrowserScript: async (value: { script: string }) => {
      calls.push(['evalBrowserScript', value.script])
      return { data: await win.eval(`(async () => { ${value.script} })()`) }
    }
  }
  const clock = { now: 0 }
  const web = masonPage(m, {
    now: () => clock.now,
    sleep: async (ms: number) => {
      clock.now += ms
    }
  })
  return { dom, calls, m, web, clock }
}

/** The PNG `fakeWeb`'s `takeScreenshot` answers: one transparent pixel. */
export const FAKE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64'
)

/**
 * `web`, with each function sent to the page called here, in Node, on the
 * same DOM instead of from its source: a mistake in one throws where it is
 * written, and coverage counts its lines. While it runs, the page's globals
 * (`window`, `innerWidth`, `innerHeight`, `location`, `getComputedStyle`,
 * `document`) are the JSDOM window's. A wait takes one poll: it answers the
 * first truthy value the function returns, as `masonPage`'s `waitFor` waits
 * until it answers truthy, and throws `not yet` on a falsy one.
 */
export function here(web: FakeWeb): FakeWeb {
  const run = async (
    fn: (...args: any[]) => any,
    args: unknown[]
  ): Promise<any> => {
    const win = web.dom.window
    const page: Record<string, unknown> = {
      window: win,
      innerWidth: win.innerWidth,
      innerHeight: win.innerHeight,
      location: win.location,
      getComputedStyle: win.getComputedStyle.bind(win),
      document: win.document
    }
    const saved = Object.keys(page).map(
      name => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const
    )
    for (const [name, value] of Object.entries(page))
      Object.defineProperty(globalThis, name, { value, configurable: true })
    try {
      return await fn(...args)
    } finally {
      for (const [name, before] of saved)
        if (before === undefined) Reflect.deleteProperty(globalThis, name)
        else Object.defineProperty(globalThis, name, before)
    }
  }
  return {
    ...web,
    web: {
      ...web.web,
      // Its specs send functions only: a string expression is masonPage's own case.
      evaluate: (async (fn: (...args: any[]) => any, ...args: unknown[]) =>
        await run(fn, args)) as FakeWeb['web']['evaluate'],
      waitFor: async (fn, _options, ...args) => {
        const value = await run(fn, args)
        const truthy = Boolean(value)
        if (!truthy) throw new Error('not yet')
        return value
      }
    }
  }
}

/** A `fakeWeb` as a mesh browser's session. */
export type MeshSession = FakeWeb & WebSession

/**
 * `web` as the session `harness.ts` builds for a mesh browser: its `page`
 * getter throws `BlockedError(pageGap(…))`, and its `resize` gives the page
 * the size. `resize` and `close` are recorded as calls.
 */
export function meshSession(
  web: FakeWeb,
  specId = 'app-shell/fake/spec'
): MeshSession {
  return {
    ...web,
    network: networkLog(web.m, { bodies: true }),
    get page(): WebSession['page'] {
      throw new BlockedError(pageGap(specId))
    },
    deviceClass: 'mesh-chromium',
    resize: async size => {
      web.calls.push(['resize', size])
      const page = web.dom.window as any
      page.innerWidth = size.width
      page.innerHeight = size.height
    },
    close: async () => {
      web.calls.push(['close', undefined])
    }
  }
}

/** How many `evalBrowserScript` calls `web` has recorded. */
function scripts(web: FakeWeb): number {
  return web.calls.filter(([name]) => name === 'evalBrowserScript').length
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
    expect((await address(web)).searchParams.get('days')).equals('5')
    expect(await checkedBoxes(web)).deep.equals(['Select Ada Lee'])
    expect(await fitsWidth(web)).equals(true)
    let missed = false
    await contains(web, 'Confirm').catch(() => {
      missed = true
    })
    expect(missed).equals(true)
  })

  it('reads the page only through evalBrowserScript, and has no puppeteer page', async function () {
    const web = fakeWeb(
      '<div id="a" data-x="1">Sign Up</div><div role="checkbox" aria-checked="true" aria-label="Select Ada Lee"></div>'
    )
    expect(web).not.to.have.property('page')
    const reads: Array<() => Promise<unknown>> = [
      async () => await present(web, '#a'),
      async () => await attribute(web, '#a', 'data-x'),
      async () => await textOf(web, '#a'),
      async () => await bodyText(web),
      async () => await allText(web),
      async () => await checkedBoxes(web),
      async () => await fitsWidth(web)
    ]
    for (const [i, read] of reads.entries()) {
      await read()
      expect(scripts(web)).equals(i + 1)
    }
    expect(web.calls.every(([name]) => name === 'evalBrowserScript')).equals(
      true
    )
  })

  it('waits by polling evalBrowserScript every 250 ms, at most 81 calls in 20 s', async function () {
    const held = fakeWeb('<div id="a">Sign Up</div>')
    await contains(held, 'Sign Up')
    expect(scripts(held)).equals(1)
    await element(held, '#a')
    expect(scripts(held)).equals(2)
    expect(held.clock.now).equals(0)

    const later = fakeWeb('<div id="a"></div>')
    const doc = later.dom.window.document
    const shows = later.m.evalBrowserScript
    later.m.evalBrowserScript = async (value: { script: string }) => {
      if (later.clock.now >= 1000) doc.getElementById('a')!.textContent = 'Go'
      return await shows(value)
    }
    await until(
      later,
      (css: string) => document.querySelector(css)!.textContent === 'Go',
      '#a'
    )
    expect(later.clock.now).equals(1000)
    expect(scripts(later)).equals(1 + 1000 / 250)

    const shown = (css: string): boolean => document.querySelector(css) !== null
    const waits: Array<[string, (web: FakeWeb) => Promise<void>]> = [
      [
        'contains',
        async web => {
          await contains(web, 'Confirm')
        }
      ],
      [
        'until',
        async web => {
          await until(web, shown, '#b')
        }
      ],
      [
        'element',
        async web => {
          await element(web, '#b')
        }
      ]
    ]
    for (const [name, wait] of waits) {
      const web = fakeWeb('<div id="a"></div>')
      let error: unknown
      await wait(web).catch((caught: unknown) => {
        error = caught
      })
      expect(String(error), name)
        .contains('web.waitFor: ')
        .and.contains('was not true within 20000 ms')
      expect(scripts(web), name).at.most(1 + Math.ceil(20000 / 250))
      expect(web.clock.now, name).equals(20000)
    }
    const own = fakeWeb('')
    let error: unknown
    await contains(own, 'Confirm', 1000).catch((caught: unknown) => {
      error = caught
    })
    expect(String(error)).contains('was not true within 1000 ms')
    expect(scripts(own)).equals(1 + 1000 / 250)
  })

  it('reads the address, and evaluates a function with its arguments', async function () {
    const web = fakeWeb(
      '<p>x</p>',
      'https://stack.example.test/umpires/lea_1?sort=-date'
    )
    const url = await address(web)
    expect(url).instanceOf(URL)
    expect(url.pathname).equals('/umpires/lea_1')
    expect(url.searchParams.get('sort')).equals('-date')
    expect(web.calls.at(-1)?.[0]).equals('evalBrowserScript')
    expect(String(web.calls.at(-1)?.[1])).contains('location.href')
    expect(
      await evaluate(
        web,
        (css: string, n: number) => document.querySelectorAll(css).length + n,
        'p',
        2
      )
    ).equals(3)
    expect(scripts(web)).equals(2)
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
      'evalBrowserScript',
      'tapOn',
      'evalBrowserScript',
      'tapOn',
      'evalBrowserScript',
      'tapOn',
      'inputText',
      'evalBrowserScript'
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

  it("masks every drawn emblem and hero card's slug after the golden's own masks", function () {
    const ticker = { css: '[data-testid="ticker-text"]' }
    const emblems = { css: '[data-testid="emblem"]', every: true }
    const slugs = { css: '[data-testid="hero-slug"]', every: true }
    expect(umpireGolden()).deep.equals({ mask: [emblems, slugs] })
    expect(umpireGolden(ticker)).deep.equals({
      mask: [ticker, emblems, slugs]
    })
  })
})

describe('the shared web test helpers', function () {
  it('records uploadFile and takeScreenshot, which writes and answers a fixed PNG', async function () {
    const web = fakeWeb('')
    await web.m.uploadFile({ css: 'input[type="file"]', path: '/x.webp' })
    const path = join(mkdtempSync(join(tmpdir(), 'fake-web-')), 'held.png')
    const shot = await web.m.takeScreenshot({ path })
    expect(readFileSync(path).equals(FAKE_PNG)).equals(true)
    expect(Buffer.from(shot.data, 'base64').equals(FAKE_PNG)).equals(true)
    expect(web.calls).deep.equals([
      ['uploadFile', { css: 'input[type="file"]', path: '/x.webp' }],
      ['takeScreenshot', { path }]
    ])
  })

  it("here runs a page function in Node over the page's globals, and waits answer the first truthy value", async function () {
    const web = here(
      fakeWeb('<b>Hi</b>', 'https://stack.example.test/teams/t_1')
    )
    expect(
      await web.web.evaluate(() => ({
        path: location.pathname,
        same: window.document === document,
        width: innerWidth > 0 && innerHeight > 0,
        display: getComputedStyle(document.body).display
      }))
    ).deep.equals({
      path: '/teams/t_1',
      same: true,
      width: true,
      display: 'block'
    })
    expect(
      await web.web.waitFor(
        (css: string) => (document.querySelector(css) === null ? '' : 'label'),
        { timeout: 1000 },
        'b'
      )
    ).equals('label')
    const error = await web.web
      .waitFor(() => 0, { timeout: 1000 })
      .catch((caught: unknown) => caught)
    expect(String(error)).contains('not yet')
    expect(Object.getOwnPropertyDescriptor(globalThis, 'location')).equals(
      undefined
    )
  })

  it('meshSession blocks its page and takes a resize, as a mesh browser does', async function () {
    const session = meshSession(fakeWeb('<b>Hi</b>'), 'app-shell/x/y')
    expect(() => session.page).to.throw(BlockedError, 'app-shell/x/y')
    expect(() => session.page).to.throw(pageGap('app-shell/x/y'))
    await session.resize({ width: 390, height: 844 })
    expect(session.calls.at(-1)).deep.equals([
      'resize',
      { width: 390, height: 844 }
    ])
    expect(
      await session.web.evaluate(() => [innerWidth, innerHeight])
    ).deep.equals([390, 844])
    expect(await session.web.evaluate(() => document.body.textContent)).equals(
      'Hi'
    )
    await session.close()
    expect(session.calls.at(-1)).deep.equals(['close', undefined])
  })
})
