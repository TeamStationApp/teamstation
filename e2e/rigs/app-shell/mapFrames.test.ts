import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'
import { PNG } from 'pngjs'

import { TeamStationClient } from '../../../src/common/api'
import { FRAME_SCRIPT_GAP } from '../../core/masonGap'
import { isWaitTimeout } from '../../core/masonPage'
import { BlockedError } from '../../core/result'
import type { HarnessContext, WebSession } from '../../core/spec'
import type { Rect } from '../streaming/surfaces/regions'
import { type FakeWeb, fakeWeb, here, meshSession } from '../umpires/web.test'
import {
  APP_PANEL,
  boxOf,
  drawnMap,
  mapFramesByScene,
  mapIn,
  mapPageRequests,
  type MapRun,
  MARK,
  markMapFrame,
  openMaps,
  pin,
  PIN_MAP,
  retryPoint,
  scenesRest,
  scrollMapToMiddle,
  scrollToMiddle,
  tapInMapFrame,
  waitForAppPanel,
  waitText,
  watchMapFrames
} from './mapFrames'

/** A run whose browser is `session`: what the frame and page helpers use of one. */
const runOf = (session: WebSession): MapRun =>
  ({ session, m: session.m }) as unknown as MapRun

/** A run on a mesh browser over `web`. */
const meshRun = (web: FakeWeb): MapRun => runOf(meshSession(web))

/** A session whose puppeteer page shows one map frame, which answers `answers` in turn. */
const framedSession = (m: unknown, answers: unknown[]): WebSession => {
  const frame = {
    url: () => 'http://stack.test/mapFrame.html',
    frameElement: async () => ({
      evaluate: async () => true,
      boundingBox: async () => ({ x: 10, y: 200, width: 390, height: 300 })
    }),
    evaluate: async () => answers.shift()
  }
  return { page: { frames: () => [frame] }, m } as unknown as WebSession
}

const caught = async (work: Promise<unknown>): Promise<unknown> => {
  try {
    await work
  } catch (error) {
    return error
  }
  return undefined
}

describe('mapFrames', function () {
  it('taps an element inside the map frame at its point on the screen', async function () {
    const taps: unknown[] = []
    const m = {
      tapOnPoint: async (args: unknown) => {
        taps.push(args)
      }
    }
    await tapInMapFrame(
      runOf(framedSession(m, [{ x: 40.4, y: 60.6 }])),
      '[data-google-maps-stub] [data-lat]'
    )
    expect(taps).deep.equals([{ point: '50,261' }])
  })

  it('reads the stub’s pin inside the map frame, once it is drawn', async function () {
    const drawn = { lat: 40, lng: -75, draggable: true }
    expect(
      await pin(runOf(framedSession({}, ['true', JSON.stringify(drawn)])))
    ).deep.equals(drawn)
  })

  it('is Blocked on mason#118 for what is in the frame on a mesh browser', async function () {
    const web = fakeWeb('<iframe src="/mapFrame.html"></iframe>')
    for (const read of [
      async () => await pin(meshRun(web)),
      async () => {
        await tapInMapFrame(meshRun(web), '#retry')
      }
    ]) {
      const error = await caught(read())
      expect(error).instanceOf(BlockedError)
      expect((error as Error).message).equals(FRAME_SCRIPT_GAP)
    }
    expect(web.calls).deep.equals([])
  })

  it('waits for text, an element and the app’s panel through web', async function () {
    const web = fakeWeb(
      '<p>Pin saved.</p><div data-testid="pin-map"></div><div data-testid="pin-map-unavailable"></div>'
    )
    const scrolled: unknown[] = []
    web.dom.window.HTMLElement.prototype.scrollIntoView = function (
      this: HTMLElement,
      options
    ) {
      scrolled.push([this.dataset.testid, options])
    }
    // Each wait's page function runs from its source in the page, and here in Node.
    for (const run of [meshRun(web), meshRun(here(web))]) {
      await waitText(run, 'Pin saved.')
      await scrollToMiddle(run, PIN_MAP)
      await waitForAppPanel(run)
    }
    expect(JSON.stringify(scrolled)).equals(
      JSON.stringify([
        ['pin-map', { block: 'center' }],
        ['pin-map', { block: 'center' }]
      ])
    )
    expect(web.calls.every(([name]) => name === 'evalBrowserScript')).equals(
      true
    )
  })

  it('gives up on text and on the panel at their deadlines, as failed checks', async function () {
    const { MAP_FRAME_READY_MS } =
      await import('../../../src/app/components/pinMapDocument')
    const text = fakeWeb('<p>Loading</p>')
    const noText = await caught(waitText(meshRun(text), 'Pin saved.'))
    expect(isWaitTimeout(noText) && noText.lastError === undefined).equals(true)
    expect(text.clock.now).equals(20000)

    const panel = fakeWeb('')
    const noPanel = await caught(waitForAppPanel(meshRun(panel)))
    expect(isWaitTimeout(noPanel) && noPanel.lastError === undefined).equals(
      true
    )
    expect(panel.dom.window.document.querySelector(APP_PANEL)).equals(null)
    expect(panel.clock.now).equals(MAP_FRAME_READY_MS + 5000)
  })
})

