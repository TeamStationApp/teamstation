import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { type LayoutChangeEvent, Platform, Text, View } from 'react-native'
import Animated from 'react-native-reanimated'

import { mountAssessment } from '../../test/assessmentUiHarness'
import { slideEasing } from './RosterDrag'
import {
  RosterDragGroup,
  type RosterPageScroll,
  useRosterGesture,
  useRosterPageScroll
} from './RosterDragContext'
import type { RosterGesture } from './rosterGesture'

let close: (() => Promise<void>) | undefined
afterEach(async () => {
  await close?.()
  close = undefined
})

const pause = async (ms: number): Promise<void> => {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}

/** A page of the hook's, holding a drag group, that hands the page out. */
function Page({
  onPage
}: {
  onPage: (page: RosterPageScroll) => void
}): React.ReactElement {
  const page = useRosterPageScroll('test-page')
  onPage(page)
  return (
    <Animated.ScrollView {...page.scrollProps} testID="test-page">
      <RosterDragGroup pageScroll={page}>
        <Text>Rows</Text>
      </RosterDragGroup>
      <Text style={{ height: 2000 }}>Below</Text>
    </Animated.ScrollView>
  )
}

describe('a drag list’s page scroll', function () {
  async function mount(): Promise<{
    page: () => RosterPageScroll
    node: HTMLElement
  }> {
    let latest: RosterPageScroll | undefined
    close = await mountAssessment(
      <Page
        onPage={page => {
          latest = page
        }}
      />
    )
    const node = document.querySelector<HTMLElement>(
      '[data-testid="test-page"]'
    )!
    // JSDOM lays nothing out: the page is 500 px tall, its content 2000.
    Object.defineProperty(node, 'scrollHeight', { value: 2000 })
    Object.defineProperty(node, 'clientHeight', { value: 500 })
    const layout = {
      nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 500 } }
    }
    await act(async () => {
      latest!.scrollProps.onLayout(layout as unknown as LayoutChangeEvent)
      latest!.scrollProps.onContentSizeChange(390, 2000)
    })
    return { page: () => latest!, node }
  }

  it('measures the page, and steps it within its content', async function () {
    const { page, node } = await mount()
    expect(await page().scroll.measure()).deep.equals({
      x: 0,
      y: 0,
      width: 0,
      height: 0
    })
    expect(page().scroll.edge).equals('past')
    page().scroll.scroll(120)
    expect(page().scroll.offset?.()).equals(120)
    expect(node.scrollTop).equals(120)
    page().scroll.scroll(-500)
    expect(page().scroll.offset?.()).equals(0)
    page().scroll.scroll(5000)
    // The content's end: 2000 less the 500 in view.
    expect(page().scroll.offset?.()).equals(1500)
  })

  it('reads where the page stands, though no scroll was heard', async function () {
    const { page, node } = await mount()
    node.scrollTop = 300
    expect(page().scroll.offset?.()).equals(300)
    await act(async () => {
      page().setHeld(true)
    })
    expect(page().scroll.offset?.()).equals(300)
    await act(async () => {
      page().setHeld(false)
    })
  })

  it('glides at the speed it is given only while a row is held, and stops on letting go', async function () {
    const { page, node } = await mount()
    expect(page().scrollProps.scrollEnabled).equals(true)
    page().scroll.setVelocity?.(150)
    await pause(200)
    // Not held: no frame moves it.
    expect(page().scroll.offset?.()).equals(0)
    await act(async () => {
      page().setHeld(true)
    })
    expect(page().scrollProps.scrollEnabled).equals(false)
    page().scroll.setVelocity?.(150)
    await pause(400)
    const glided = page().scroll.offset?.() ?? 0
    expect(glided).greaterThan(10)
    expect(glided).lessThan(150)
    expect(Math.abs(node.scrollTop - glided)).lessThan(1)
    // Upward, back to the top and no further.
    page().scroll.setVelocity?.(-150)
    await pause(600)
    expect(page().scroll.offset?.()).equals(0)
    page().scroll.setVelocity?.(150)
    await act(async () => {
      page().setHeld(false)
    })
    const left = page().scroll.offset?.() ?? 0
    await pause(200)
    expect(page().scroll.offset?.()).equals(left)
    expect(page().scrollProps.scrollEnabled).equals(true)
  })

  it('glides on the UI thread on the phone apps, within the page’s content', async function () {
    const platform = Platform as { OS: string }
    const previous = platform.OS
    platform.OS = 'ios'
    try {
      const { page } = await mount()
      await act(async () => {
        page().setHeld(true)
      })
      // Held with no speed: the frame leaves the page where it is.
      await pause(100)
      expect(page().scroll.offset?.()).equals(0)
      page().scroll.setVelocity?.(1500)
      await pause(400)
      const glided = page().scroll.offset?.() ?? 0
      expect(glided).greaterThan(10)
      // Taken to the content's end, it stops there.
      page().scroll.scroll(5000)
      expect(page().scroll.offset?.()).equals(1500)
      await pause(100)
      expect(page().scroll.offset?.()).equals(1500)
      await act(async () => {
        page().setHeld(false)
      })
    } finally {
      platform.OS = previous
    }
  })
})

