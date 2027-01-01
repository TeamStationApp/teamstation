import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React from 'react'
import { Platform } from 'react-native'

import { mount, redraw, settle, unmount } from '../../test/gameFormDom'
import { onSteadyClock } from '../../test/steadyClock'
import { ENTER_MS, STALL_MS } from '../components/stateMotion'
import type { RosterPageScroll } from '../scoring/RosterDragContext'
import { BoardPlace } from './boardPlace'

/** The page's top edge in the window, under the header. */
const EDGE = 56
const HOLD_MS = ENTER_MS + STALL_MS

/** Where a block begins and ends in the page, whatever its offset. */
type Span = [from: number, to: number]

let scroller: HTMLElement
let content: HTMLElement
let blocks: Map<string, { node: HTMLElement; span: Span }>
let observers: Array<{ tell: () => void; live: boolean }>

const inWindow = ([from, to]: Span): DOMRect =>
  ({
    top: EDGE + from - scroller.scrollTop,
    bottom: EDGE + to - scroller.scrollTop,
    height: to - from
  }) as unknown as DOMRect

/** Draws the page's blocks, a pool row inside the pool's table. */
function place(spans: Record<string, Span>): void {
  scroller.replaceChildren()
  content = document.createElement('div')
  content.getBoundingClientRect = () => inWindow([0, 3000])
  scroller.append(content)
  blocks = new Map()
  for (const [id, span] of Object.entries(spans)) {
    const node = document.createElement('div')
    node.setAttribute('data-testid', id)
    const block = { node, span }
    node.getBoundingClientRect = () => inWindow(block.span)
    const table = blocks.get('draft-pool-table')?.node
    ;(id.startsWith('draft-pool-row-') ? table! : content).append(node)
    blocks.set(id, block)
  }
}

/** Tells the page's observers that something on it has changed its height. */
function resized(): void {
  for (const { tell, live } of observers) if (live) tell()
}

/** A block is now `by` px further down the page. */
function push(id: string, by: number): void {
  const block = blocks.get(id)!
  block.span = [block.span[0] + by, block.span[1] + by]
  resized()
}

/** Presses `key` on the page. */
function press(key: string): void {
  document.dispatchEvent(Object.assign(new window.Event('keydown'), { key }))
}

function Board({
  version,
  children
}: {
  version?: number
  children?: React.ReactNode
}): React.ReactElement {
  const page = {
    scrollProps: { ref: { current: { getScrollableNode: () => scroller } } }
  } as unknown as RosterPageScroll
  return (
    <>
      <BoardPlace page={page} version={version} />
      {children}
    </>
  )
}

