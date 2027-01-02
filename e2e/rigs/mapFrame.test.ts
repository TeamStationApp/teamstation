import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  inMapFrame,
  MAP_FRAMES,
  pointInMapFrame,
  tapInMapFrame,
  waitInMapFrame
} from './mapFrame'
import { type FakeWeb, fakeWeb, here } from './umpires/web.test'

/** A covered screen's map frame, then the one on show. */
const PAGE =
  '<iframe src="/mapFrame.html" style="visibility:hidden"></iframe><iframe src="/mapFrame.html"></iframe>'

/**
 * A page whose scripts run in `frame` while Mason has a frame selected, and
 * in the page itself otherwise.
 */
export function framed(
  html: string,
  frame: string | FakeWeb
): { web: FakeWeb; frame: FakeWeb } {
  const web = fakeWeb(html)
  const inner = typeof frame === 'string' ? fakeWeb(frame) : frame
  const inPage = web.m.evalBrowserScript
  let selected = false
  web.m.command = async (name: string, step: { top?: boolean }) => {
    web.calls.push([name, step])
    selected = step.top !== true
  }
  web.m.evalBrowserScript = async (step: unknown) =>
    await (selected ? inner.m.evalBrowserScript(step) : inPage(step))
  web.m.tapOn = async (step: unknown) => {
    web.calls.push([selected ? 'tapOn in the frame' : 'tapOn', step])
  }
  return { web, frame: inner }
}

const steps = (web: FakeWeb, name: string): unknown[] =>
  web.calls.filter(([called]) => called === name).map(([, step]) => step)

async function thrown(work: Promise<unknown>): Promise<Error> {
  try {
    await work
  } catch (error) {
    return error as Error
  }
  throw new Error('nothing was thrown')
}

describe('mapFrame', function () {
  it('reads inside the frame on show, and leaves the page selected', async function () {
    const { web } = framed(PAGE, '<p>40.0, -75.0</p>')
    for (const one of [web, here(web)]) {
      expect(
        await inMapFrame(one, `document.querySelector('p').textContent`)
      ).equals('40.0, -75.0')
      expect(await inMapFrame(one, 'window.nothingHere')).equals(null)
    }
    const switched = steps(web, 'switchFrame') as Array<Record<string, unknown>>
    expect(switched[0]).deep.includes({
      selector: { css: MAP_FRAMES },
      index: 1
    })
    expect(switched[switched.length - 1]).deep.equals({ top: true })
  })

  it('selects the page again when the read fails, and says why it never answered', async function () {
    const { web } = framed(PAGE, '')
    expect((await thrown(inMapFrame(web, 'missing.thing', 300))).message).match(
      /^The map frame never answered missing\.thing \(.*not defined\)$/
    )
    const switched = steps(web, 'switchFrame')
    expect(switched[switched.length - 1]).deep.equals({ top: true })
    expect(
      (await thrown(inMapFrame(framed('', '').web, '1', 1))).message
    ).contains('No map frame is on show')
  })

  it('waits for an expression to hold, through reads that fail', async function () {
    const { web, frame } = framed(PAGE, '')
    const held = waitInMapFrame(web, 'window.eventMap.drawn', 5000)
    setTimeout(() => {
      ;(frame.dom.window as any).eventMap = { drawn: false }
    }, 50)
    setTimeout(() => {
      ;(frame.dom.window as any).eventMap = { drawn: true }
    }, 300)
    await held
    expect(
      (await thrown(waitInMapFrame(web, 'window.other != null', 1))).message
    ).equals('Never held in the map frame: window.other != null')
  })

  it('taps an element inside the frame', async function () {
    const { web } = framed(PAGE, '<button id="retry"></button>')
    await tapInMapFrame(web, '#retry', 4000)
    expect(steps(web, 'tapOn in the frame')).deep.equals([
      { css: '#retry', timeout: 4000 }
    ])
  })

  it('gives an element’s middle in the page’s own coordinates', async function () {
    const { web, frame } = framed(PAGE, '<i id="pin"></i>')
    const boxes = (at: FakeWeb, x: number, y: number, size: number): void => {
      at.dom.window.Element.prototype.getBoundingClientRect = () =>
        ({ x, y, width: size, height: size }) as unknown as DOMRect
    }
    boxes(web, 10, 200, 300)
    boxes(frame, 40, 60, 20)
    expect(await pointInMapFrame(web, '#pin')).deep.equals({ x: 60, y: 270 })
  })
})
