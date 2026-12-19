import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Text } from 'react-native'

import { fadingIn } from '../../test/fadingIn'
import { CrossFade } from './CrossFade'

let root: Root | undefined
let host: HTMLDivElement
afterEach(async () => {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  host?.remove()
})

async function render(value: string, other = 0): Promise<void> {
  if (root == null) {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  }
  await act(async () => {
    root!.render(
      <CrossFade value={value}>
        <Text testID="said">{`${value}${other}`}</Text>
      </CrossFade>
    )
  })
  // Reanimated starts a fade in the frame after the commit.
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 20))
  })
}

const said = (): HTMLElement =>
  host.querySelector<HTMLElement>('[data-testid="said"]')!

describe('CrossFade', () => {
  it('stands at once as it is first drawn, and fades in what a change of its value draws', async () => {
    await render('FOUL BALL')
    expect(fadingIn(said())).equals(false)
    const first = said()
    // A render that keeps its value keeps what it drew.
    await render('FOUL BALL', 1)
    expect(said()).equals(first)
    expect(fadingIn(said())).equals(false)
    await render('FREE FOUL')
    expect(said()).not.equals(first)
    expect(said().textContent).equals('FREE FOUL0')
    expect(fadingIn(said())).equals(true)
  })
})
