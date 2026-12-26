import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { makeMutable, type SharedValue } from 'react-native-reanimated'

import { type PageFade, pageFade } from './pageFade'
import { markPinned, useGlassCarried } from './pinnedGlass'

describe('the cross-fade that stands in for a page’s motion', function () {
  const band = {}
  let root: Root
  /** Whether the header has given its glass to the pinned band. */
  let carried: boolean
  let opacity: SharedValue<number>
  let fader: PageFade
  /** The opacity at each move made. */
  let made: number[]

  function Header(): null {
    carried = useGlassCarried(true)
    return null
  }
  const move = (): void => {
    made.push(opacity.value)
  }
  const run = async (ms: number): Promise<void> => {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, ms))
    })
  }
  /** Until `there`, or a second has gone. */
  const until = async (there: () => boolean): Promise<void> => {
    for (let turn = 0; turn < 100 && !there(); turn++) await run(10)
    expect(there()).equals(true)
  }

  beforeEach(async () => {
    made = []
    opacity = makeMutable(1)
    fader = pageFade({}, opacity, () => 40)
    fader.start()
    root = createRoot(document.createElement('div'))
    await act(async () => {
      root.render(<Header />)
      markPinned(band, true)
    })
    expect(carried).equals(true)
  })
  afterEach(async () => {
    await act(async () => {
      fader.stop()
      markPinned(band, false)
      root.unmount()
    })
  })

  it('makes every move of one fade while the page is out, under the header’s own glass', async () => {
    fader.fade(move)
    fader.fade(move)
    await run(0)
    expect(carried).equals(false)
    await until(() => made.length > 0)
    expect(made).deep.equals([0, 0])
    // Out still: at once.
    fader.fade(move)
    expect(made).deep.equals([0, 0, 0])
    expect(carried).equals(false)
    await until(() => carried)
    expect(opacity.value).equals(1)
  })

  it('makes a move beside a reveal as the reveal comes', async () => {
    fader.beside(move)
    await run(60)
    expect(opacity.value).equals(1)
    fader.flush()
    fader.flush()
    await until(() => made.length > 0)
    fader.stay()
    await until(() => carried)
    expect(made).deep.equals([0])
  })
})
