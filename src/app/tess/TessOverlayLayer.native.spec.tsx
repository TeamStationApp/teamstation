import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Text } from 'react-native'

import { byTestId, render, unmount } from '../../test/tessTestKit'
import { type Place, TessOverlayLayer } from './TessOverlayLayer.native'

afterEach(async () => {
  await unmount()
})

describe("the phone's overlay layer", function () {
  it('covers the pane it is drawn in, above its header', async function () {
    await render(
      <TessOverlayLayer open>{() => <Text>Comets</Text>}</TessOverlayLayer>
    )
    const layer = document.querySelector<HTMLElement>(
      '[data-testid="Tess overlay"]'
    )!
    expect(layer.textContent).equals('Comets')
    // In the pane's own tree, not portalled out of it.
    expect(layer.parentElement).not.equals(document.body)
    const style = getComputedStyle(layer)
    expect(style.position).equals('absolute')
    expect(style.zIndex).equals('11')
  })

  it('follows its pane when the pane moves, and keeps its place otherwise', async function () {
    const places: Place[] = []
    await render(
      <TessOverlayLayer open>
        {pane => {
          places.push(pane)
          return null
        }}
      </TessOverlayLayer>
    )
    const layer = byTestId('Tess overlay') as unknown as {
      getBoundingClientRect: () => Place
      __reactLayoutHandler: (event: object) => void
    }
    const layOut = async (place: Place): Promise<void> => {
      layer.getBoundingClientRect = () => place
      await act(async () => {
        layer.__reactLayoutHandler({ nativeEvent: { layout: place } })
      })
    }

    const beside = { x: 320, y: 0, width: 704, height: 768 }
    await layOut(beside)
    expect(places.at(-1)).deep.equals(beside)
    // Laid out again where it was: the same place, so nothing under it moves.
    const kept = places.at(-1)
    await layOut({ ...beside })
    expect(places.at(-1)).equals(kept)
    // The keyboard opening changes the height alone.
    const short = { ...beside, height: 420 }
    await layOut(short)
    expect(places.at(-1)).deep.equals(short)
  })
})
