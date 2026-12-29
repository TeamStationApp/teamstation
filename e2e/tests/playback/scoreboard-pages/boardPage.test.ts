import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { HarnessContext } from '../../../core/spec'
import {
  fakeWeb,
  here,
  type MeshSession,
  meshSession
} from '../../../rigs/umpires/web.test'
import {
  anonymousSession,
  boardShows,
  drawn,
  longPress,
  notFoundShown,
  onGrounds,
  openPath,
  pressTimed,
  shot,
  tap
} from './boardPage'

const BOARD = `<div data-scoreboard="board" data-drawn="true">
  <span data-scoreboard="awayTeam">Seattle</span><span data-scoreboard="awayScore">2</span>
  <span data-scoreboard="homeTeam">Oakland</span><span data-scoreboard="homeScore">3</span>
  <span data-scoreboard="count">2-1</span>
  <i data-scoreboard="out" data-lit="true"></i><i data-scoreboard="out" data-lit="false"></i>
  <i data-scoreboard="base1" data-lit="true"></i><i data-scoreboard="base2" data-lit="false"></i>
  <i data-scoreboard="base3" data-lit="true"></i>
</div>`

/**
 * A mesh browser's session on `html`, whose puppeteer `page` throws. Every
 * element is drawn at 30,100 and is 90 by 40, and a tap on a point clicks
 * the first button. With `ahead`, its page runs as sent, on a clock that many
 * ms ahead of this machine's.
 */
function session(
  html: string,
  ahead?: number
): MeshSession & { taps: unknown[] } {
  const web = fakeWeb(html)
  const win = web.dom.window as unknown as Record<string, any>
  win.HTMLElement.prototype.checkVisibility = () => true
  win.HTMLElement.prototype.scrollIntoView = () => undefined
  win.HTMLElement.prototype.getBoundingClientRect = () => ({
    x: 30,
    y: 100,
    left: 30,
    top: 100,
    right: 120,
    bottom: 140,
    width: 90,
    height: 40
  })
  win.document.elementFromPoint = () => win.document.querySelector('button')
  const taps: unknown[] = []
  web.m.tapOnPoint = async (value: unknown) => {
    taps.push(value)
    win.document.querySelector('button')?.click()
  }
  web.m.openBrowser = async (value: unknown) => {
    web.calls.push(['openBrowser', value])
  }
  if (ahead !== undefined) win.Date.now = () => Date.now() + ahead
  return Object.assign(meshSession(ahead === undefined ? here(web) : web), {
    taps
  })
}

const UNDO = '<button aria-label="Undo">Undo</button>'

async function failure(act: () => Promise<unknown>): Promise<string> {
  try {
    await act()
  } catch (error) {
    return String(error)
  }
  return 'it did not fail'
}

describe('scoreboard boardPage', function () {
  it('reads what the board shows, and nothing from a page without one', async function () {
    expect(await drawn(session(BOARD).web)).deep.equals({
      drawn: true,
      away: 'Seattle',
      home: 'Oakland',
      awayScore: '2',
      homeScore: '3',
      count: '2-1',
      outs: 1,
      bases: [true, false, true]
    })
    expect(await drawn(session('').web)).equals(undefined)
  })

  it('waits for the board asked for, and names it when it never comes', async function () {
    const { web } = session(BOARD)
    const board = await boardShows(web, 'one out', one => one.outs === 1)
    expect(board.count).equals('2-1')
    expect(
      await failure(
        async () => await boardShows(web, 'two outs', one => one.outs === 2, 30)
      )
    ).contains('timed out: two outs')
  })

  it('knows the branded 404 by its message, its logo and its sign-up link', async function () {
    const whole = `<p>This scoreboard isn't live</p><i aria-label="TeamStation"></i><a href="/sign-in">Sign up for TeamStation</a>`
    expect(await notFoundShown(session(whole).web)).equals(true)
    expect(
      await notFoundShown(session(whole.replace('/sign-in', '/teams')).web)
    ).equals(false)
    expect(await notFoundShown(session(BOARD).web)).equals(false)
  })

  it('opens a page and answers what reads it, with no puppeteer page', async function () {
    const opened = session(BOARD)
    const asked: unknown[] = []
    const ctx = {
      stack: { origin: 'https://stack.example.test' },
      browser: async (...args: unknown[]) => {
        asked.push(args)
        return opened
      },
      artifact: () => undefined
    } as unknown as HarnessContext
    expect(await anonymousSession(ctx)).equals(opened)
    expect(asked).deep.equals([
      [{ width: 1280, height: 720 }, { observeNetwork: false }]
    ])
    expect(await openPath(ctx, opened, '/scoreboard-sample')).equals(opened.web)
    await shot(ctx, opened, 'sample')
    expect(opened.calls).deep.equals([
      ['openBrowser', { url: 'https://stack.example.test/scoreboard-sample' }],
      ['takeScreenshot', { path: undefined }]
    ])
  })

  it('presses the middle of a control, and fails on one that never shows', async function () {
    const page = session(UNDO)
    await tap(page, 'Undo')
    expect(page.taps).deep.equals([{ point: '75,120' }])
    expect(
      await failure(async () => {
        await tap(page, 'Redo')
      })
    ).contains('not yet')
    expect(page.taps).length(1)
  })

  for (const ahead of [undefined, 5000, -5000])
    it(`says when a press reached a page whose clock is ${ahead ?? 0} ms ahead, by this machine’s`, async function () {
      const page = session(UNDO, ahead)
      const before = Date.now()
      const at = await pressTimed(page, 'Undo')
      // The page's clock is read to within a few ms.
      expect(at).within(before - 50, Date.now() + 50)
    })

  it('captures the page over two grounds, and puts its own background back', async function () {
    const page = session('')
    const html = page.dom.window.document.documentElement
    // The app's own, set by itself: JSDOM draws no colour set over a shorthand.
    html.style.backgroundColor = 'transparent'
    const own = html.style.backgroundColor
    const grounds: string[] = []
    let fails = false
    Object.assign(page.m, {
      screenshot: async () => {
        if (fails) throw new Error('no picture')
        grounds.push(html.style.backgroundColor)
        return Buffer.from(grounds.length === 1 ? 'black' : 'white')
      }
    })
    const frame = Object.getOwnPropertyDescriptor(
      globalThis,
      'requestAnimationFrame'
    )
    Object.defineProperty(globalThis, 'requestAnimationFrame', {
      value: (run: () => void) => setTimeout(run, 0),
      configurable: true
    })
    try {
      const { black, white } = await onGrounds(page)
      expect([String(black), String(white)]).deep.equals(['black', 'white'])
      expect(grounds).deep.equals(['rgb(0, 0, 0)', 'rgb(255, 255, 255)'])
      expect(own).equals('transparent')
      expect(html.style.backgroundColor).equals(own)

      fails = true
      expect(await failure(async () => await onGrounds(page))).contains(
        'no picture'
      )
      expect(html.style.backgroundColor, 'after a failure').equals(own)
    } finally {
      if (frame === undefined)
        Reflect.deleteProperty(globalThis, 'requestAnimationFrame')
      else Object.defineProperty(globalThis, 'requestAnimationFrame', frame)
    }
  })

  it('holds a long press on a control in the point form the device driver acts on', async function () {
    const page = session(UNDO)
    await longPress(page, 'Undo')
    expect(page.taps).deep.equals([
      { point: '60,120', longPress: true, duration: 800 }
    ])
    expect(
      await failure(async () => {
        await longPress(page, 'Redo')
      })
    ).contains('not yet')
  })
})
