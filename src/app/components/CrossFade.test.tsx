import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { flushSync } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import { type StyleProp, StyleSheet, Text, type ViewStyle } from 'react-native'

import { motionAbove } from '../../test/fiberProps'
import { CrossFade } from './CrossFade'
import { FADE_IN, FADE_OUT } from './presenceMotion'

describe('a cross-fade', function () {
  let root: Root | undefined
  let host: HTMLDivElement
  afterEach(async () => {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    host?.remove()
  })
  async function render(
    id: string,
    words: string,
    probe?: React.ReactNode,
    hold = false,
    anchor: 'stretch' | 'end' = 'stretch'
  ): Promise<void> {
    if (root == null) {
      host = document.createElement('div')
      document.body.appendChild(host)
      root = createRoot(host)
    }
    await act(async () => {
      root!.render(
        <>
          <CrossFade id={id} hold={hold} anchor={anchor}>
            <Text>{words}</Text>
          </CrossFade>
          {probe}
        </>
      )
    })
  }
  const wait = async (milliseconds: number): Promise<void> => {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, milliseconds))
    })
  }
  /** The element reading exactly `words`, if it is drawn. */
  const node = (words: string): HTMLElement | undefined =>
    [...host.querySelectorAll<HTMLElement>('[dir="auto"]')].find(
      at => at.textContent === words
    )

  it('stands its first copy, with no exit of its own', async function () {
    await render('a', 'Alpha')
    const first = motionAbove(node('Alpha')!)
    expect(first.key).equals('a')
    expect(first.props.entering).equals(undefined)
    expect(first.props.exiting).equals(undefined)
  })

  it('fades a new copy in and the old one out over it, out of the flow', async function () {
    const seen: unknown[][] = []
    const drawn: { alpha?: HTMLElement } = {}
    function Probe(): null {
      React.useLayoutEffect(() => {
        const old = node('Alpha')
        const next = node('Beta')
        if (old != null && next != null) {
          const going = motionAbove(old).props
          seen.push([
            old === drawn.alpha,
            going.exiting,
            (going.style as { position?: string } | undefined)?.position,
            motionAbove(next).props.entering
          ])
        }
      })
      return null
    }
    await render('a', 'Alpha', <Probe />)
    drawn.alpha = node('Alpha')
    await render('b', 'Beta', <Probe />)
    // The old copy leaves with the very contents it drew, not drawn anew.
    expect(seen[0]).deep.equals([true, FADE_OUT, 'absolute', FADE_IN])
    // The old copy is then taken away.
    expect(node('Alpha')).equals(undefined)
  })

  it('fades the old copy out from where it stands once what comes later on the page is laid out', async function () {
    // Something below grows with the same change, and is only then drawn at
    // the size it starts from, as a `Reveal` is in a card centred on screen.
    let laidOut = false
    const read: boolean[] = []
    function Below(): null {
      React.useLayoutEffect(() => {
        if (node('Beta') != null) laidOut = true
      })
      return null
    }
    await render('a', 'Alpha', <Below />)
    const old = node('Alpha')!.parentElement!
    const rect = old.getBoundingClientRect.bind(old)
    old.getBoundingClientRect = () => {
      read.push(laidOut)
      return rect()
    }
    await render('b', 'Beta', <Below />)
    // Its place is read again after, and that one is where it fades from.
    expect(read.at(-1)).equals(true)
  })

  it('fades the old copy out in its box, though a frame moves the box right after the swap', async function () {
    // Where the box stands on screen: a card above it that grows moves it.
    let top = 100
    const proto = window.HTMLElement.prototype
    const bounds = Object.getOwnPropertyDescriptor(
      window.Element.prototype,
      'getBoundingClientRect'
    )!
    const offsetParent = Object.getOwnPropertyDescriptor(proto, 'offsetParent')!
    const environment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    const acting = environment.IS_REACT_ACT_ENVIRONMENT
    await render('a', 'Alpha')
    try {
      Object.defineProperty(window.Element.prototype, 'getBoundingClientRect', {
        ...bounds,
        value(this: HTMLElement) {
          const own = parseFloat(this.style.top)
          const at = Number.isNaN(own) ? top : top + own
          return { top: at, left: 0, width: 80, height: 20 }
        }
      })
      Object.defineProperty(proto, 'offsetParent', {
        configurable: true,
        get(this: HTMLElement) {
          return this.parentElement
        }
      })
      environment.IS_REACT_ACT_ENVIRONMENT = false
      // The swap as a press draws it; the box then moves before anything the
      // swap put off runs.
      flushSync(() => {
        root!.render(
          <CrossFade id="b">
            <Text>Beta</Text>
          </CrossFade>
        )
      })
      top = 154
      await new Promise(resolve => setTimeout(resolve, 20))
      const fading = node('Alpha')!.parentElement!
      expect(fading.style.position).equals('absolute')
      // Placed from its box's top: where it stood, not 54 px above.
      expect(fading.style.top).equals('0px')
    } finally {
      environment.IS_REACT_ACT_ENVIRONMENT = acting
      Object.defineProperty(
        window.Element.prototype,
        'getBoundingClientRect',
        bounds
      )
      Object.defineProperty(proto, 'offsetParent', offsetParent)
    }
  })

  it('fades the first copy in too when it comes back after another', async function () {
    await render('a', 'Alpha')
    await render('b', 'Beta')
    await render('a', 'Alpha')
    expect(motionAbove(node('Alpha')!).props.entering).equals(FADE_IN)
  })

  it('with hold, holds a new copy through its fade, then draws what its host gave meanwhile', async function () {
    await render('a', 'Alpha', null, true)
    await render('b', 'Beta', null, true)
    // Drawn again mid-fade: the copy fading in is not drawn again.
    await render('b', 'Beta 2', null, true)
    expect(node('Beta')).not.equals(undefined)
    expect(node('Beta 2')).equals(undefined)
    await wait(300)
    expect(node('Beta 2')).not.equals(undefined)
    // Still the same copy, so it does not fade in again.
    expect(motionAbove(node('Beta 2')!).key).equals('b')
  })

  it('without hold, draws a fading copy’s new children at once, for what they do', async function () {
    await render('a', 'Alpha')
    await render('b', 'Beta')
    const fading = motionAbove(node('Beta')!).props
    await render('b', 'Beta 2')
    expect(node('Beta 2')).not.equals(undefined)
    // The fading view itself is not drawn again, so its fade goes on.
    expect(motionAbove(node('Beta 2')!).props).equals(fading)
  })

  it('draws a standing copy’s new children at once', async function () {
    await render('a', 'Alpha')
    await render('a', 'Alpha 2')
    expect(node('Alpha 2')).not.equals(undefined)
    expect(motionAbove(node('Alpha 2')!).props.entering).equals(undefined)
  })

  it('at the end, keeps the old copy’s own width out of the flow', async function () {
    const widths: unknown[] = []
    function Probe(): null {
      React.useLayoutEffect(() => {
        const old = node('Cancel and Done')
        if (old != null && node('Sort') != null)
          widths.push(
            StyleSheet.flatten(
              motionAbove(old).props.style as StyleProp<ViewStyle>
            )?.width
          )
      })
      return null
    }
    await render('a', 'Cancel and Done', <Probe />, false, 'end')
    const laidOut = motionAbove(node('Cancel and Done')!).props as {
      onLayout: (event: { nativeEvent: { layout: { width: number } } }) => void
    }
    await act(async () => {
      laidOut.onLayout({ nativeEvent: { layout: { width: 120 } } })
    })
    await render('b', 'Sort', <Probe />, false, 'end')
    expect(widths[0]).equals(120)
  })
})
