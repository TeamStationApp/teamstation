import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { useRef } from 'react'
import { Platform, View } from 'react-native'

import { mount, redraw, settle, unmount } from '../../test/gameFormDom'
import { onSteadyClock } from '../../test/steadyClock'
import { ENTER_MS, STALL_MS } from '../components/stateMotion'
import type { RosterPageScroll } from '../scoring/RosterDragContext'
import { useBoardPlace } from './boardPlace'

/** The page's top edge in the window, under the header. */
const EDGE = 56
const HOLD_MS = ENTER_MS + STALL_MS

/** Where each block's bottom stands in the window, by its test id. */
type Bottoms = Record<string, number>

let scroller: HTMLElement
/** Where the pool stands in the page, whatever its offset. */
let pool: number
let observers: Array<{ tell: () => void; live: boolean }>

const box = (top: number, bottom: number): DOMRect =>
  ({ top, bottom, height: bottom - top }) as unknown as DOMRect

function place(bottoms: Bottoms): void {
  scroller.replaceChildren()
  const content = document.createElement('div')
  content.getBoundingClientRect = () => box(EDGE - scroller.scrollTop, 0)
  for (const [id, bottom] of Object.entries(bottoms)) {
    const block = document.createElement('div')
    block.setAttribute('data-testid', id)
    block.getBoundingClientRect = () => box(bottom - 40, bottom)
    content.append(block)
  }
  scroller.append(content)
}

function Board({ version }: { version?: number }): React.ReactElement {
  const anchor = useRef<React.ComponentRef<typeof View>>(null)
  const page = {
    scrollProps: { ref: { current: { getScrollableNode: () => scroller } } }
  } as unknown as RosterPageScroll
  useBoardPlace(page, anchor, version)
  return (
    <View
      ref={node => {
        anchor.current = node
        if (node != null)
          (node as unknown as HTMLElement).getBoundingClientRect = () =>
            box(EDGE + pool - scroller.scrollTop, 0)
      }}
    />
  )
}

/** The pool moves to `at` in the page, and the page's observers are told. */
function poolTo(at: number): void {
  pool = at
  for (const { tell, live } of observers) if (live) tell()
}

describe('where a draft page stands as its board changes', function () {
  onSteadyClock()
  const real = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver')
  const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!
  beforeEach(function () {
    observers = []
    pool = 600
    scroller = document.createElement('div')
    scroller.getBoundingClientRect = () => box(EDGE, 800)
    scroller.scrollTop = 500
    Object.defineProperty(globalThis, 'ResizeObserver', {
      configurable: true,
      value: class {
        private readonly mine: { tell: () => void; live: boolean }
        constructor(tell: () => void) {
          this.mine = { tell, live: true }
          observers.push(this.mine)
        }

        observe(): void {}

        disconnect(): void {
          this.mine.live = false
        }
      }
    })
  })
  afterEach(async function () {
    await unmount()
    Object.defineProperty(Platform, 'OS', os)
    if (real == null) Reflect.deleteProperty(globalThis, 'ResizeObserver')
    else Object.defineProperty(globalThis, 'ResizeObserver', real)
  })
  const held = (): boolean => scroller.style.overflowAnchor === 'none'

  for (const [what, bottoms] of [
    ['the commands', { 'draft-started-block': 80 }],
    [
      'the your-turn card',
      { 'draft-started-block': 20, 'draft-your-turn-motion': 57 }
    ]
  ] as Array<[string, Bottoms]>)
    it(`keeps its offset with ${what} at the top edge`, async function () {
      place({ ...bottoms, 'draft-pool-row-1': 200 })
      await mount(<Board version={1} />)
      expect(held()).eq(false)
      await redraw(<Board version={2} />)
      expect(held()).eq(true)
      poolTo(400)
      expect(scroller.scrollTop).eq(500)
      await settle(HOLD_MS + 50)
      expect(held()).eq(false)
    })

  it('keeps the pool in place with those blocks past the edge', async function () {
    place({
      'draft-started-block': 56,
      'draft-pool-row-1': 100,
      'draft-pool-table': 300
    })
    await mount(<Board version={1} />)
    await redraw(<Board version={2} />)
    expect(held()).eq(true)
    poolTo(520)
    expect(scroller.scrollTop).eq(420)
    await settle(HOLD_MS + 50)
    expect(held()).eq(false)
    poolTo(600)
    expect(scroller.scrollTop).eq(420)
  })

  it('keeps an empty pool in place, and what is under the picks once all of it is past the edge', async function () {
    place({ 'draft-started-block': 0, 'draft-pool-table': 90 })
    await mount(<Board version={1} />)
    await redraw(<Board version={2} />)
    poolTo(520)
    expect(scroller.scrollTop).eq(420)
    await settle(HOLD_MS + 50)
    let settings = 700
    place({
      'draft-started-block': 0,
      'draft-pool-row-1': 40,
      'draft-pool-table': 56,
      'draft-settings': 740
    })
    scroller.querySelector(
      '[data-testid="draft-settings"]'
    )!.getBoundingClientRect = () => box(settings - scroller.scrollTop, 0)
    await redraw(<Board version={3} />)
    expect(held()).eq(true)
    settings = 730
    poolTo(400)
    expect(scroller.scrollTop).eq(450)
  })

  it('only keeps the browser from moving a page with nothing under the picks', async function () {
    place({ 'draft-started-block': 0, 'draft-pool-table': 56 })
    await mount(<Board version={1} />)
    await redraw(<Board version={2} />)
    expect(held()).eq(true)
    expect(observers).deep.eq([])
  })

  it('leaves a page scrolled into the pool’s rows to the browser', async function () {
    place({
      'draft-started-block': -300,
      'draft-pool-row-1': 56,
      'draft-pool-row-2': 120,
      'draft-pool-table': 800
    })
    await mount(<Board version={1} />)
    await redraw(<Board version={2} />)
    expect(held()).eq(false)
    expect(observers).deep.eq([])
  })

  it('starts anew for a change made while it holds, and lets go with the page', async function () {
    place({
      'draft-started-block': 0,
      'draft-pool-row-1': 100,
      'draft-pool-table': 300
    })
    await mount(<Board version={1} />)
    await redraw(<Board version={2} />)
    await settle(HOLD_MS - 400)
    await redraw(<Board version={3} />)
    expect(observers.map(one => one.live)).deep.eq([false, true])
    await settle(600)
    expect(held()).eq(true)
    await unmount()
    expect(held()).eq(false)
    expect(observers.map(one => one.live)).deep.eq([false, false])
  })

  it('does nothing for a draft that starts, for the same board, or on a phone', async function () {
    place({ 'draft-started-block': 80 })
    await mount(<Board />)
    await redraw(<Board version={1} />)
    await redraw(<Board version={1} />)
    expect(held()).eq(false)
    Object.defineProperty(Platform, 'OS', { ...os, value: 'ios' })
    await redraw(<Board version={2} />)
    expect(held()).eq(false)
  })
})
