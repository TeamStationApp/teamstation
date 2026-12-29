/* eslint-disable @typescript-eslint/unbound-method -- Retain accessibility functions for restoration. */
import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AccessibilityInfo, Text } from 'react-native'

import { steadily } from '../../test/steadyClock'
import { GrowPresence } from './GrowPresence'
import { GROW_FROM } from './presenceMotion'

const query = AccessibilityInfo.isReduceMotionEnabled
const subscribe = AccessibilityInfo.addEventListener
let root: Root | undefined
let host: HTMLDivElement
let gone = 0

async function wait(ms: number): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}
async function render(view: React.ReactElement): Promise<void> {
  if (root == null) {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  }
  await act(async () => {
    root!.render(view)
  })
}
/** Answers Reduce Motion as asked; a view drawn after this starts from it. */
async function prefer(reduced: boolean): Promise<void> {
  AccessibilityInfo.isReduceMotionEnabled = async () => reduced
  AccessibilityInfo.addEventListener = () => ({ remove: () => undefined })
  await render(view(true, 'settling', 'settling'))
  await wait(0)
}
const view = (
  shown: boolean,
  label = 'Safe',
  key = 'g'
): React.ReactElement => (
  <GrowPresence
    key={key}
    testID="g"
    shown={shown}
    origin={[12, '100%']}
    onGone={() => {
      gone++
    }}
  >
    <Text>{label}</Text>
  </GrowPresence>
)
const outer = (): HTMLElement | null => host.querySelector('[data-testid="g"]')
const look = (): CSSStyleDeclaration =>
  (outer()!.firstElementChild as HTMLElement).style
const opacity = (): number =>
  look().opacity === '' ? 1 : Number(look().opacity)
const scale = (): number =>
  Number(/scale\(([\d.e-]+)\)/.exec(look().transform)?.[1] ?? Number.NaN)
/** Waits until it is part-way out: it stands for the first frames of its going. */
async function going(): Promise<void> {
  for (let turn = 0; turn < 1000 && opacity() === 1; turn++) await wait(2)
}

afterEach(async () => {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  gone = 0
  AccessibilityInfo.isReduceMotionEnabled = query
  AccessibilityInfo.addEventListener = subscribe
})

describe('GrowPresence', () => {
  it('grows from its origin as it fades in, then stands at full size', async () => {
    await prefer(false)
    await render(view(false))
    expect(outer()).equals(null)
    await render(view(true))
    expect(opacity()).lessThan(0.5)
    expect(scale()).within(0.3, 0.7)
    expect(look().transformOrigin).includes('12px 100%')
    // The view that is measured never scales.
    expect(outer()!.style.transform).equals('')
    await wait(400)
    expect(opacity()).equals(1)
    expect(scale()).equals(1)
    expect(outer()!.getAttribute('aria-hidden')).not.equals('true')
  })

  it(
    'shrinks back drawn as it last was, takes no touch meanwhile, and then is gone',
    steadily(async () => {
      await prefer(false)
      await render(view(true))
      await wait(400)
      await render(view(false, 'Other'))
      expect(host.textContent).equals('Safe')
      expect(outer()!.getAttribute('aria-hidden')).equals('true')
      expect(getComputedStyle(outer()!).pointerEvents).equals('none')
      await going()
      expect(outer()).not.equals(null)
      expect(scale()).lessThan(1)
      expect(opacity()).lessThan(1)
      expect(gone).equals(0)
      await wait(400)
      expect(outer()).equals(null)
      expect(gone).equals(1)
    })
  )

  it('turns back when it is on again while going', async () => {
    await prefer(false)
    await render(view(true))
    await wait(400)
    await render(view(false))
    await wait(30)
    await render(view(true, 'Again'))
    expect(host.textContent).equals('Again')
    await wait(400)
    expect(opacity()).equals(1)
    expect(scale()).equals(1)
    expect(gone).equals(0)
  })

  it('starts to shrink only once frames are drawn again, however long the choice holds them up', async () => {
    await prefer(false)
    await render(view(true))
    await wait(400)
    await render(view(false))
    // Longer than the whole shrink, as a phone redrawing the field can take.
    const until = performance.now() + 250
    while (performance.now() < until);
    const scales: number[] = []
    for (let frame = 0; frame < 6; frame++) {
      await act(async () => {
        await new Promise(resolve => requestAnimationFrame(resolve))
      })
      if (outer() != null) scales.push(scale())
    }
    // Full size until it starts, then on its way: how far on each frame finds
    // it depends on how long the frames are.
    expect(scales.slice(0, 2)).deep.equals([1, 1])
    const going = scales.filter(at => at > GROW_FROM && at < 1)
    expect(going.length).greaterThan(1)
    expect(going).deep.equals([...going].sort((a, b) => b - a))
    expect(gone).equals(0)
    await wait(400)
    expect(outer()).equals(null)
    expect(gone).equals(1)
  })

  it(
    'can still be seen once most of the shrink is done',
    steadily(async () => {
      await prefer(false)
      await render(view(true))
      await wait(400)
      await render(view(false))
      const seen: Array<{ scale: number; opacity: number }> = []
      while (outer() != null && seen.length < 200) {
        seen.push({ scale: scale(), opacity: opacity() })
        await act(async () => {
          await new Promise(resolve => setTimeout(resolve, 2))
        })
      }
      // How far along the shrink is, 1 before it and 0 at its end.
      const left = ({ scale }: { scale: number }): number => (scale - 0.3) / 0.7
      const late = seen.filter(at => left(at) > 0.02 && left(at) < 0.5)
      expect(late).not.deep.equals([])
      for (const at of late) expect(at.opacity).greaterThan(left(at))
    })
  )

  it('stays when it is on again before it began to shrink', async () => {
    await prefer(false)
    await render(view(true))
    await wait(400)
    await render(view(false))
    await render(view(true))
    await wait(400)
    expect(opacity()).equals(1)
    expect(scale()).equals(1)
    expect(gone).equals(0)
  })

  it(
    'only fades with Reduce Motion on',
    steadily(async () => {
      await prefer(true)
      await render(view(true))
      expect(opacity()).lessThan(0.5)
      expect(scale()).equals(1)
      // Seen on its way: the first look is before any frame is drawn.
      await wait(40)
      expect(opacity()).within(0.01, 0.99)
      expect(scale()).equals(1)
      await wait(400)
      expect(opacity()).equals(1)
      await render(view(false))
      await going()
      expect(outer()).not.equals(null)
      expect(scale()).equals(1)
      expect(opacity()).within(0.01, 0.99)
      await wait(400)
      expect(outer()).equals(null)
    })
  )
})
