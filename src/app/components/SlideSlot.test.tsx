/* eslint-disable @typescript-eslint/unbound-method -- Retain accessibility functions for restoration. */
import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useLayoutEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AccessibilityInfo, Text } from 'react-native'
import { type SharedValue, useSharedValue } from 'react-native-reanimated'

import {
  type FrameClock,
  installFrameClock,
  realFramesDone
} from '../../test/frameClock'
import { motionSwitch } from '../../test/gameFormDom'
import { SlideSlot } from './SlideSlot'

const query = AccessibilityInfo.isReduceMotionEnabled
const subscribe = AccessibilityInfo.addEventListener
let root: Root | undefined
let host: HTMLDivElement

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

/** Answers Reduce Motion as asked; a slot drawn after this starts from it. */
async function prefer(reduced: boolean): Promise<void> {
  AccessibilityInfo.isReduceMotionEnabled = async () => reduced
  AccessibilityInfo.addEventListener = () => ({ remove: () => undefined })
  await render(
    <SlideSlot key="settling" shown={false} width={48}>
      {null}
    </SlideSlot>
  )
  await wait(0)
  await act(async () => {
    root!.unmount()
  })
  root = undefined
}

const slot = (shown: boolean): React.ReactElement => (
  <SlideSlot shown={shown} width={48} gapBefore={14}>
    <Text>box</Text>
  </SlideSlot>
)
const outer = (): HTMLElement =>
  host.querySelector<HTMLElement>('[data-testid="slide-slot"]')!
const width = (): number => parseFloat(outer().style.width)
const margin = (): number => parseFloat(outer().style.marginLeft)
const child = (): boolean => (host.textContent ?? '').includes('box')

afterEach(async () => {
  AccessibilityInfo.isReduceMotionEnabled = query
  AccessibilityInfo.addEventListener = subscribe
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  host?.remove()
})

