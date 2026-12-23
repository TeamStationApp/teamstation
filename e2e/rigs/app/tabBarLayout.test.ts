import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  NAV_HEIGHT,
  NAV_PILL_PAD,
  NAV_SIDE_INSET
} from '../../../src/app/components/navGeometry'
import {
  capsuleLabels,
  highlightWidth
} from '../../../src/app/components/tabBarModel'
import { isWaitTimeout } from '../../core/masonPage'
import { RESIZE_GAP } from '../../core/meshSession'
import { BlockedError } from '../../core/result'
import { type FakeWeb, fakeWeb, here, meshSession } from '../umpires/web.test'
import { verifyWebTabLabels } from './tabBarLayout'

interface Size {
  width: number
  height: number
}

/** The highlight’s width on a platter `shell` wide, as the capsule draws it. */
function pillWidth(shell: number): number {
  return capsuleLabels(shell, NAV_HEIGHT - 2 * NAV_PILL_PAD, 1).separate
    ? shell / 5 - 2 * NAV_PILL_PAD
    : highlightWidth(shell, 5, NAV_PILL_PAD)
}

/**
 * The capsule as a 402 by 874 window draws it, laid out again at each
 * resize; every label's glyphs are `textHeight` tall, in the platter's
 * middle.
 */
function capsule(textHeight = 10): {
  web: FakeWeb
  sizes: Size[]
  resize: (size: Size) => Promise<void>
} {
  const tab = (selected: boolean): string =>
    `<div role="tab" aria-selected="${String(selected)}"><i></i><b>Tab</b></div>`
  const web = fakeWeb(
    `<div data-testid="tab-bar-capsule"><div data-testid="tab-bar-platter"></div><div data-testid="tab-bar-pill"></div>${[true, false, false, false, false].map(tab).join('')}</div>`
  )
  const win = web.dom.window as any
  const { document } = web.dom.window
  win.innerWidth = 402
  win.innerHeight = 874
  const box = (left: number, width: number, height: number): DOMRect => {
    const top = 800 + (NAV_HEIGHT - height) / 2
    const rect: Partial<DOMRect> = {
      left,
      right: left + width,
      top,
      bottom: top + height,
      width,
      height
    }
    return rect as DOMRect
  }
  const shell = (): number => win.innerWidth - 2 * NAV_SIDE_INSET
  const node = (id: string): Element =>
    document.querySelector(`[data-testid="${id}"]`)!
  node('tab-bar-platter').getBoundingClientRect = () =>
    box(NAV_SIDE_INSET, shell(), NAV_HEIGHT)
  node('tab-bar-pill').getBoundingClientRect = () =>
    box(
      NAV_SIDE_INSET + NAV_PILL_PAD,
      pillWidth(shell()),
      NAV_HEIGHT - 2 * NAV_PILL_PAD
    )
  // Narrow glyphs in the middle of the pill, clear of its curved ends.
  win.Range.prototype.getBoundingClientRect = () =>
    box(
      NAV_SIDE_INSET + NAV_PILL_PAD + pillWidth(shell()) / 2 - 2,
      4,
      textHeight
    )
  const sizes: Size[] = []
  return {
    web,
    sizes,
    resize: async size => {
      sizes.push(size)
      win.innerWidth = size.width
      win.innerHeight = size.height
    }
  }
}

describe('the web tab labels check', function () {
  it('steps the width through the session’s resize, then restores the window it read', async function () {
    for (const local of [false, true]) {
      const { web, sizes, resize } = capsule()
      const read = local ? here(web) : web
      await verifyWebTabLabels({ web: read.web, resize })
      expect(sizes).deep.equals(
        [393, 320, 280, 402].map(width => ({ width, height: 874 }))
      )
    }
  })

  it('fails labels that do not fit, and still restores the window', async function () {
    const { web, sizes, resize } = capsule(NAV_HEIGHT + 2)
    const error = await verifyWebTabLabels({ web: web.web, resize }).catch(
      (caught: unknown) => caught
    )
    expect(isWaitTimeout(error)).equals(true)
    expect((error as { lastError?: unknown }).lastError).equals(undefined)
    expect(sizes.map(({ width }) => width)).deep.equals([393, 402])
  })

  it('is Blocked on a Mason browser by the resize gap', async function () {
    const error = await verifyWebTabLabels(meshSession(fakeWeb(''))).catch(
      (caught: unknown) => caught
    )
    expect(error).instanceOf(BlockedError)
    expect((error as Error).message).equals(RESIZE_GAP)
  })
})