/** A stack of two scenes: the field on show, and its venue kept beneath it. */
const SCENES = `
  <div data-scene-role="covered">
    <div id="venue" style="overflow-y: auto">
      <div data-testid="pin-map-held"></div>
    </div>
  </div>
  <div data-scene-role="top">
    <div id="field" style="overflow-y: auto">
      <div id="copy" style="opacity: 0.5">
        <iframe data-testid="pin-map" src="/mapFrame.html"></iframe>
      </div>
    </div>
  </div>
  <iframe src="/other.html"></iframe>`

/** Has an element of `web` laid out: its place, as a function of its page's scroll. */
function laidOut(
  web: FakeWeb,
  css: string,
  scroller: string,
  { top, height }: { top: number; height: number }
): HTMLElement {
  const { document } = web.dom.window
  const page = document.querySelector<HTMLElement>(scroller)!
  Object.defineProperties(page, {
    scrollHeight: { value: 3000 },
    clientHeight: { value: 768 }
  })
  document.querySelector(css)!.getBoundingClientRect = () => {
    const y = top - page.scrollTop
    return { x: 16, y, top: y, width: 358, height } as unknown as DOMRect
  }
  return page
}

describe('mapFrames, around the frames', function () {
  it('counts the map frames of each scene, and of none', async function () {
    for (const web of [fakeWeb(SCENES), here(fakeWeb(SCENES))])
      expect(await mapFramesByScene(meshRun(web))).deep.equals({ top: 1 })
    const loose = fakeWeb(
      `${SCENES}<iframe src="/mapFrame.html"></iframe><iframe src="/mapFrame.html"></iframe>`
    )
    expect(await mapFramesByScene(meshRun(loose))).deep.equals({
      top: 1,
      none: 2
    })
  })

  it('counts the map pages asked for in a network log, and says where there is none', async function () {
    const asked: unknown[] = []
    const runWith = (getNetworkLog?: (args: unknown) => unknown): MapRun =>
      ({ m: { getNetworkLog } }) as unknown as MapRun
    const log = { entries: [{ url: 'a' }, { url: 'b' }] }
    for (const data of [log, JSON.stringify(log)])
      expect(
        await mapPageRequests(
          runWith(async args => {
            asked.push(args)
            return { data }
          })
        )
      ).equals(2)
    expect(asked[0]).deep.equals({
      output: 'mapPages',
      url: '*/mapFrame.html',
      types: ['request']
    })
    // A client without the command, and a device that refuses it.
    const bare = {
      m: {
        getNetworkLog: async () => {
          throw new TypeError('run.m.getNetworkLog is not a function')
        }
      }
    } as unknown as MapRun
    expect(await mapPageRequests(bare)).equals(undefined)
    const broken = await caught(
      mapPageRequests(
        runWith(async () => {
          throw new Error('The browser has gone')
        })
      )
    )
    expect((broken as Error).message).equals('The browser has gone')
  })

  it('waits for the scenes to rest', async function () {
    await scenesRest(meshRun(fakeWeb(SCENES)))
    await scenesRest(meshRun(here(fakeWeb(SCENES))))
    const moving = fakeWeb('<div data-scene-role="outgoing"></div>')
    expect(isWaitTimeout(await caught(scenesRest(meshRun(moving))))).equals(
      true
    )
  })

  it('brings the map of the scene asked for to the middle, held or started', async function () {
    for (const wrap of [(web: FakeWeb) => web, here]) {
      const web = fakeWeb(SCENES)
      const middle = web.dom.window.innerHeight / 2
      const venue = laidOut(web, '[data-testid="pin-map-held"]', '#venue', {
        top: 1500,
        height: 260
      })
      const field = laidOut(web, PIN_MAP, '#field', { top: 900, height: 260 })
      const run = meshRun(wrap(web))
      expect((await scrollMapToMiddle(run, 'covered')).y).equals(middle - 130)
      expect(field.scrollTop).equals(0)
      expect(venue.scrollTop).equals(1500 + 130 - middle)
      expect((await scrollMapToMiddle(run, 'top')).y).equals(middle - 130)
      expect(await boxOf(run, mapIn('top'))).deep.equals({
        x: 16,
        y: middle - 130,
        width: 358,
        height: 260
      })
    }
  })

  it('leaves a map no page scrolls where it is, and gives up on one that never stands', async function () {
    const web = fakeWeb(
      '<div data-scene-role="top"><div data-testid="pin-map"></div></div>'
    )
    const map = web.dom.window.document.querySelector(PIN_MAP)!
    const run = meshRun(here(web))
    expect((await scrollMapToMiddle(run, 'top')).y).equals(0)
    let y = 0
    map.getBoundingClientRect = () => {
      y += 9
      return { x: 0, y } as unknown as DOMRect
    }
    const error = await caught(scrollMapToMiddle(run, 'top'))
    expect((error as Error).message).equals(
      'The top scene’s map never stood still'
    )
  })

  it('marks the map on show, and watches it give way to another', async function () {
    for (const wrap of [(web: FakeWeb) => web, here]) {
      const web = fakeWeb(SCENES)
      const { window } = web.dom
      const { document } = window
      let next: ((time: number) => void) | undefined
      const request = (callback: (time: number) => void): number => {
        next = callback
        return 1
      }
      Object.assign(window, { requestAnimationFrame: request })
      const saved = Object.getOwnPropertyDescriptor(
        globalThis,
        'requestAnimationFrame'
      )
      Object.defineProperty(globalThis, 'requestAnimationFrame', {
        configurable: true,
        value: request
      })
      const draw = (time: number): void => {
        next!(time)
      }
      try {
        laidOut(web, PIN_MAP, '#field', { top: 290, height: 260 })
        const run = meshRun(wrap(web))
        const watched = await watchMapFrames(run)
        const first = document.querySelector(`[${MARK}]`)!
        expect(first.getAttribute('data-testid')).equals('pin-map')
        draw(16)
        const second = document.createElement('iframe')
        second.src = '/mapFrame.html'
        second.style.visibility = 'hidden'
        document.querySelector('#field')!.prepend(second)
        draw(32)
        const samples = await watched()
        expect(samples).deep.equals([
          {
            t: 16,
            page: 3000,
            frames: [{ marked: true, strength: 0.5, box: [16, 290, 358, 260] }]
          },
          {
            t: 32,
            page: 3000,
            frames: [
              { marked: false, strength: 0, box: [0, 0, 0, 0] },
              { marked: true, strength: 0.5, box: [16, 290, 358, 260] }
            ]
          }
        ])
        // Stopped, it records no more.
        draw(48)
        expect(samples).has.length(2)
      } finally {
        if (saved === undefined)
          Reflect.deleteProperty(globalThis, 'requestAnimationFrame')
        else Object.defineProperty(globalThis, 'requestAnimationFrame', saved)
      }
    }
  })

  it('marks the first map frame of a scene alone', async function () {
    const web = fakeWeb(SCENES)
    await markMapFrame(meshRun(web), 'top')
    expect(web.dom.window.document.querySelectorAll(`[${MARK}]`)).has.length(1)
  })
})

