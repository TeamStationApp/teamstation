import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Text } from 'react-native'

import { preferMotion, restoreMotion } from '../../test/heldSheets'
import { onSteadyClock } from '../../test/steadyClock'
import { DialogCard } from './DialogCard'
import { useMotionPreference } from './useMotionPreference'

let root: Root | undefined
let host: HTMLDivElement

async function wait(ms: number): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}

function Settling(): null {
  useMotionPreference()
  return null
}

async function draw(view: React.ReactElement): Promise<void> {
  if (root == null) {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  }
  await act(async () => {
    root!.render(view)
  })
}

const card = (visible: boolean): React.ReactElement => (
  <DialogCard visible={visible} style={{ maxWidth: 420 }}>
    <Text>Who was out?</Text>
  </DialogCard>
)

/** How large the card is drawn, of its own size. */
function scale(): number {
  const { transform } = (host.firstElementChild as HTMLElement).style
  return Number(/scale\(([\d.]+)\)/.exec(transform)?.[1] ?? 1)
}

describe('the dialog card', function () {
  onSteadyClock()
  afterEach(async function () {
    await act(async () => root?.unmount())
    root = undefined
    restoreMotion()
  })

  it('grows to its size as it comes, and shrinks a little as it goes', async function () {
    preferMotion(false)
    await draw(<Settling />)
    await wait(0)
    await draw(card(true))
    expect(host.textContent).equals('Who was out?')
    expect((host.firstElementChild as HTMLElement).style.maxWidth).equals(
      '420px'
    )
    expect(scale()).lessThan(1)
    await wait(260)
    expect(scale()).equals(1)
    await draw(card(false))
    await wait(220)
    expect(scale()).equals(0.96)
    // Back before it has gone, it grows again.
    await draw(card(true))
    await wait(260)
    expect(scale()).equals(1)
  })

  it('never changes size with Reduce Motion on', async function () {
    preferMotion(true)
    await draw(<Settling />)
    await wait(0)
    await draw(card(true))
    expect(scale()).equals(1)
    await wait(60)
    expect(scale()).equals(1)
    await draw(card(false))
    await wait(60)
    expect(scale()).equals(1)
  })
})