describe('SlideSlot', function () {
  it('stands where it is first drawn, with no timing', async function () {
    await prefer(false)
    await render(slot(true))
    expect(width()).equals(48)
    expect(margin()).equals(0)
    expect(child()).equals(true)
    await act(async () => {
      root!.unmount()
    })
    root = undefined
    await render(slot(false))
    expect(width()).equals(0)
    expect(margin()).equals(-14)
    expect(child()).equals(false)
    expect(outer().getAttribute('aria-hidden')).equals('true')
    expect(getComputedStyle(outer()).pointerEvents).equals('none')
  })

  it('slides its width and margin open, and closed, hidden at once and its child dropped once closed', async function () {
    await prefer(false)
    await render(slot(true))
    await render(slot(false))
    // Hidden from touch and screen readers from the moment it turns off.
    expect(outer().getAttribute('aria-hidden')).equals('true')
    expect(getComputedStyle(outer()).pointerEvents).equals('none')
    await wait(60)
    expect(width()).greaterThan(0)
    expect(width()).lessThan(48)
    expect(margin()).lessThan(0)
    expect(margin()).greaterThan(-14)
    // Still drawn while it closes, at its own width inside.
    expect(child()).equals(true)
    expect(
      getComputedStyle(outer().firstElementChild as HTMLElement).width
    ).equals('48px')
    await wait(300)
    expect(width()).equals(0)
    expect(margin()).equals(-14)
    expect(child()).equals(false)
    await render(slot(true))
    expect(child()).equals(true)
    await wait(60)
    expect(width()).greaterThan(0)
    expect(width()).lessThan(48)
    await wait(300)
    expect(width()).equals(48)
    expect(margin()).equals(0)
    expect(outer().style.opacity).equals('1')
  })

  it('under Reduce Motion sets width and margin at once and only fades', async function () {
    await prefer(true)
    await render(slot(true))
    await render(slot(false))
    await wait(20)
    expect(width()).equals(0)
    expect(margin()).equals(-14)
    const fading = parseFloat(outer().style.opacity)
    expect(fading).greaterThan(0)
    expect(fading).lessThan(1)
    await wait(300)
    expect(outer().style.opacity).equals('0')
    expect(child()).equals(false)
  })

  it('clips its child in the very render that closes it under Reduce Motion', async function () {
    await prefer(true)
    await render(slot(true))
    await wait(20)
    expect(outer().style.overflowX).equals('visible')
    const drawn: string[] = []
    function Seen(): null {
      useLayoutEffect(() => {
        drawn.push(`${outer().style.width} ${outer().style.overflowX}`)
      })
      return null
    }
    await render(
      <SlideSlot shown={false} width={48} gapBefore={14}>
        <Text>box</Text>
        <Seen />
      </SlideSlot>
    )
    expect(drawn[0]).equals('0px hidden')
  })

  it('keeps its size as Reduce Motion is turned off, open or closed, and slides from it', async function () {
    await prefer(true)
    const turn = motionSwitch()
    await render(slot(false))
    await wait(0)
    for (const [shown, wide, before] of [
      [true, 48, 0],
      [false, 0, -14]
    ] as const) {
      await turn(true)
      await render(slot(shown))
      await wait(300)
      await turn(false)
      await wait(20)
      expect(width()).equals(wide)
      expect(margin()).equals(before)
      await render(slot(shown))
      expect(width()).equals(wide)
    }
    await render(slot(true))
    await wait(60)
    expect(width()).greaterThan(0)
    expect(width()).lessThan(48)
    await wait(300)
    expect(width()).equals(48)
    expect(margin()).equals(0)
    expect(outer().style.overflowX).equals('visible')
  })

  it('with no width is as wide as its child, then slides closed from the width given', async function () {
    await prefer(false)
    await render(
      <SlideSlot shown>
        <Text>box</Text>
      </SlideSlot>
    )
    const node = outer()
    expect(node.style.width).equals('auto')
    await render(slot(false))
    expect(outer()).equals(node)
    await wait(60)
    expect(width()).greaterThan(0)
    expect(width()).lessThan(48)
    await wait(300)
    expect(width()).equals(0)
    expect(child()).equals(false)
  })

  it('sits where it is told across its row', async function () {
    await prefer(false)
    await render(
      <SlideSlot shown width={48} alignSelf="flex-start">
        <Text>box</Text>
      </SlideSlot>
    )
    expect(outer().style.alignSelf).equals('flex-start')
  })

  describe('with a height, an open margin and a progress of its host', function () {
    let clock: FrameClock | undefined
    let progress: SharedValue<number>
    afterEach(() => {
      clock?.restore()
      clock = undefined
    })
    function Host({ shown }: { shown: boolean }): React.ReactElement {
      progress = useSharedValue(shown ? 1 : 0)
      return (
        <SlideSlot
          shown={shown}
          width={48}
          height={40}
          openMargin={-8}
          progress={progress}
        >
          <Text>box</Text>
        </SlideSlot>
      )
    }
    const height = (): number => parseFloat(outer().style.height)
    const inReach = (): boolean =>
      outer().getAttribute('aria-hidden') !== 'true' &&
      !outer().hasAttribute('inert')
    const step = async (ms: number): Promise<void> => {
      await act(async () => {
        clock!.advance(ms)
      })
    }
    /** All three are one share of their open size, which the host reads. */
    function together(): number {
      const share = width() / 48
      expect(share).within(0, 1)
      expect(height()).closeTo(40 * share, 0.01)
      expect(margin()).closeTo(-8 * share, 0.01)
      expect(progress.value).closeTo(share, 0.0001)
      return share
    }

    it('moves its height and margin with its width, from where it is, and its host with them', async function () {
      await prefer(false)
      await render(<Host shown={false} />)
      expect(together()).equals(0)
      expect(child()).equals(false)
      await act(realFramesDone)
      clock = installFrameClock(performance.now())
      await render(<Host shown />)
      expect(together()).equals(0)
      const opening: number[] = []
      for (let at = 0; at < 208; at += 16) {
        await step(16)
        opening.push(together())
      }
      expect(opening).deep.equals([...opening].sort((a, b) => a - b))
      expect(opening[4]).greaterThan(0).and.lessThan(1)
      await step(16)
      expect(together()).equals(1)
      // Closing, its child is out of reach at once, and turned on again it
      // goes on from where it is.
      await render(<Host shown={false} />)
      expect(inReach()).equals(false)
      await step(64)
      const part = together()
      expect(part).greaterThan(0).and.lessThan(1)
      await render(<Host shown />)
      expect(together()).equals(part)
      expect(inReach()).equals(true)
      await step(16)
      expect(together()).within(part, 1)
      await step(240)
      expect(together()).equals(1)
      await render(<Host shown={false} />)
      await step(96)
      expect(child()).equals(true)
      await step(112)
      expect(together()).equals(0)
      await wait(0)
      expect(child()).equals(false)
    })

    it('holds the height it is given, open or closed, until it is given none', async function () {
      await prefer(false)
      const slot = (
        shown: boolean,
        heldHeight?: number
      ): React.ReactElement => (
        <SlideSlot shown={shown} width={48} height={40} heldHeight={heldHeight}>
          <Text>box</Text>
        </SlideSlot>
      )
      await render(slot(true, 40))
      await act(realFramesDone)
      clock = installFrameClock(performance.now())
      await render(slot(false, 40))
      await step(80)
      expect(width()).greaterThan(0).and.lessThan(48)
      expect(height()).equals(40)
      await step(112)
      expect(width()).equals(0)
      expect(height()).equals(40)
      // A taller one is eased to, and back from as the slot opens.
      await render(slot(false, 52))
      await step(80)
      expect(height()).greaterThan(40).and.lessThan(52)
      await step(208)
      expect(height()).equals(52)
      await render(slot(true, 40))
      await step(80)
      expect(height()).greaterThan(40).and.lessThan(52)
      await step(208)
      expect(height()).equals(40)
      await render(slot(false, 40))
      await step(192)
      await render(slot(false))
      await step(80)
      expect(width()).equals(0)
      expect(height()).greaterThan(0).and.lessThan(40)
      await step(112)
      expect(height()).equals(0)
      // At least the child's own, at once.
      await render(slot(true, 40))
      await step(48)
      expect(width()).greaterThan(0).and.lessThan(48)
      expect(height()).equals(40)
    })

    it('closes to the height its row has anyway, no lower', async function () {
      await prefer(false)
      const slot = (shown: boolean): React.ReactElement => (
        <SlideSlot shown={shown} width={48} height={40} closedHeight={30}>
          <Text>box</Text>
        </SlideSlot>
      )
      await render(slot(true))
      await act(realFramesDone)
      clock = installFrameClock(performance.now())
      await render(slot(false))
      await step(64)
      expect(width()).greaterThan(0).and.lessThan(48)
      expect(height()).closeTo(30 + (10 * width()) / 48, 0.01)
      await step(128)
      expect([width(), height()]).deep.equals([0, 30])
      await render(slot(true))
      await step(64)
      expect(height()).greaterThan(30).and.lessThan(40)
      await step(160)
      expect([width(), height()]).deep.equals([48, 40])
    })

    it('clips its child only while it moves, not once open', async function () {
      await prefer(false)
      await render(<Host shown={false} />)
      expect(outer().style.overflowX).equals('hidden')
      await act(realFramesDone)
      clock = installFrameClock(performance.now())
      await render(<Host shown />)
      await step(96)
      expect(outer().style.overflowX).equals('hidden')
      await step(128)
      expect(together()).equals(1)
      expect(outer().style.overflowX).equals('visible')
      await render(<Host shown={false} />)
      await step(32)
      expect(outer().style.overflowX).equals('hidden')
    })

    it('at its row’s end, fades out where it stood under Reduce Motion', async function () {
      await prefer(true)
      const atEnd = (shown: boolean): React.ReactElement => (
        <SlideSlot shown={shown} width={48} height={40} atRowEnd>
          <Text>box</Text>
        </SlideSlot>
      )
      await render(atEnd(true))
      await render(atEnd(false))
      await wait(20)
      expect(width()).equals(0)
      expect(outer().style.overflowX).equals('visible')
      const drawn = getComputedStyle(outer().firstElementChild!)
      expect(drawn.width).equals('48px')
      expect(drawn.marginLeft).equals('-48px')
      const fading = parseFloat(outer().style.opacity)
      expect(fading).greaterThan(0).and.lessThan(1)
      expect(outer().getAttribute('aria-hidden')).equals('true')
      await wait(300)
      expect(child()).equals(false)
    })

    it('is whole at once under Reduce Motion, and only fades', async function () {
      await prefer(true)
      await render(<Host shown={false} />)
      await render(<Host shown />)
      await wait(20)
      expect(together()).equals(1)
      const fading = parseFloat(outer().style.opacity)
      expect(fading).greaterThan(0).and.lessThan(1)
      await wait(300)
      expect(outer().style.opacity).equals('1')
    })
  })
})