describe('mapFrames, in a screenshot', function () {
  // The window is as wide as jsdom's, 1024, and the screenshots as wide as it.
  const box: Rect = { x: 100, y: 20, width: 160, height: 120 }
  const shot = (parts: Array<[Rect, number[]]>): Buffer => {
    const image = new PNG({ width: 1024, height: 160 })
    image.data.fill(255)
    for (const [at, colour] of parts)
      for (let y = at.y; y < at.y + at.height; y++)
        for (let x = at.x; x < at.x + at.width; x++)
          image.data.set([...colour, 255], (y * image.width + x) * 4)
    return PNG.sync.write(image)
  }
  const map = shot([
    [box, [75, 106, 60]],
    [{ x: 168, y: 60, width: 24, height: 22 }, [234, 67, 53]]
  ])
  const panel = shot([[{ x: 150, y: 80, width: 60, height: 44 }, [36, 69, 43]]])

  /** A run whose screenshots are `shots` in turn, the last one again. */
  const shown = (dir: string, shots: Buffer[]): MapRun => {
    const web = fakeWeb('')
    web.m.screenshot = async () => (shots.length > 1 ? shots.shift() : shots[0])
    return {
      ...meshRun(web),
      ctx: { artifact: (name: string) => join(dir, name) }
    } as unknown as MapRun
  }

  it('waits for the map and for the document’s Retry, and keeps the last screenshot of what never came', async function () {
    const dir = mkdtempSync(join(tmpdir(), 'map-frames-'))
    try {
      await drawnMap(shown(dir, [panel, map]), box)
      const point = await retryPoint(shown(dir, [map, panel]), box)
      expect(point.x).closeTo(180, 2)
      expect(point.y).closeTo(102, 2)
      expect(existsSync(join(dir, 'never-seen.png'))).equals(false)
      const error = await caught(drawnMap(shown(dir, [panel]), box, 0))
      expect((error as Error).message).equals(
        'Never seen in a screenshot: the map, drawn'
      )
      expect(existsSync(join(dir, 'never-seen.png'))).equals(true)
    } finally {
      rmSync(dir, { recursive: true })
    }
  })
})

