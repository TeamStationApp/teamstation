import { expect } from 'chai'
import { describe, it } from 'mocha'

import { FRAME_SCRIPT_GAP } from '../../core/masonGap'
import { isWaitTimeout } from '../../core/masonPage'
import { BlockedError } from '../../core/result'
import type { WebSession } from '../../core/spec'
import { type FakeWeb, fakeWeb, here, meshSession } from '../umpires/web.test'
import {
  APP_PANEL,
  type MapRun,
  pin,
  PIN_MAP,
  scrollToMiddle,
  tapInMapFrame,
  waitForAppPanel,
  waitText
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
