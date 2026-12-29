/* eslint-disable @typescript-eslint/unbound-method -- Retain accessibility functions for restoration. */
import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AccessibilityInfo } from 'react-native'

import { steadily } from '../../test/steadyClock'
import { GRIP_WIDTH, SortGrip } from './SortGrip'

const query = AccessibilityInfo.isReduceMotionEnabled
const subscribe = AccessibilityInfo.addEventListener
let root: Root | undefined
let host: HTMLDivElement

async function wait(ms: number): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}

/** Answers Reduce Motion as asked; a grip drawn after this starts from it. */
async function prefer(reduced: boolean): Promise<void> {
  AccessibilityInfo.isReduceMotionEnabled = async () => reduced
  AccessibilityInfo.addEventListener = () => ({ remove: () => undefined })
  await render(<SortGrip key="settling" shown={false} label="x" color="#000" />)
  await wait(0)
  await act(async () => {
    root!.unmount()
  })
  root = undefined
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

const grip = (shown: boolean): React.ReactElement => (
  <SortGrip shown={shown} label="Drag 12U" color="#555555" />
)
const outer = (): HTMLElement =>
  host.querySelector<HTMLElement>('[data-testid="sort-grip"]')!
const width = (): number => parseFloat(outer().style.width)
const handle = (): Element | null => host.querySelector('[data-roster-grip]')

afterEach(async () => {
  AccessibilityInfo.isReduceMotionEnabled = query
  AccessibilityInfo.addEventListener = subscribe
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  host?.remove()
})

describe('SortGrip', function () {
  it('takes no width, draws no grip and is hidden from touch and screen readers while not shown', async function () {
    await prefer(false)
    await render(grip(false))
    await wait(50)
    expect(width()).equals(0)
    expect(outer().style.opacity).equals('0')
    expect(handle()).equals(null)
    expect(outer().getAttribute('aria-hidden')).equals('true')
    expect(getComputedStyle(outer()).pointerEvents).equals('none')
  })

  it(
    'eases its width toward GRIP_WIDTH when shown and back to 0 when not',
    steadily(async function () {
      await prefer(false)
      await render(grip(false))
      await render(grip(true))
      expect(handle()).not.equals(null)
      expect(host.querySelector('[aria-label="Drag 12U"]')).not.equals(null)
      await wait(100)
      // On its way: neither hidden nor fully in.
      const midway = width()
      expect(midway).greaterThan(0)
      expect(midway).lessThan(GRIP_WIDTH)
      await wait(300)
      expect(width()).equals(GRIP_WIDTH)
      expect(outer().style.opacity).equals('1')
      expect(outer().getAttribute('aria-hidden')).not.equals('true')
      // The padding sits inside the eased width, so 0 is really 0.
      const inner = outer().firstElementChild as HTMLElement
      expect(getComputedStyle(inner).paddingLeft).equals('16px')
      expect(getComputedStyle(inner).width).equals(`${GRIP_WIDTH}px`)
      await render(grip(false))
      await wait(100)
      expect(width()).greaterThan(0)
      expect(width()).lessThan(GRIP_WIDTH)
      // Still drawn while it slides out.
      expect(handle()).not.equals(null)
      await wait(300)
      expect(width()).equals(0)
      expect(handle()).equals(null)
    })
  )

  it('is seen on its way in and out on a page slow to draw', async function () {
    await prefer(false)
    await render(grip(false))
    for (const shown of [true, false]) {
      await render(grip(shown))
      const partly: number[] = []
      for (let frame = 0; frame < 12; frame++) {
        await act(async () => {
          await new Promise(resolve => requestAnimationFrame(resolve))
          const share = width() / GRIP_WIDTH
          if (share > 0.05 && share < 0.95) partly.push(share)
          // As long as every row of a long list takes to be drawn again.
          const until = performance.now() + 60
          while (performance.now() < until);
        })
      }
      expect(partly.length, partly.join(' ')).at.least(3)
      expect(width()).equals(shown ? GRIP_WIDTH : 0)
    }
    expect(handle()).equals(null)
  })

  it('is set at once under Reduce Motion', async function () {
    await prefer(true)
    await render(grip(false))
    await render(grip(true))
    // A frame for the style, and no easing to wait for.
    await wait(20)
    expect(width()).equals(GRIP_WIDTH)
    expect(handle()).not.equals(null)
    await render(grip(false))
    await wait(20)
    expect(width()).equals(0)
    expect(handle()).equals(null)
  })

  it(
    'stands in at once when first drawn shown under Reduce Motion, and slides in otherwise',
    steadily(async function () {
      await prefer(true)
      await render(grip(true))
      expect(width()).equals(GRIP_WIDTH)
      await act(async () => {
        root!.unmount()
      })
      root = undefined
      await prefer(false)
      await render(grip(true))
      expect(width()).lessThan(GRIP_WIDTH)
      await wait(300)
      expect(width()).equals(GRIP_WIDTH)
    })
  )
})
