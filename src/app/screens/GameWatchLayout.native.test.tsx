import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useContext, useRef } from 'react'
import { Platform, View } from 'react-native'
import { useSharedValue } from 'react-native-reanimated'

import { mount, preferMotion, settle, unmount } from '../../test/gameFormDom'
import type { Handoff } from '../components/handoff'
import {
  scrollState,
  withNavScroll
} from '../components/navScroll.test.helpers'
import {
  PageScrollContext,
  type PageScrollSource
} from '../components/pageScroll'
import type { PinnedHead } from '../components/pinnedHead'
import { usePinnedHead } from '../components/usePinnedHead.native'
import { watchLayout } from '../layout/watch'
import { ComingRows } from '../stream/ComingRows'
import { GameWatchLayout } from './GameWatchLayout.native'
import { watchHandoff } from './gameWatchLayoutProps'

/** Deliver native layout/scroll events to the rendered component in the DOM harness. */
function handler(node: Element, name: string): unknown {
  const key = Object.keys(node).find(key => key.startsWith('__reactFiber$'))!
  let fiber = (node as unknown as Record<string, any>)[key]
  while (fiber != null) {
    if (
      fiber.memoizedProps?.[name] != null &&
      (name !== 'onScroll' ||
        fiber.memoizedProps[name].workletEventHandler != null)
    )
      return fiber.memoizedProps[name]
    fiber = fiber.return
  }
  throw new Error(`Missing native handler ${name}`)
}
describe('native event section and picture pinning', () => {
  let phone: (() => void) | undefined
  /** The phone's publishing scroller, rather than the browser's. */
  const asPhone = (): void => {
    const saved = Object.getOwnPropertyDescriptor(Platform, 'OS')!
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' })
    phone = () => {
      Object.defineProperty(Platform, 'OS', saved)
    }
  }
  afterEach(async () => {
    phone?.()
    phone = undefined
    await unmount()
  })
  for (const pagedList of [false, true])
    for (const [width, height] of [
      [402, 874],
      [874, 402],
      [1440, 900]
    ])
      it(`keeps sections before the same video/list at ${width}x${height}${pagedList ? ' with a paged list' : ''}`, async () => {
        if (pagedList) asPhone()
        let scrolled = 0
        let measured = 0
        let head!: PinnedHead
        let handoff!: Handoff
        const layout = watchLayout({
          width,
          height,
          chromeHeight: 108,
          aspect: 16 / 9,
          previous: 'stacked'
        })
        function Harness(): React.ReactElement {
          const progress = useSharedValue(0)
          const shortWindow = useRef(layout.short)
          handoff = watchHandoff(
            {
              progress,
              ref: () => {},
              handleScroll: () => {
                measured++
                // An empty hero at the header's edge produces a half handoff.
                progress.value = 0.5
              }
            },
            shortWindow
          )
          const pinned = usePinnedHead({
            headerHeight: 48,
            ready: true,
            tab: 'watch',
            anchorOnRow: false,
            tail: 80,
            onScroll: () => {
              scrolled++
              handoff.handleScroll()
            }
          })
          head = pinned
          return (
            <GameWatchLayout
              pinned={pinned}
              head={<div>Event hero</div>}
              player={<div data-testid="fixture-player">Picture</div>}
              description={<div>Description</div>}
              sections={<div>Event sections</div>}
              highlightList={<div>Highlights</div>}
              footer={<div>Stream</div>}
              layout={layout}
              short={layout.short}
              sideBySide={layout.mode === 'sideBySide'}
              headerHeight={48}
              tabsHeight={60}
              height={height}
              pagedList={pagedList}
            />
          )
        }
        await mount(withNavScroll(<Harness />))
        const body = document.querySelector('[data-testid="eventTabContent"]')!
        const band = document.querySelector('[data-testid="event-pill-band"]')!
        const video = document.querySelector(
          '[data-testid="event-pegged-video"]'
        )!
        const deliver = (node: Element, y: number, h: number): void => {
          const call = handler(node, 'onLayout') as (event: unknown) => void
          call({ nativeEvent: { layout: { x: 0, y, width, height: h } } })
        }
        await act(async () => {
          const viewportEvent: unknown = {
            nativeEvent: { layout: { x: 0, y: 0, width, height } }
          }
          head.screen.onLayout!(viewportEvent as never)
          deliver(band, layout.short ? 0 : 200, 60)
          deliver(body, layout.short ? 60 : 260, 1200)
          deliver(video, 0, 260)
          const list = video.nextElementSibling!
          deliver(list, layout.mode === 'sideBySide' ? 0 : 260, 1200)
          const size = handler(body, 'onContentSizeChange') as (
            width: number,
            height: number
          ) => void
          size(width, 1600)
        })
        await act(async () => {
          const spacerEvent: unknown = {
            nativeEvent: {
              layout: {
                x: 0,
                y: 0,
                width,
                height: head.spacer.room!.height()
              }
            }
          }
          head.spacer.handleLayout!(spacerEvent as never)
        })
        await settle(100)
        expect(scrolled).greaterThan(0)
        expect(handoff.progress.value).equals(layout.short ? 1 : 0.5)
        const beforeScroll = scrolled
        handoff.progress.value = 0
        await act(async () => {
          const scroll = handler(body, 'onScroll') as {
            workletEventHandler: { worklet: (event: unknown) => void }
          }
          const event = {
            contentOffset: { x: 0, y: 500 },
            contentSize: { width, height: 1600 },
            layoutMeasurement: { width, height }
          }
          scroll.workletEventHandler.worklet({
            ...event,
            contentOffset: { x: 0, y: 0 },
            eventName: 'onScrollBeginDrag'
          })
          scroll.workletEventHandler.worklet({
            ...event,
            eventName: 'onScroll'
          })
        })
        await settle()
        expect(scrolled - beforeScroll).equals(1)
        expect(scrollState()).equals('compact')
        expect(handoff.progress.value).equals(layout.short ? 1 : 0.5)
        expect(measured === 0).equals(layout.short)
        // The sections' band in the same column as the video, and before it,
        // held either way: the column's own child, as in `Screen`.
        expect(band.parentElement).equals(body.parentElement)
        expect(
          band.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING
        ).not.equals(0)
        expect(
          video.contains(
            document.querySelector('[data-testid="fixture-player"]')
          )
        ).equals(true)
        expect(document.body.textContent)
          .includes('Highlights')
          .and.includes('Description')
        expect(document.body.textContent!.includes('Event hero')).equals(
          !layout.short
        )
      })

  it('never draws the screen again as a row on it grows in, and sizes the room once it stands', async () => {
    asPhone()
    const motion = preferMotion(false)
    try {
      const [width, height] = [402, 874]
      let head!: PinnedHead
      let renders = 0
      let list!: (keys: string[]) => void
      const layout = watchLayout({
        width,
        height,
        chromeHeight: 108,
        aspect: 16 / 9,
        previous: 'stacked'
      })
      function Rows(): React.ReactElement {
        const [keys, setKeys] = React.useState(['a'])
        list = setKeys
        const rows = React.useMemo(() => keys.map(key => ({ key })), [keys])
        return (
          <ComingRows rows={rows}>
            {({ key }) => <div data-testid={`row-${key}`}>{key}</div>}
          </ComingRows>
        )
      }
      function Harness(): React.ReactElement {
        renders += 1
        head = usePinnedHead({
          headerHeight: 48,
          ready: true,
          tab: 'watch',
          anchorOnRow: false,
          tail: 80,
          onScroll: () => {}
        })
        return (
          <GameWatchLayout
            pinned={head}
            head={<div>Event hero</div>}
            player={<div data-testid="fixture-player">Picture</div>}
            description={<div>Description</div>}
            sections={<div>Event sections</div>}
            highlightList={<div>Highlights</div>}
            footer={<Rows />}
            layout={layout}
            short={layout.short}
            sideBySide={false}
            headerHeight={48}
            tabsHeight={60}
            height={height}
          />
        )
      }
      await mount(<Harness />)
      const body = document.querySelector('[data-testid="eventTabContent"]')!
      const band = document.querySelector('[data-testid="event-pill-band"]')!
      const event = (y: number, tall: number): never => {
        const made: unknown = {
          nativeEvent: { layout: { x: 0, y, width, height: tall } }
        }
        return made as never
      }
      const layOut = async (
        node: Element,
        y: number,
        tall: number
      ): Promise<void> => {
        await act(async () => {
          ;(handler(node, 'onLayout') as (event: unknown) => void)(
            event(y, tall)
          )
        })
      }
      const room = (): number => head.spacer.room!.height()
      await act(async () => {
        head.screen.onLayout!(event(0, height))
      })
      await layOut(band, 200, 60)
      // A page shorter than the screen: its room makes up what it lacks.
      await layOut(body, 260, 300)
      await act(async () => {
        head.spacer.handleLayout!(event(0, room()))
      })
      await settle(100)
      const before = { renders, room: room() }
      expect(before.room).greaterThan(100)

      await act(async () => {
        list(['a', 'b'])
      })
      const row = document.querySelector('[data-testid="row-b"]')!
      await layOut(row.parentElement!, 0, 72)
      for (const grown of [12, 30, 46, 58, 66, 70, 72])
        await layOut(body, 260, 300 + grown)
      expect(renders, 'while it grows').equals(before.renders)
      await settle(500)
      // The room is heard by the space after the content alone.
      expect(renders, 'once it stands').equals(before.renders)
      expect(room()).equals(before.room - 72)
    } finally {
      motion()
    }
  })

  it('lets the list run its full length again once the phone is upright after being held sideways', async () => {
    // The streaming screen turns an Android phone sideways under the game, and
    // back. The column's cap while sideways must not outlive it: upright the
    // list does not scroll, so a cap cut off the cameras' upload rows and
    // Record video below it, with nothing able to reach them.
    let setSideways!: (sideways: boolean) => void
    function Harness(): React.ReactElement {
      const [sideways, set] = React.useState(true)
      setSideways = set
      const width = sideways ? 874 : 402
      const height = sideways ? 402 : 874
      const layout = watchLayout({
        width,
        height,
        chromeHeight: 108,
        aspect: 16 / 9,
        previous: sideways ? 'sideBySide' : 'stacked'
      })
      const pinned = usePinnedHead({
        headerHeight: 48,
        ready: true,
        tab: 'watch',
        anchorOnRow: false,
        tail: 80,
        onScroll: () => {}
      })
      return (
        <GameWatchLayout
          pinned={pinned}
          head={<div>Event hero</div>}
          player={<div data-testid="fixture-player">Picture</div>}
          description={<div>Description</div>}
          sections={<div>Event sections</div>}
          highlightList={<div>Highlights</div>}
          footer={<div>Stream</div>}
          layout={layout}
          short={layout.short}
          sideBySide={layout.mode === 'sideBySide'}
          headerHeight={48}
          tabsHeight={60}
          height={height}
        />
      )
    }
    await mount(<Harness />)
    const list = (): HTMLElement =>
      document.querySelector('[data-testid="event-pegged-video"]')!
        .nextElementSibling as HTMLElement
    await settle(100)
    expect(parseFloat(getComputedStyle(list()).maxHeight)).lessThanOrEqual(402)
    await act(async () => {
      setSideways(false)
    })
    // The animated style lands on a frame of its own; a cap that outlived the
    // turn never goes, so waiting for it costs a passing run nothing.
    const uncapped = (value: string): boolean =>
      value === '' || value === 'none' || parseFloat(value) > 874 * 100
    let upright = getComputedStyle(list()).maxHeight
    for (let waited = 0; !uncapped(upright) && waited < 2000; waited += 50) {
      await settle(50)
      upright = getComputedStyle(list()).maxHeight
    }
    expect(uncapped(upright), `max-height ${upright}`).equals(true)
  })

  it('keeps the side-by-side pane within the window however far down the page is', async () => {
    // Read upright to the end of a long list, then turned: the page is still
    // thousands of points down. The pane took that depth as room to grow, so
    // it was as tall as its rows, and a list in it drew all of them.
    const [width, height] = [874, 402]
    const layout = watchLayout({
      width,
      height,
      chromeHeight: 108,
      aspect: 16 / 9,
      previous: 'sideBySide'
    })
    expect(layout.mode).equals('sideBySide')
    function Harness(): React.ReactElement {
      const pinned = usePinnedHead({
        headerHeight: 48,
        ready: true,
        tab: 'watch',
        anchorOnRow: false,
        tail: 80,
        onScroll: () => {}
      })
      return (
        <GameWatchLayout
          pinned={pinned}
          head={<div>Event hero</div>}
          player={<div data-testid="fixture-player">Picture</div>}
          description={<div>Description</div>}
          sections={<div>Event sections</div>}
          highlightList={<div>Highlights</div>}
          footer={<div>Stream</div>}
          layout={layout}
          short={layout.short}
          sideBySide
          headerHeight={48}
          tabsHeight={60}
          height={height}
        />
      )
    }
    await mount(<Harness />)
    const body = document.querySelector('[data-testid="eventTabContent"]')!
    const list = (): HTMLElement =>
      document.querySelector('[data-testid="event-pegged-video"]')!
        .nextElementSibling as HTMLElement
    await act(async () => {
      const scroll = handler(body, 'onScroll') as {
        workletEventHandler: { worklet: (event: unknown) => void }
      }
      scroll.workletEventHandler.worklet({
        contentOffset: { x: 0, y: 11000 },
        contentSize: { width, height: 12000 },
        layoutMeasurement: { width, height },
        eventName: 'onScroll'
      })
    })
    // The window under the header and the pinned pills.
    const ceiling = height - 48 - 60
    let capped = parseFloat(getComputedStyle(list()).maxHeight)
    for (let waited = 0; capped > ceiling && waited < 2000; waited += 50) {
      await settle(50)
      capped = parseFloat(getComputedStyle(list()).maxHeight)
    }
    expect(capped).lessThanOrEqual(ceiling)
    expect(capped).greaterThanOrEqual(120)
  })

  it('brings the page back to where the pills pin when the phone turns side by side', async () => {
    // Read upright to the end of the list, the page is far down, and the
    // pinned head keeps room for it there. Beside the picture the pane is
    // only a window tall, so left there it would be off the top of the screen.
    asPhone()
    const moves: unknown[] = []
    const saved = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      'scroll'
    )
    Object.defineProperty(HTMLElement.prototype, 'scroll', {
      configurable: true,
      value(this: HTMLElement, options: unknown) {
        moves.push(options)
      }
    })
    try {
      let setSideways!: (sideways: boolean) => void
      function Harness(): React.ReactElement {
        const [sideways, set] = React.useState(false)
        setSideways = set
        const [width, height] = sideways ? [874, 402] : [402, 874]
        const layout = watchLayout({
          width,
          height,
          chromeHeight: 108,
          aspect: 16 / 9,
          previous: sideways ? 'sideBySide' : 'stacked'
        })
        const pinned = usePinnedHead({
          headerHeight: 48,
          ready: true,
          tab: 'watch',
          anchorOnRow: false,
          tail: 80,
          onScroll: () => {}
        })
        return (
          <GameWatchLayout
            pinned={pinned}
            head={<div>Event hero</div>}
            player={<div data-testid="fixture-player">Picture</div>}
            description={<div>Description</div>}
            sections={<div>Event sections</div>}
            highlightList={<div>Highlights</div>}
            footer={<div>Stream</div>}
            layout={layout}
            short={layout.short}
            sideBySide={layout.mode === 'sideBySide'}
            headerHeight={48}
            tabsHeight={60}
            height={height}
            pagedList
          />
        )
      }
      await mount(<Harness />)
      const body = document.querySelector('[data-testid="eventTabContent"]')!
      await act(async () => {
        const layOut = handler(body, 'onLayout') as (event: unknown) => void
        layOut({
          nativeEvent: { layout: { x: 0, y: 260, width: 402, height: 11000 } }
        })
        const scroll = handler(body, 'onScroll') as {
          workletEventHandler: { worklet: (event: unknown) => void }
        }
        scroll.workletEventHandler.worklet({
          contentOffset: { x: 0, y: 11000 },
          contentSize: { width: 402, height: 12000 },
          layoutMeasurement: { width: 402, height: 874 },
          eventName: 'onScroll'
        })
      })
      await settle(100)
      expect(moves).deep.equals([])
      await act(async () => {
        setSideways(true)
      })
      for (let waited = 0; moves.length === 0 && waited < 2000; waited += 50)
        await settle(50)
      // The body's top, less the pills it pins under.
      expect(moves.at(-1)).deep.includes({ top: 260 - 60 })
    } finally {
      if (saved == null) Reflect.deleteProperty(HTMLElement.prototype, 'scroll')
      else Object.defineProperty(HTMLElement.prototype, 'scroll', saved)
    }
  })

  describe('a paged list in the highlights', () => {
    let list: PageScrollSource | undefined
    let page: PageScrollSource | undefined
    function List(): React.ReactElement {
      list = useContext(PageScrollContext)
      return <View testID="highlights" />
    }
    function Beside(): null {
      page = useContext(PageScrollContext)
      return null
    }
    function Watch(props: {
      sideways: boolean
      pagedList: boolean
    }): React.ReactElement {
      const { sideways, pagedList } = props
      const [width, height] = sideways ? [874, 402] : [402, 874]
      const layout = watchLayout({
        width,
        height,
        chromeHeight: 108,
        aspect: 16 / 9,
        previous: sideways ? 'sideBySide' : 'stacked'
      })
      const pinned = usePinnedHead({
        headerHeight: 48,
        ready: true,
        tab: 'watch',
        anchorOnRow: false,
        tail: 80,
        onScroll: () => {}
      })
      return (
        <GameWatchLayout
          pinned={pinned}
          head={<Beside />}
          player={<div />}
          description={<div />}
          sections={<div />}
          highlightList={<List />}
          footer={<div />}
          layout={layout}
          short={layout.short}
          sideBySide={layout.mode === 'sideBySide'}
          headerHeight={48}
          tabsHeight={60}
          height={height}
          pagedList={pagedList}
        />
      )
    }

    it('follows the page upright and its own pane side by side', async () => {
      asPhone()
      await mount(<Watch sideways={false} pagedList />)
      expect(list).not.equals(undefined)
      expect(list).equals(page)
      await unmount()
      await mount(withNavScroll(<Watch sideways pagedList />))
      expect(list).not.equals(undefined)
      expect(list).not.equals(page)
      const highlights = document.querySelector('[data-testid="highlights"]')!
      const scroll = handler(highlights, 'onScroll') as {
        workletEventHandler: { worklet: (event: unknown) => void }
      }
      await act(async () => {
        const event = {
          contentOffset: { x: 0, y: 0 },
          contentSize: { width: 400, height: 1600 },
          layoutMeasurement: { width: 400, height: 600 }
        }
        scroll.workletEventHandler.worklet({
          ...event,
          eventName: 'onScrollBeginDrag'
        })
        scroll.workletEventHandler.worklet({
          ...event,
          eventName: 'onScroll',
          contentOffset: { x: 0, y: 1000 }
        })
      })
      await settle()
      expect(scrollState()).equals('compact')
    })

    it('has no scroller to follow without `pagedList`', async () => {
      list = undefined
      await mount(<Watch sideways pagedList={false} />)
      expect(list).equals(undefined)
    })
  })
})
