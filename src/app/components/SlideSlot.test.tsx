/* eslint-disable @typescript-eslint/unbound-method -- Retain accessibility functions for restoration. */
import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AccessibilityInfo, Text } from 'react-native'

import { onSteadyClock } from '../../test/steadyClock'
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
  onSteadyClock()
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
    expect(margin()).greaterThan(-14)
    expect(margin()).lessThan(0)
    await wait(300)
    expect(width()).equals(48)
    expect(margin()).equals(0)
    expect(outer().style.opacity).equals('1')
  })

  it('says when it stands open, and not when it has closed', async function () {
    await prefer(false)
    let opened = 0
    const onOpened = (): void => {
      opened++
    }
    const told = (shown: boolean): React.ReactElement => (
      <SlideSlot shown={shown} width={48} onOpened={onOpened}>
        <Text>box</Text>
      </SlideSlot>
    )
    await render(told(false))
    await wait(250)
    await render(told(true))
    await wait(60)
    expect(opened).equals(0)
    await wait(300)
    expect(opened).equals(1)
    await render(told(false))
    await wait(300)
    expect(opened).equals(1)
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
})