describe('mapFrames, as it opens', function () {
  const PAGE = '<title>Map</title><script>own()</script>'

  /** Opens the maps with every step on `m` recorded and the stack faked. */
  async function opened(
    frame: MapRun['answers']['frame'] | undefined,
    status = 200
  ): Promise<{ run: MapRun; steps: Array<[string, any]> }> {
    const steps: Array<[string, any]> = []
    const m = new Proxy(
      {},
      {
        get: (_target, name) => async (args: unknown) => {
          steps.push([String(name), args])
        }
      }
    )
    const ctx = {
      stack: { origin: 'https://stack.example.test' },
      fixture: async () => ({
        accounts: { owner: { email: 'owner@example.test', password: 'x' } },
        ids: {}
      }),
      browser: async () => ({ m }),
      signIn: async () => undefined
    } as unknown as HarnessContext
    const { fetch } = globalThis
    const client = TeamStationClient.prototype
    const signIn = Object.getOwnPropertyDescriptor(
      client,
      'signInWithPassword'
    )!
    globalThis.fetch = async () =>
      new Response(PAGE, {
        status,
        headers: {
          'content-type': 'text/html',
          'content-security-policy': "frame-ancestors 'self'",
          server: 'kept out'
        }
      })
    Object.defineProperty(client, 'signInWithPassword', {
      ...signIn,
      value: async () => ({ token: 'token' })
    })
    try {
      return { run: await openMaps(ctx, frame), steps }
    } finally {
      globalThis.fetch = fetch
      Object.defineProperty(client, 'signInWithPassword', signIn)
    }
  }

  /** What the steps since `from` answer the map page with, if they do. */
  const pageAnswer = (steps: Array<[string, any]>, from = 0): any =>
    steps
      .slice(from)
      .find(
        ([name, args]) =>
          name === 'mockNetwork' && args.url === '*/mapFrame.html'
      )?.[1].response

  it('leaves the map page as the stack serves it, unless asked to answer Google in it', async function () {
    const plain = await opened(undefined)
    expect(plain.run.answers.frame).equals('serves')
    expect(pageAnswer(plain.steps)).equals(undefined)

    const { run, steps } = await opened('answersGoogle')
    const first = pageAnswer(steps)
    expect(first.headers).deep.equals({
      'cache-control': 'no-store',
      'content-type': 'text/html',
      'content-security-policy': "frame-ancestors 'self'"
    })
    expect(first.body).includes('const google = "draws"')
    expect(first.body.endsWith('<script>own()</script>')).equals(true)
    for (const google of ['refuses', 'silent'] as const) {
      const from = steps.length
      run.answers.google = google
      await run.answer()
      expect(steps[from][0]).equals('clearNetworkMocks')
      expect(pageAnswer(steps, from).body).includes(
        `const google = "${google}"`
      )
    }
  })

  it('stops where the stack has no map page', async function () {
    const error = await caught(opened('answersGoogle', 404))
    expect((error as Error).message).equals('The map page answered 404')
  })
})