describe('where a draft page stands as its board changes', function () {
  onSteadyClock()
  const real = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver')
  const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!
  beforeEach(function () {
    observers = []
    scroller = document.createElement('div')
    scroller.getBoundingClientRect = () =>
      ({ top: EDGE, bottom: 800 }) as unknown as DOMRect
    Object.defineProperty(scroller, 'scrollHeight', { value: 3000 })
    Object.defineProperty(scroller, 'clientHeight', { value: 744 })
    document.body.append(scroller)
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
    scroller.remove()
    Object.defineProperty(Platform, 'OS', os)
    if (real == null) Reflect.deleteProperty(globalThis, 'ResizeObserver')
    else Object.defineProperty(globalThis, 'ResizeObserver', real)
  })
  /** Whether the browser is told to leave the page where it is. */
  const held = (): boolean => content.style.overflowAnchor === 'none'
  /** The page's own blocks, the pool under them and the settings last. */
  const BOARD: Record<string, Span> = {
    'draft-started-block': [100, 300],
    'draft-your-turn-motion': [300, 400],
    'draft-pool-table': [600, 900],
    'draft-pool-row-1': [640, 700],
    'draft-pool-row-2': [700, 760],
    'draft-settings': [1300, 1800]
  }
  const change = async (offset: number): Promise<void> => {
    place(BOARD)
    scroller.scrollTop = offset
    await mount(<Board version={1} />)
    expect(held()).eq(false)
    await redraw(<Board version={2} />)
    expect(held()).eq(true)
    // The page itself is not told: the browser would go back to what it kept.
    expect(scroller.style.overflowAnchor).eq('')
  }

  for (const [what, offset] of [
    ['the commands', 280],
    ['the your-turn card', 399]
  ] as Array<[string, number]>)
    it(`keeps its offset with ${what} at the top edge`, async function () {
      await change(offset)
      push('draft-pool-table', -80)
      expect(scroller.scrollTop).eq(offset)
      await settle(HOLD_MS + 50)
      expect(held()).eq(false)
    })

  for (const [what, offset, still] of [
    ['the pool’s table, under Sort’s row,', 400, 'draft-pool-table'],
    ['the table with its first row at the edge', 640, 'draft-pool-table'],
    ['the first row on the screen', 650, 'draft-pool-row-1'],
    ['the next one once that is past the edge', 700, 'draft-pool-row-2'],
    ['the table with its last row past the edge', 800, 'draft-pool-table'],
    ['what is under the picks', 900, 'draft-settings']
  ] as Array<[string, number, string]>)
    it(`keeps ${what} in place`, async function () {
      await change(offset)
      push(still, 44)
      expect(scroller.scrollTop).eq(offset + 44)
      await settle(HOLD_MS + 50)
      expect(held()).eq(false)
      push(still, 44)
      expect(scroller.scrollTop).eq(offset + 44)
    })

  it('keeps an empty pool’s table in place', async function () {
    place({ 'draft-pool-table': [600, 900] })
    scroller.scrollTop = 650
    await mount(<Board version={1} />)
    await redraw(<Board version={2} />)
    push('draft-pool-table', -30)
    expect(scroller.scrollTop).eq(620)
  })

  it('tells the browser before a view after it leaves, which reads where it stands', async function () {
    place(BOARD)
    scroller.scrollTop = 650
    const seen: boolean[] = []
    const leaves = (): (() => void) => () => {
      seen.push(held())
    }
    await mount(
      <Board version={1}>
        <div>
          <i ref={leaves} />
        </div>
      </Board>
    )
    await redraw(
      <Board version={2}>
        <div />
      </Board>
    )
    expect(seen).deep.eq([true])
  })

  it('only keeps the browser from moving a page with nothing under the picks', async function () {
    place({ 'draft-pool-table': [0, 500] })
    scroller.scrollTop = 600
    await mount(<Board version={1} />)
    await redraw(<Board version={2} />)
    expect(held()).eq(true)
    expect(observers).deep.eq([])
  })

  it('gives way to a scroll of the person’s own, and does not take it back', async function () {
    await change(1000)
    // A key's or a flick's, under way as the board changed.
    scroller.scrollTop = 960
    push('draft-settings', 64)
    expect(scroller.scrollTop).eq(960)
    expect(observers.map(one => one.live)).deep.eq([false])
    // The browser is still told to leave it, until the change has eased.
    expect(held()).eq(true)
    await settle(HOLD_MS + 50)
    expect(held()).eq(false)
  })

  it('gives way to a key that scrolls, before the page has moved, and to no other', async function () {
    await change(1000)
    press('a')
    expect(observers.map(one => one.live)).deep.eq([true])
    press('PageUp')
    expect(observers.map(one => one.live)).deep.eq([false])
    push('draft-settings', 64)
    expect(scroller.scrollTop).eq(1000)
  })

  it('starts anew for a change made while it holds, and lets go with the page', async function () {
    await change(1000)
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
    place(BOARD)
    await mount(<Board />)
    await redraw(<Board version={1} />)
    await redraw(<Board version={1} />)
    expect(held()).eq(false)
    Object.defineProperty(Platform, 'OS', { ...os, value: 'ios' })
    await redraw(<Board version={2} />)
    expect(held()).eq(false)
  })
})
