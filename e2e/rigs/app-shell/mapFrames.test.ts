import { expect } from 'chai'
import { describe, it } from 'mocha'

import { isWaitTimeout } from '../../core/masonPage'
import type { WebSession } from '../../core/spec'
import { framed } from '../mapFrame.test'
import { drawingScript, REFUSING_SCRIPT } from '../mapStandIns'
import { type FakeWeb, fakeWeb, here, meshSession } from '../umpires/web.test'
import {
  APP_PANEL,
  inFrame,
  type MapRun,
  pin,
  PIN_MAP,
  scrollToMiddle,
  waitForAppPanel,
  waitText
} from './mapFrames'

/** A run whose browser is `session`: what the frame and page helpers use of one. */
const runOf = (session: WebSession): MapRun =>
  ({ session, m: session.m }) as unknown as MapRun

/** A run on a mesh browser over `web`. */
const meshRun = (web: FakeWeb): MapRun => runOf(meshSession(web))

const caught = async (work: Promise<unknown>): Promise<unknown> => {
  try {
    await work
  } catch (error) {
    return error
  }
  return undefined
}

describe('mapFrames', function () {
  it('has the map’s frame answered with Google’s stand-in, or its refusal', function () {
    expect(inFrame({ google: 'draws', tiles: 'serve' })).deep.equals({
      google: { script: drawingScript() },
      tiles: 'serve'
    })
    expect(inFrame({ google: 'refuses', tiles: 'fail' })).deep.equals({
      google: { script: REFUSING_SCRIPT },
      tiles: 'fail'
    })
  })

  it('reads the stub’s pin inside the map frame, once it is drawn', async function () {
    const { web } = framed(
      '<iframe src="/mapFrame.html"></iframe>',
      '<div data-google-maps-stub="true"><i data-lat="40" data-lng="-75" data-draggable="true"></i></div>'
    )
    expect(await pin(meshRun(web))).deep.equals({
      lat: 40,
      lng: -75,
      draggable: true
    })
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
