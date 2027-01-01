import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Text } from 'react-native'

import { drawnFade } from '../../test/drawnFade'
import { FadeView } from './FadeView'

let root: Root | undefined
let host: HTMLDivElement
afterEach(async () => {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  host?.remove()
})

describe('FadeView', () => {
  it('fades in and out in CSS keyframes the platform runs from its first drawn frame, never a timed value, and lets go only when the fade ends', async () => {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    let hidden = 0
    const draw = async (shown: boolean, from?: number): Promise<void> => {
      await act(async () => {
        root!.render(
          <FadeView
            testID="faded"
            shown={shown}
            from={from}
            onHidden={() => hidden++}
          >
            <Text>Rules</Text>
          </FadeView>
        )
      })
    }
    const node = (): HTMLElement =>
      host.querySelector<HTMLElement>('[data-testid="faded"]')!
    await draw(true, 0)
    expect(drawnFade(node())).deep.include({ from: 0, to: 1, duration: 160 })
    // Its resting opacity is where it is going, drawn from the start.
    expect(node().style.opacity).equals('1')
    await drawnFade(node())!.end()
    expect(hidden).equals(0)
    await draw(false)
    expect(drawnFade(node())).deep.include({ from: 1, to: 0, duration: 120 })
    expect(node().style.opacity).equals('0')
    expect(node().getAttribute('aria-hidden')).equals('true')
    expect(getComputedStyle(node()).pointerEvents).equals('none')
    // Still going, however long the first frame takes to come.
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 100))
    })
    expect(hidden).equals(0)
    await drawnFade(node())!.end()
    expect(hidden).equals(1)
  })

  it('stands still where it is first drawn, and lets go after a fade that never reports its end', async () => {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    let hidden = 0
    const draw = async (shown: boolean): Promise<void> => {
      await act(async () => {
        root!.render(
          <FadeView testID="faded" shown={shown} onHidden={() => hidden++}>
            <Text>Rules</Text>
          </FadeView>
        )
      })
    }
    await draw(true)
    const node = (): HTMLElement =>
      host.querySelector<HTMLElement>('[data-testid="faded"]')!
    expect(drawnFade(node())).equals(null)
    await draw(false)
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 600))
    })
    expect(hidden).equals(1)
  })
})
