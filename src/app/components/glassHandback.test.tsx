import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Text } from 'react-native'

import {
  HANDBACK_MS,
  HandbackLayer,
  handbackStyle,
  useHeldBare
} from './glassHandback'

let root: Root | undefined
let host: HTMLElement | undefined

afterEach(async function () {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  host?.remove()
  host = undefined
})

async function render(element: React.ReactElement): Promise<void> {
  if (root == null) {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  }
  await act(async () => {
    root?.render(element)
  })
}

async function wait(ms: number): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}

describe('GlassView handback layer', function () {
  it('fades a layer over 200ms for a handback, and shows or hides it at once otherwise', function () {
    expect(HANDBACK_MS).equals(200)
    expect(handbackStyle(true, true)).deep.include({
      opacity: 1,
      transitionProperty: 'opacity',
      transitionDuration: '200ms',
      transitionTimingFunction: 'ease-out'
    })
    expect(handbackStyle(false, false)).deep.include({
      opacity: 0,
      transitionDuration: '0ms'
    })
  })

  it('draws nothing until first shown, then keeps the layer and hides it by its opacity', async function () {
    const layer = (shown: boolean, fade = false): React.ReactElement => (
      <HandbackLayer shown={shown} fade={fade}>
        <Text testID="material">glass</Text>
      </HandbackLayer>
    )
    await render(layer(false))
    expect(host!.querySelector('[data-testid="material"]')).equals(null)
    await render(layer(true))
    const material = host!.querySelector('[data-testid="material"]')!
    const box = material.parentElement!
    expect(getComputedStyle(box).opacity).equals('1')
    expect(getComputedStyle(box).position).equals('absolute')
    await render(layer(false, true))
    // The same view, hidden: a fade back in starts from glass already drawn.
    expect(host!.querySelector('[data-testid="material"]')).equals(material)
    expect(getComputedStyle(box).opacity).equals('0')
  })

  it('holds an opaque fill through a handback until the pane has faded in, and lets go at once', async function () {
    const seen: boolean[] = []
    function Probe(props: { bare: boolean; fade: boolean }): null {
      seen.push(useHeldBare(props.bare, props.fade))
      return null
    }
    await render(<Probe bare={false} fade />)
    expect(seen.at(-1)).equals(false)
    // Going bare in a handback: held for the fade.
    await render(<Probe bare fade />)
    expect(seen.at(-1)).equals(false)
    await wait(HANDBACK_MS + 50)
    expect(seen.at(-1)).equals(true)
    // Back: at once.
    await render(<Probe bare={false} fade />)
    expect(seen.at(-1)).equals(false)
    // The scroll's swap: at once.
    await render(<Probe bare fade={false} />)
    expect(seen.at(-1)).equals(true)
    // A handback undone before it lands never goes bare.
    await render(<Probe bare={false} fade />)
    await render(<Probe bare fade />)
    await render(<Probe bare={false} fade />)
    await wait(HANDBACK_MS + 50)
    expect(seen.at(-1)).equals(false)
    // Bare at once, then a handback while still bare: it stays bare.
    await render(<Probe bare fade={false} />)
    await render(<Probe bare fade />)
    await wait(HANDBACK_MS + 50)
    expect(seen.at(-1)).equals(true)
  })

  it('renders once for a change of bare that is not held', async function () {
    let renders = 0
    function Probe(props: { bare: boolean }): null {
      renders += 1
      useHeldBare(props.bare, false)
      return null
    }
    await render(<Probe bare={false} />)
    renders = 0
    await render(<Probe bare />)
    await wait(HANDBACK_MS + 50)
    await render(<Probe bare={false} />)
    await wait(50)
    expect(renders).equals(2)
  })
})
