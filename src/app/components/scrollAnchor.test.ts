import { expect } from 'chai'
import { describe, it } from 'mocha'

import { anchorShare, holdScrollAnchor } from './scrollAnchor'

interface Page {
  state: { above: number; below: number; offset: number }
  listeners: Map<string, () => void>
  scroller: { scrollTop: number }
  anchor: { isConnected: boolean }
  hold: () => () => void
  resize: (px: number) => void
  observed: () => number
  disconnected: () => boolean
  fire: () => void
}

/**
 * A page of one column: `above` px of content over the anchor, which the
 * page shows at its scroll offset, clamped to its top and its end as a
 * browser clamps it.
 */
function page(
  above: number,
  below: number,
  visible: number,
  share = 1,
  yields = false
): Page {
  const listeners = new Map<string, () => void>()
  const state = { above, below, offset: 0 }
  const max = (): number => Math.max(0, state.above + state.below - visible)
  const clamp = (): void => {
    state.offset = Math.min(max(), Math.max(0, state.offset))
  }
  const scroller = {
    get scrollTop(): number {
      return state.offset
    },
    set scrollTop(value: number) {
      state.offset = value
      clamp()
    },
    get scrollHeight(): number {
      return state.above + state.below
    },
    clientHeight: visible,
    firstElementChild: {
      children: [{}, {}],
      getBoundingClientRect: () => ({ top: -state.offset })
    },
    addEventListener: (type: string, listener: () => void): void => {
      listeners.set(type, listener)
    },
    removeEventListener: (type: string): void => {
      listeners.delete(type)
    }
  }
  const anchor = {
    isConnected: true,
    getBoundingClientRect: () => ({ top: state.above - state.offset })
  }
  let resized = (): void => {}
  let observed = 0
  let disconnected = false
  let timer: (() => void) | undefined
  const start = holdScrollAnchor.bind(
    null,
    scroller,
    anchor,
    { ms: 500, share, yields },
    onResize => {
      resized = onResize
      return {
        observe: () => {
          observed++
        },
        disconnect: () => {
          disconnected = true
        }
      }
    },
    run => {
      timer = run
      return () => {
        timer = undefined
      }
    }
  )
  return {
    state,
    listeners,
    scroller,
    anchor,
    hold: (): (() => void) => start(),
    /** The content above the anchor is now `px` high: laid out, then observed. */
    resize: (px: number): void => {
      state.above = px
      clamp()
      resized()
    },
    observed: () => observed,
    disconnected: () => disconnected,
    fire: () => timer?.()
  }
}

describe('holdScrollAnchor', function () {
  it('keeps the anchor in place while the content above it shrinks, with no wrong-way step', function () {
    const p = page(1600, 1700, 800)
    p.scroller.scrollTop = 1500
    expect(p.state.offset).eq(1500)
    p.hold()
    // The content and each of its children are watched.
    expect(p.observed()).eq(3)
    const tops: number[] = []
    for (const px of [1500, 1200, 900, 800, 760]) {
      p.resize(px)
      tops.push(px - p.state.offset)
    }
    expect(tops).deep.eq([100, 100, 100, 100, 100])
  })

  it('splits a change the offset cannot take along the swap, each side one way from the first step', function () {
    // Scrolled 300 px, over a change that takes 480 px from above: the
    // offset takes 300 / 480 of each step, the anchor the rest.
    const p = page(600, 900, 800, anchorShare(300, 480))
    p.scroller.scrollTop = 300
    p.hold()
    const offsets: number[] = []
    const tops: number[] = []
    for (const px of [552, 456, 312, 168, 120]) {
      p.resize(px)
      offsets.push(p.state.offset)
      tops.push(px - p.state.offset)
    }
    expect(offsets).deep.eq([270, 210, 120, 30, 0])
    expect(tops).deep.eq([282, 246, 192, 138, 120])
  })

  it('takes the whole change when the page is scrolled far enough', function () {
    expect(anchorShare(900, 480)).eq(1)
    expect(anchorShare(240, 480)).eq(0.5)
    expect(anchorShare(0, 480)).eq(0)
    expect(anchorShare(300, -40)).eq(1)
  })

  it('lets the anchor move once the page is at its top, always one way', function () {
    const p = page(600, 900, 800)
    p.scroller.scrollTop = 300
    p.hold()
    const tops: number[] = []
    for (const px of [500, 350, 200, 120]) {
      p.resize(px)
      tops.push(px - p.state.offset)
    }
    expect(tops).deep.eq([300, 300, 200, 120])
  })

  it('holds the anchor when the content above grows, too', function () {
    const p = page(400, 900, 800)
    p.scroller.scrollTop = 200
    p.hold()
    p.resize(700)
    expect(700 - p.state.offset).eq(200)
  })

  it('lets go on a wheel, a touch or a pointer, and when its time is up', function () {
    const p = page(1600, 1700, 800)
    p.scroller.scrollTop = 1500
    p.hold()
    expect([...p.listeners.keys()].sort()).deep.eq([
      'pointerdown',
      'touchstart',
      'wheel'
    ])
    p.listeners.get('wheel')!()
    expect(p.disconnected()).eq(true)
    expect(p.listeners.size).eq(0)
    // Let go, a resize no longer moves the page.
    const at = p.state.offset
    p.resize(1000)
    expect(p.state.offset).eq(at)

    const q = page(1600, 700, 800)
    q.hold()
    q.fire()
    expect(q.disconnected()).eq(true)
    expect(q.listeners.size).eq(0)
  })

  it('with `yields`, lets go of a page scrolled since it was left, but not of one pulled back to its end', function () {
    const p = page(1600, 700, 800, 1, true)
    p.scroller.scrollTop = 1500
    p.hold()
    // A wheel, a touch or a press that moves nothing is not one.
    expect(p.listeners.size).eq(0)
    // At its end, the shorter page is pulled back before it can follow.
    p.resize(1500)
    p.resize(1300)
    expect(1300 - p.state.offset).eq(100)
    expect(p.disconnected()).eq(false)
    p.scroller.scrollTop = 1000
    p.resize(1280)
    expect(p.state.offset).eq(1000)
    expect(p.disconnected()).eq(true)
    expect(p.listeners.size).eq(0)

    // Down as well, to the page's end too.
    const q = page(1600, 1700, 800, 1, true)
    q.scroller.scrollTop = 1500
    q.hold()
    q.scroller.scrollTop = 2500
    q.resize(1620)
    expect(q.state.offset).eq(2500)
  })

  it('with `yields`, lets go of an anchor taken off the page', function () {
    const p = page(1600, 1700, 800, 1, true)
    p.scroller.scrollTop = 1500
    p.hold()
    p.anchor.isConnected = false
    p.resize(900)
    expect(p.state.offset).eq(1500)
    expect(p.disconnected()).eq(true)
  })

  it('without it, goes on as before: a scroll it was not told of is overwritten', function () {
    const p = page(1600, 1700, 800)
    p.scroller.scrollTop = 1500
    p.hold()
    p.scroller.scrollTop = 1400
    p.resize(1580)
    expect(p.state.offset).eq(1480)
    expect(p.disconnected()).eq(false)
  })
})
