import { expect } from 'chai'
import { describe, it } from 'mocha'

import { pageGap } from '../../../core/meshSession'
import { BlockedError, isAssertion } from '../../../core/result'
import type { WebSession } from '../../../core/spec'
import { type FakeWeb, fakeWeb } from '../../../rigs/umpires/web.test'
import {
  DIRECTIONS,
  directions,
  expression,
  FRAME_GAP,
  inMapFrame,
  MAP_LONGITUDE,
  mapProvider,
  pan,
  waitInMapFrame
} from './mapEvent'

/** A frame of the fake page: its address, whether it shows, and its answer to a script. */
function fakeFrame(
  url: string,
  shown: boolean,
  answer: (script: string) => unknown
): unknown {
  return {
    url: () => url,
    frameElement: async () => ({ evaluate: async () => shown }),
    evaluate: async (script: string) => JSON.stringify(answer(script) ?? null)
  }
}

const MAP_FRAME = 'https://stack.example.test/mapFrame.html'

/** The JSDOM browser as a session, its drags and scrolls recorded, and `page` as given. */
function session(
  html: string,
  page: () => unknown,
  onDrag: () => void = () => {}
): WebSession & FakeWeb {
  const web = fakeWeb(html)
  web.m.scrollUntilVisible = async (value: unknown) => {
    web.calls.push(['scrollUntilVisible', value])
  }
  web.m.dragAndDrop = async (value: unknown) => {
    web.calls.push(['dragAndDrop', value])
    onDrag()
  }
  Object.defineProperty(web, 'page', { get: page })
  return web as unknown as WebSession & FakeWeb
}

/** A mesh browser's session: reading `page` is refused, as the harness does. */
function meshSession(html = ''): WebSession & FakeWeb {
  return session(html, () => {
    throw new BlockedError(pageGap('account/location/map-provider'))
  })
}

/** What `run` threw; a run that answers fails. */
async function thrown(run: () => Promise<unknown>): Promise<Error> {
  try {
    await run()
  } catch (error) {
    return error as Error
  }
  throw new Error('nothing was thrown')
}

/** Runs `run` with `Date.now` a minute on at each read, so a deadline passes after one try. */
async function pastDeadline<T>(run: () => Promise<T>): Promise<T> {
  const real = Date.now
  let at = real()
  Date.now = () => (at += 60000)
  try {
    return await run()
  } finally {
    Date.now = real
  }
}

