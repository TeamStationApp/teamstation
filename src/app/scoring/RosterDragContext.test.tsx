import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useState } from 'react'
import { type LayoutChangeEvent, Platform, Text, View } from 'react-native'

import { mountAssessment } from '../../test/assessmentUiHarness'
import { RosterDrag, slideEasing } from './RosterDrag'
import {
  RosterDragGroup,
  type RosterPageScroll,
  RosterPageScrollView,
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
    <RosterPageScrollView page={page} testID="test-page">
      <RosterDragGroup pageScroll={page}>
        <Text>Rows</Text>
      </RosterDragGroup>
      <Text style={{ height: 2000 }}>Below</Text>
    </RosterPageScrollView>
  )
}

describe('a drag list’s page scroll', function () {
  async function mount(): Promise<{
    page: () => RosterPageScroll
    node: HTMLElement
    renders: () => number
  }> {
    let latest: RosterPageScroll | undefined
    let renders = 0
    close = await mountAssessment(
      <Page
        onPage={page => {
          latest = page
          renders++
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
    return { page: () => latest!, node, renders: () => renders }
  }
  /** Whether the page can be swiped: RNW hides its overflow when not. */
  const scrolls = (node: HTMLElement): boolean =>
    getComputedStyle(node).overflowY !== 'hidden'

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
    expect(scrolls(node)).equals(true)
    page().scroll.setVelocity?.(150)
    await pause(200)
    // Not held: no frame moves it.
    expect(page().scroll.offset?.()).equals(0)
    await act(async () => {
      page().setHeld(true)
    })
    expect(page().isHeld()).equals(true)
    expect(scrolls(node)).equals(false)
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
    expect(page().isHeld()).equals(false)
    expect(scrolls(node)).equals(true)
  })

  it('holds the page still at a lift without drawing the page again', async function () {
    const { page, node, renders } = await mount()
    const before = renders()
    await act(async () => {
      page().setHeld(true)
    })
    // Only the scroll view hears the lift: the page and its rows are not
    // drawn again.
    expect(scrolls(node)).equals(false)
    expect(renders()).equals(before)
    let told = 0
    const stop = page().subscribeHeld(() => {
      told++
    })
    await act(async () => {
      page().setHeld(true)
      page().setHeld(false)
    })
    stop()
    // Told once, of the drop: a second lift of a held page changes nothing.
    expect(told).equals(1)
    expect(scrolls(node)).equals(true)
    expect(renders()).equals(before)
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

/** Where a lifted card's transform puts it, from its group's corner. */
function placed(card: HTMLElement | null | undefined): {
  x: number
  y: number
} {
  const transform = card?.style.transform ?? ''
  const read = (axis: 'X' | 'Y'): number => {
    const found = new RegExp(`translate${axis}\\((-?[\\d.]+)px\\)`).exec(
      transform
    )
    return Number(found?.[1] ?? NaN)
  }
  return { x: read('X'), y: read('Y') }
}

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
    await pause(50)
    expect(
      placed(
        document.querySelector<HTMLElement>(
          '[data-testid="Roster dragged card"]'
        )
      )
    ).deep.equals({ x: 30 - 12 - 10, y: 70 - 40 - 10 })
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
    await pause(50)
    const lifted = document.querySelector<HTMLElement>(
      '[data-testid="Roster dragged card"]'
    )
    expect(lifted?.textContent).equals('Lifted')
    // At the grab point, from the group's measured corner.
    expect(placed(lifted)).deep.equals({ x: 30 - 16 - 10, y: 70 - 44 - 10 })
    // Placed by its transform alone, from the group's own corner.
    expect(lifted?.style.left).equals('0px')
    expect(lifted?.style.top).equals('0px')
    // A move places the same card where the point has gone, at the same
    // grab.
    const drawn = lifted?.textContent
    await act(async () => {
      await engine!.move({ x: 90, y: 150 })
    })
    await pause(50)
    expect(placed(lifted)).deep.equals({ x: 90 - 16 - 10, y: 150 - 44 - 10 })
    expect(
      document.querySelector('[data-testid="Roster dragged card"]')
    ).equals(lifted)
    expect(lifted?.textContent).equals(drawn)
    await act(async () => {
      engine!.cancel()
    })
    expect(
      document.querySelector('[data-testid="Roster dragged card"]')
    ).equals(null)
  })

  it('runs no timer with nothing held, and ticks the edge scroll only from a lift to its drop', async function () {
    const timers = globalThis as unknown as {
      setInterval: typeof setInterval
      clearInterval: typeof clearInterval
    }
    const set = timers.setInterval
    const clear = timers.clearInterval
    // The intervals started and not yet cleared, by delay.
    const live = new Map<unknown, number>()
    timers.setInterval = ((handler: () => void, ms?: number) => {
      const id = set(handler, ms)
      live.set(id, ms ?? 0)
      return id
    }) as unknown as typeof setInterval
    timers.clearInterval = ((id: Parameters<typeof clearInterval>[0]) => {
      live.delete(id)
      clear(id)
    }) as unknown as typeof clearInterval
    const ticks = (): number =>
      [...live.values()].filter(delay => delay === 80).length
    try {
      let engine: RosterGesture | undefined
      function Rows(): React.ReactElement {
        engine = useRosterGesture()
        return <Text>Rows</Text>
      }
      close = await mountAssessment(
        <RosterDragGroup>
          <Rows />
        </RosterDragGroup>
      )
      await pause(20)
      expect(ticks()).equals(0)
      // A list whose top band steps it up while a moved card is over it.
      const steps: number[] = []
      engine!.scrolls.set('list', {
        measure: async () => ({ x: 0, y: 0, width: 300, height: 400 }),
        scroll: delta => {
          steps.push(delta)
        }
      })
      await act(async () => {
        engine!.begin(1, 'Card', { x: 30, y: 200 })
      })
      expect(ticks()).equals(1)
      // A second lift cancels the first and still ticks once.
      await act(async () => {
        engine!.begin(1, 'Card', { x: 30, y: 200 })
        await engine!.move({ x: 30, y: 4 })
      })
      expect(ticks()).equals(1)
      await pause(200)
      expect(steps.length).greaterThan(0)
      expect(steps.every(step => step === -18)).equals(true)
      // The drop stops the tick, and the list with it.
      await act(async () => {
        await engine!.release({ x: 30, y: 4 })
      })
      expect(ticks()).equals(0)
      const stepped = steps.length
      await pause(200)
      expect(steps.length).equals(stepped)
      // A group that goes while a card is held stops its tick.
      await act(async () => {
        engine!.begin(1, 'Card', { x: 30, y: 200 })
      })
      expect(ticks()).equals(1)
      await close()
      close = undefined
      expect(ticks()).equals(0)
      expect(engine!.active).equals(null)
    } finally {
      timers.setInterval = set
      timers.clearInterval = clear
    }
  })
})

describe('a drag group that tells of a held card', function () {
  let engine: RosterGesture | undefined
  function Rows({ rows }: { rows: number[] }): React.ReactElement {
    engine = useRosterGesture()
    return (
      <>
        {rows.map(id => (
          <RosterDrag
            key={id}
            playerId={id}
            label={`Reorder ${id}`}
            onReorder={() => undefined}
          >
            <Text>{id}</Text>
          </RosterDrag>
        ))}
      </>
    )
  }
  let show: (rows: number[]) => void = () => undefined
  function Group({
    onBusyChange
  }: {
    onBusyChange?: (busy: boolean) => void
  }): React.ReactElement {
    const [rows, setRows] = useState([1, 2])
    show = setRows
    return (
      // A new function at every draw: the last one is told.
      <RosterDragGroup
        onBusyChange={
          onBusyChange == null
            ? undefined
            : busy => {
                onBusyChange(busy)
              }
        }
      >
        <Rows rows={rows} />
      </RosterDragGroup>
    )
  }
  const press = async (key: string): Promise<void> => {
    await act(async () => {
      document
        .querySelector('[aria-label="Reorder 1"]')!
        .dispatchEvent(
          new window.KeyboardEvent('keydown', { key, bubbles: true })
        )
    })
  }
  const drag = async (): Promise<void> => {
    await act(async () => {
      engine!.begin(1, 'Card', { x: 30, y: 70 })
    })
  }

  it('tells of a drag, a keyboard grab, a drop, a cancel, and a row or a group gone with it', async function () {
    const told: boolean[] = []
    /** What has been told since the last look. */
    const heard = (): boolean[] => told.splice(0)
    close = await mountAssessment(
      <Group onBusyChange={busy => told.push(busy)} />
    )
    expect(heard()).deep.equals([])
    await drag()
    expect(heard()).deep.equals([true])
    await act(async () => {
      await engine!.release({ x: 30, y: 70 })
    })
    expect(heard()).deep.equals([false])
    await drag()
    await act(async () => {
      engine!.cancel()
    })
    expect(heard()).deep.equals([true, false])
    await press('Enter')
    expect(heard()).deep.equals([true])
    await press('ArrowDown')
    expect(heard()).deep.equals([])
    await press('Enter')
    expect(heard()).deep.equals([false])
    await press('Enter')
    await press('Escape')
    expect(heard()).deep.equals([true, false])
    // The grabbed row goes.
    await press('Enter')
    await act(async () => {
      show([2])
    })
    expect(heard()).deep.equals([true, false])
    // The whole list goes, with a card in the air.
    await drag()
    await close()
    close = undefined
    expect(heard()).deep.equals([true, false])
  })

  it('lets a card grabbed from the keyboard go as the focus leaves it, and not for a button of its own', async function () {
    const told: boolean[] = []
    close = await mountAssessment(
      <Group onBusyChange={busy => told.push(busy)} />
    )
    const card = document.querySelector<HTMLElement>(
      '[aria-label="Reorder 1"]'
    )!
    const inside = document.createElement('button')
    card.append(inside)
    const focus = async (to: HTMLElement): Promise<void> => {
      await act(async () => {
        to.focus()
      })
      expect(document.activeElement).equals(to)
    }
    await focus(card)
    await press('Enter')
    await press('ArrowDown')
    await focus(inside)
    await focus(card)
    expect(told.splice(0)).deep.equals([true])
    await focus(
      document.querySelector<HTMLElement>('[aria-label="Reorder 2"]')!
    )
    expect(told.splice(0)).deep.equals([false])
    expect(card.getAttribute('aria-description')).not.equals(
      'Grabbed. Arrow keys move; Enter drops; Escape cancels.'
    )
    // Focused again, it is grabbed anew.
    await focus(card)
    await press('Enter')
    await act(async () => {
      card.blur()
    })
    expect(told).deep.equals([true, false])
    inside.remove()
  })

  it('works the same with nobody to tell', async function () {
    close = await mountAssessment(<Group />)
    await drag()
    expect(engine!.busy).equals(true)
    await act(async () => {
      engine!.cancel()
    })
    await press('Enter')
    expect(engine!.busy).equals(true)
    await press('Escape')
    expect(engine!.busy).equals(false)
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