describe('a drag list without a page', function () {
  /** Every component React drew under `node`, newest props first. */
  function fibers(node: Element): Array<{
    type: unknown
    memoizedProps: Record<string, unknown> | null
  }> {
    const key = Object.keys(node).find(one => one.startsWith('__reactFiber'))!
    interface Fiber {
      type: unknown
      memoizedProps: Record<string, unknown> | null
      child: Fiber | null
      sibling: Fiber | null
      return: Fiber | null
    }
    let fiber = (node as unknown as Record<string, Fiber>)[key]
    while (fiber.return != null) fiber = fiber.return
    const all: Fiber[] = []
    const visit = (one: Fiber | null): void => {
      for (let child = one; child != null; child = child.sibling) {
        all.push(child)
        visit(child.child)
      }
    }
    visit(fiber)
    return all
  }

  it('measures where it is drawn when laid out, and draws a lifted card from there', async function () {
    let engine: RosterGesture | undefined
    function Rows(): React.ReactElement {
      engine = useRosterGesture()
      return <Text testID="rows">Rows</Text>
    }
    close = await mountAssessment(
      <RosterDragGroup>
        <Rows />
      </RosterDragGroup>
    )
    const rows = document.querySelector('[data-testid="rows"]')!
    const group = fibers(rows).find(
      one =>
        one.type === View &&
        one.memoizedProps?.collapsable === false &&
        typeof one.memoizedProps?.onLayout === 'function'
    )!
    // The group's box, where JSDOM lays nothing out.
    const box = rows.parentElement!
    const at = (x: number, y: number): DOMRect => {
      const rect: Pick<
        DOMRect,
        'x' | 'y' | 'left' | 'top' | 'width' | 'height'
      > = { x, y, left: x, top: y, width: 300, height: 200 }
      return rect as DOMRect
    }
    box.getBoundingClientRect = () => at(12, 40)
    await act(async () => {
      ;(group.memoizedProps!.onLayout as () => void)()
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    engine!.sources.set('card', {
      measure: async () => ({ x: 20, y: 60, width: 100, height: 40 }),
      content: <Text>Lifted</Text>
    })
    // A lift publishes a preview, which measures the group again: where it
    // has not moved, the card is drawn from the same corner.
    await act(async () => {
      engine!.begin(1, 'Card', { x: 30, y: 70 }, 'card')
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    await pause(20)
    expect(
      document.querySelector<HTMLElement>('[data-testid="Roster dragged card"]')
        ?.style.left
    ).equals(`${30 - 12 - 10}px`)
    await act(async () => {
      engine!.cancel()
    })
    // Where the page has moved it since, from its new corner.
    box.getBoundingClientRect = () => at(16, 44)
    engine!.sources.set('card', {
      measure: async () => ({ x: 20, y: 60, width: 100, height: 40 }),
      content: <Text>Lifted</Text>
    })
    await act(async () => {
      engine!.begin(1, 'Card', { x: 30, y: 70 }, 'card')
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    await pause(20)
    const lifted = document.querySelector<HTMLElement>(
      '[data-testid="Roster dragged card"]'
    )
    expect(lifted?.textContent).equals('Lifted')
    // At the grab point, from the group's measured corner.
    expect(lifted?.style.left).equals(`${30 - 16 - 10}px`)
    expect(lifted?.style.top).equals(`${70 - 44 - 10}px`)
    await act(async () => {
      engine!.cancel()
    })
  })
})

describe('the keyboard-drop slide easing', function () {
  it('keeps every frame between the old and new places, even for a frame stamped before the slide started', function () {
    // A timing stepped on an earlier frame's stamp hands the easing a negative
    // time; unclamped, the ease-out of that is negative and throws the rows
    // past their old places for a frame (Q52).
    for (const t of [-0.5, -0.1, -0.01]) expect(slideEasing(t)).equals(0)
    expect(slideEasing(1.2)).equals(1)
    let last = 0
    for (let i = 0; i <= 20; i++) {
      const v = slideEasing(i / 20)
      expect(v).to.be.at.least(last)
      expect(v).to.be.within(0, 1)
      last = v
    }
    expect(slideEasing(0)).equals(0)
    expect(slideEasing(1)).equals(1)
  })
})
