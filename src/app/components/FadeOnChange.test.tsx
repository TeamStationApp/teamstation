import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Text, View } from 'react-native'

import {
  drawnFade,
  drawnOpacity,
  fadeDone,
  leaving
} from '../../test/drawnFade'
import { FadeOnChange } from './FadeOnChange'

let root: Root | undefined
let host: HTMLDivElement
afterEach(async () => {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  host?.remove()
})

async function render(value: string | null, other = 0): Promise<void> {
  if (root == null) {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  }
  await act(async () => {
    root!.render(
      <View testID="around">
        {value != null && (
          <FadeOnChange value={value}>
            <Text testID="said">{`${value}${other}`}</Text>
          </FadeOnChange>
        )}
      </View>
    )
  })
}

const said = (): HTMLElement[] => [
  ...host.querySelectorAll<HTMLElement>('[data-testid="said"]')
]
const shown = (): HTMLElement => said().find(node => !leaving(node))!
const outgoing = (): HTMLElement[] => said().filter(node => leaving(node))

describe('FadeOnChange', () => {
  it('stands at once as it is first drawn, and keeps what it drew while its value stays', async () => {
    await render('FOUL BALL')
    expect(said()).has.length(1)
    expect(drawnOpacity(shown())).equals(1)
    expect(drawnFade(shown().parentElement), 'still').equals(null)
    const first = shown()
    await render('FOUL BALL', 1)
    expect(said()).has.length(1)
    expect(shown()).equals(first)
    expect(shown().textContent).equals('FOUL BALL1')
  })

  it('fades what a change draws in, under the old words fading out exactly where they stood, then drops the old', async () => {
    await render('FOUL BALL')
    const place = shown().parentElement!.parentElement!
    await render('FREE FOUL')
    // The new words fade in from unseen, as the old fade out over them: CSS
    // fades the platform runs from the first frame it draws.
    expect(shown().textContent).equals('FREE FOUL0')
    expect(drawnFade(shown().parentElement)).deep.include({
      from: 0,
      to: 1,
      duration: 160
    })
    expect(outgoing().map(node => node.textContent)).deep.equals(['FOUL BALL0'])
    const layer = outgoing()[0].parentElement!
    expect(drawnFade(layer)).deep.include({ from: 1, to: 0, duration: 120 })
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 60))
    })
    expect(outgoing(), 'drawn until its fade ends').has.length(1)
    // In the same view as the new words, over its top left, as wide.
    expect(layer.parentElement).equals(place)
    expect([
      layer.style.position,
      layer.style.top,
      layer.style.left,
      layer.style.right
    ]).deep.equals(['absolute', '0px', '0px', '0px'])
    expect(getComputedStyle(layer).pointerEvents).equals('none')
    await fadeDone(act)
    expect(outgoing()).has.length(0)
    expect(drawnOpacity(shown(), place)).equals(1)
  })

  it('leaves nothing behind to fade when it goes with what is around it, mid-change', async () => {
    await render('FOUL BALL')
    await render('FREE FOUL')
    expect(said()).has.length(2)
    await render(null)
    expect(said()).has.length(0)
    await fadeDone(act)
    expect(document.body.textContent).not.includes('FOUL')
  })
})