describe('the map-provider helpers', function () {
  it("answers a string expression's value, and null for undefined", async function () {
    const web = meshSession('<p>Harbor Field</p>')
    expect(
      await expression(web, `({ text: document.querySelector('p').innerText })`)
    ).deep.equals({ text: 'Harbor Field' })
    expect(await expression(web, 'window.nothingHere')).equals(null)
    expect(await expression(web, '0')).equals(0)
    expect(web.calls.map(([name]) => name)).deep.equals([
      'evalBrowserScript',
      'evalBrowserScript',
      'evalBrowserScript'
    ])
  })

  it('taps Directions and reads where they opened through web', async function () {
    const web = meshSession()
    const win = web.dom.window as unknown as { __directions: string }
    win.__directions = `${DIRECTIONS}?api=1`
    await directions(web)
    expect(web.calls.map(([name]) => name)).deep.equals([
      'scrollUntilVisible',
      'tapOn',
      'evalBrowserScript'
    ])
    win.__directions = 'https://example.com/maps'
    expect(
      (
        await thrown(async () => {
          await directions(web)
        })
      ).name
    ).equals('AssertionError')
  })

  it('pans the map between the 35% and 65% points of the rect read through web', async function () {
    let longitude = 13
    const asked: string[] = []
    const frames = [
      fakeFrame('https://stack.example.test/', true, () => 'the top frame'),
      fakeFrame(MAP_FRAME, false, () => 'a covered screen'),
      fakeFrame(MAP_FRAME, true, script => {
        asked.push(script)
        return script.includes('!==') ? longitude !== 13 : longitude
      })
    ]
    const web = session(
      '<div data-testid="event-location-map"></div>',
      () => ({ frames: () => frames }),
      () => {
        longitude = 12.5
      }
    )
    web.dom.window.HTMLElement.prototype.getBoundingClientRect = () =>
      ({ x: 10, y: 100, width: 200, height: 300 }) as unknown as DOMRect
    await pan(web)
    expect(web.calls.map(([name]) => name)).deep.equals([
      'evalBrowserScript',
      'dragAndDrop'
    ])
    expect(web.calls[1][1]).deep.equals({
      from: { point: '80,280' },
      to: { point: '140,280' },
      holdDuration: 100,
      duration: 500
    })
    expect(asked).deep.equals([
      `JSON.stringify((${MAP_LONGITUDE})??null)`,
      `JSON.stringify((${MAP_LONGITUDE}!==13)??null)`
    ])
  })

  it('is Blocked on mason#118 for a read of the frame on a browser with no page', async function () {
    const error = await thrown(
      async () => await inMapFrame(meshSession(), MAP_LONGITUDE)
    )
    expect(error).instanceOf(BlockedError)
    expect(error.message).equals(FRAME_GAP)
    expect(FRAME_GAP).match(/^mason-gap:browser-frame-script: mason#118: /)
  })

  it('passes on any other error the page gives', async function () {
    const broken = new Error('the browser closed')
    const web = session('', () => {
      throw broken
    })
    expect(
      await thrown(async () => await inMapFrame(web, MAP_LONGITUDE))
    ).equals(broken)
  })

  it('says the map frame never appeared when none shows by the deadline', async function () {
    const web = session('', () => ({
      frames: () => [fakeFrame(MAP_FRAME, false, () => 13)]
    }))
    const error = await pastDeadline(
      async () => await thrown(async () => await inMapFrame(web, '1'))
    )
    expect(error.message).equals('The map frame never appeared')
  })

  it('waits for the frame to hold the map of the provider expected', async function () {
    let polls = 0
    const web = session('', () => ({
      frames: () => [
        fakeFrame(MAP_FRAME, true, script => {
          polls += 1
          if (polls === 1) throw new Error('the frame is loading')
          return polls > 2 && script.includes('.leaflet-container')
        })
      ]
    }))
    await mapProvider(web, 'openstreetmap')
    expect(polls).equals(3)
  })

  it('reports a Mason step that fails under expression as the test breaking, not a failed check', async function () {
    const web = meshSession()
    web.m.evalBrowserScript = async () => {
      throw Object.assign(new Error('Execution context was destroyed'), {
        name: 'MasonError',
        code: 'COMMAND_FAILED'
      })
    }
    const error = await thrown(async () => await expression(web, '1'))
    expect(error.message).equals('expression: Execution context was destroyed')
    expect(isAssertion(error)).equals(false)
  })

  it('names the expression that never held, with the last error', async function () {
    const waitOut = async (answer: () => unknown): Promise<Error> => {
      const web = session('', () => ({
        frames: () => [fakeFrame(MAP_FRAME, true, answer)]
      }))
      return await pastDeadline(
        async () =>
          await thrown(async () => {
            await waitInMapFrame(web, 'window.map')
          })
      )
    }
    const unheld = await waitOut(() => false)
    expect(unheld.message).equals('Never held in the map frame: window.map')
    const broken = await waitOut(() => {
      throw new Error('no map')
    })
    expect(broken.message).equals(
      'Never held in the map frame: window.map (no map)'
    )
  })

  it('is Blocked at once, not at its deadline, on a browser with no page', async function () {
    const started = Date.now()
    const error = await thrown(async () => {
      await mapProvider(meshSession(), 'google')
    })
    expect(Date.now() - started).lessThan(5000)
    expect(error).instanceOf(BlockedError)
    expect(error.message).equals(FRAME_GAP)
  })
})
