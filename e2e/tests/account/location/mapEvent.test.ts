import { expect } from 'chai'
import { describe, it } from 'mocha'

import { pageGap } from '../../../core/meshSession'
import { BlockedError, isAssertion } from '../../../core/result'
import type { WebSession } from '../../../core/spec'
import { framed } from '../../../rigs/mapFrame.test'
import { type FakeWeb, fakeWeb } from '../../../rigs/umpires/web.test'
import {
  DIRECTIONS,
  directions,
  expression,
  MAP_LONGITUDE,
  mapProvider,
  pan
} from './mapEvent'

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
    const { web, frame } = framed(
      '<div data-testid="event-location-map"></div><iframe src="/mapFrame.html"></iframe>',
      ''
    )
    const map = { lng: 13, getCenter: () => ({ lng: map.lng }) }
    ;(frame.dom.window as any).eventMap = map
    web.m.dragAndDrop = async (value: unknown) => {
      web.calls.push(['dragAndDrop', value])
      map.lng = 12.5
    }
    web.dom.window.HTMLElement.prototype.getBoundingClientRect = () =>
      ({ x: 10, y: 100, width: 200, height: 300 }) as unknown as DOMRect
    await pan(web as unknown as WebSession)
    expect(web.calls.find(([name]) => name === 'dragAndDrop')).deep.equals([
      'dragAndDrop',
      {
        from: { point: '80,280' },
        to: { point: '140,280' },
        holdDuration: 100,
        duration: 500
      }
    ])
    expect(MAP_LONGITUDE).contains('getCenter')
  })

  it('waits for the frame to hold the map of the provider expected', async function () {
    const { web } = framed(
      '<iframe src="/mapFrame.html"></iframe>',
      '<div class="leaflet-container"></div>'
    )
    await mapProvider(web as unknown as WebSession, 'openstreetmap')
    let error: Error | undefined
    try {
      await mapProvider(web as unknown as WebSession, 'google', 1)
    } catch (caught) {
      error = caught as Error
    }
    expect(error?.message).match(/^Never held in the map frame: .*gm-style/)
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
})
