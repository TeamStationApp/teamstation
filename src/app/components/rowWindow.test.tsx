import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useRef } from 'react'
import {
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Platform,
  Text,
  View
} from 'react-native'

import { mount, text, unmount } from '../../test/gameFormDom'
import {
  type PagePlace,
  RowHeights,
  rowsNear,
  rowTops,
  usePagePlace,
  useRowsNear,
  useWatchedPlace
} from './rowWindow'

const rectAt = (top: number): DOMRect => ({
  x: 0,
  y: top,
  left: 0,
  top,
  right: 300,
  bottom: top + 600,
  width: 300,
  height: 600,
  toJSON: () => ''
})

describe('the rows near the screen', () => {
  afterEach(async () => {
    await unmount()
  })

  it('are those a sum of every height would give, wherever the page stands', () => {
    const heights = Array.from({ length: 137 }, (_, i) => 20 + ((i * 37) % 60))
    const tops = rowTops(heights)
    const total = tops[heights.length]
    for (let offset = -900; offset < total + 900; offset += 61) {
      const at = Math.max(0, Math.min(offset, total - 500))
      const near = heights.flatMap((height, i) =>
        tops[i] + height > at - 1000 && tops[i] < at + 1500 ? [i] : []
      )
      expect(rowsNear(tops, offset, 500), String(offset)).deep.eq({
        from: Math.floor(near[0] / 10) * 10,
        to: Math.ceil((near[near.length - 1] + 1) / 10) * 10
      })
    }
  })

  it('keep a height once laid out, and lend it to those like it', () => {
    const heights = new RowHeights(60)
    expect(heights.of('ted', true)).eq(60)
    heights.set('ted', true, 0)
    expect(heights.changes).eq(0)
    heights.set('ted', true, 72)
    heights.set('ted', true, 72)
    expect(heights.changes).eq(1)
    expect(heights.of('hank', true)).eq(72)
    expect(heights.of('hank', false)).eq(60)
    // A taller one changes its own height alone.
    heights.set('babe', true, 90)
    expect(heights.of('babe', true)).eq(90)
    expect(heights.of('hank', true)).eq(72)
  })

  it('takes those not laid out to be as high as most of the first block, whichever came first', () => {
    const heights = new RowHeights(60)
    heights.set('tall', false, 109)
    for (let at = 0; at < 9; at++) heights.set('short' + at, false, 67)
    expect(heights.of('far', false)).eq(67)
    // The block is in: however many taller ones follow, the guess stays.
    for (let at = 0; at < 30; at++) heights.set('later' + at, false, 109)
    expect(heights.of('far', false)).eq(67)
    expect(heights.of('later3', false)).eq(109)
  })

  it('are drawn again only as a scroll needs others, or once heights changed', async () => {
    let past = 0
    let scroll = (): void => undefined
    let draws = 0
    const stopped: string[] = []
    const place: PagePlace = {
      past: () => past,
      watch: scrolled => {
        scroll = scrolled
        return () => stopped.push('stopped')
      }
    }
    const heights = new RowHeights(100)
    const list = Array.from({ length: 200 }, () => 100)
    function Rows(): React.ReactElement {
      const { near, scrolled } = useRowsNear(list, heights, place.past)
      useWatchedPlace(place, scrolled)
      draws++
      return <Text>{`rows ${near.from} to ${near.to}`}</Text>
    }
    await mount(<Rows />)
    expect(text()).contains('rows 0 to')
    const first = draws
    const to = async (at: number): Promise<void> => {
      past = at
      await act(async () => {
        scroll()
      })
    }
    await to(5)
    expect(draws).eq(first)
    await to(9000)
    expect(draws).eq(first + 1)
    expect(text()).not.contains('rows 0 to')
    heights.set('ted', true, 80)
    await to(9001)
    expect(draws).eq(first + 2)
    await unmount()
    expect(stopped).deep.eq(['stopped'])
  })

  const scrollerNode = document.createElement('div')
  scrollerNode.getBoundingClientRect = () => rectAt(90)
  /** Shows a page around a block, and hands out how it stands over it. */
  async function page(): Promise<
    ReturnType<typeof usePagePlace> & { remount: () => void }
  > {
    let held: ReturnType<typeof usePagePlace> | undefined
    let remount = (): void => undefined
    function Page(): React.ReactElement {
      const block = useRef<React.ComponentRef<typeof View>>(null)
      const scroller = useRef({ getScrollableNode: () => scrollerNode })
      held = usePagePlace(scroller, block)
      remount = () => {
        scroller.current = { getScrollableNode: () => scrollerNode }
      }
      return <View ref={block} testID="block" />
    }
    await mount(<Page />)
    return { ...held!, remount }
  }

  it('measures a browser’s page and block when it is asked', async () => {
    const { place } = await page()
    const block = document.querySelector('[data-testid="block"]')!
    block.getBoundingClientRect = () => rectAt(-310)
    expect(place.past()).eq(400)
    await unmount()
    expect(place.past()).eq(0)
  })

  it('goes by a phone’s scroll and layout events, and tells who watches', async () => {
    const os = Platform.OS
    const { place, handleScroll, handleLayout, remount } = await page()
    let told = 0
    const stop = place.watch(() => told++)
    Platform.OS = 'ios'
    try {
      handleLayout({
        nativeEvent: { layout: { x: 0, y: 250, width: 300, height: 9000 } }
      } as unknown as LayoutChangeEvent)
      expect(place.past()).eq(-250)
      handleScroll({
        nativeEvent: { contentOffset: { x: 0, y: 1000 } }
      } as unknown as NativeSyntheticEvent<NativeScrollEvent>)
      expect(place.past()).eq(750)
      expect(told).eq(2)
      stop()
      handleScroll({
        nativeEvent: { contentOffset: { x: 0, y: 0 } }
      } as unknown as NativeSyntheticEvent<NativeScrollEvent>)
      expect(told).eq(2)
      // Left far down and opened again, the page has a new scroller, at its
      // top until that one scrolls.
      const scrolls = (y: number): void => {
        handleScroll({
          nativeEvent: { contentOffset: { x: 0, y } }
        } as unknown as NativeSyntheticEvent<NativeScrollEvent>)
      }
      scrolls(5000)
      expect(place.past()).eq(4750)
      remount()
      expect(place.past()).eq(-250)
      scrolls(600)
      expect(place.past()).eq(350)
    } finally {
      Platform.OS = os
    }
  })
})
