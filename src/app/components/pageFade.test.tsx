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
  const tell = async (what: () => void): Promise<void> => {
    await act(async () => {
      what()
    })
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
    fader = pageFade({}, opacity, () => 150)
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
    await tell(() => {
      await tell(() => {
        fader.fade(move)
      })
      await tell(() => {
        fader.fade(move)
      })
    })
    expect(carried).equals(false)
    await until(() => made.length > 0)
    expect(made).deep.equals([0, 0])
    // Out still: at once.
    await tell(() => {
      fader.fade(move)
    })
    expect(made).deep.equals([0, 0, 0])
    expect(carried).equals(false)
    await until(() => carried)
    expect(opacity.value).equals(1)
  })

  it('makes a move beside a reveal as the reveal comes', async () => {
    await tell(() => {
      fader.beside(move)
    })
    await run(60)
    expect(opacity.value).equals(1)
    await tell(() => {
      fader.flush()
    })
    await tell(() => {
      fader.flush()
    })
    await until(() => made.length > 0)
    await tell(() => {
      fader.stay()
    })
    await until(() => carried)
    expect(made).deep.equals([0])
  })

  it('makes no move and holds no glass once stopped', async () => {
    await tell(() => {
      fader.stop()
    })
    await tell(() => {
      fader.fade(move)
    })
    await run(300)
    expect(made).deep.equals([])
    expect(carried).equals(true)
  })

  it('is whole, and fades again, when stopped and started in the middle of one', async () => {
    // On its way out, and out.
    for (const moves of [0, 1]) {
      made = []
      await tell(() => {
        fader.fade(move)
      })
      await until(() => (moves === 0 ? opacity.value < 1 : made.length > 0))
      expect(opacity.value).lessThan(1)
      await tell(() => {
        fader.stop()
      })
      await run(20)
      expect(opacity.value).equals(1)
      expect(carried).equals(true)
      await tell(() => {
        fader.start()
      })
      await run(300)
      expect(made).length(moves)
      await tell(() => {
        fader.fade(move)
      })
      await until(() => made.length > moves)
      expect(made.at(-1)).equals(0)
      await until(() => carried)
      expect(opacity.value).equals(1)
    }
  })
})
