import { expect } from 'chai'
import { describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'

import { usePageTailFollow } from '../scoring/tailFollow'
import type { PinnedHead } from './pinnedHead'
import { usePinnedHead } from './usePinnedHead.native'

describe('native pinned schedule anchoring', () => {
  it('does not recursively correct clamped scroll events and lands when content mounts', async () => {
    let head!: PinnedHead
    function Harness(): React.ReactElement {
      head = usePinnedHead({
        headerHeight: 72,
        ready: true,
        tab: 'schedule',
        anchorOnRow: true,
        tail: 30,
        onScroll: () => undefined
      })
      return <div />
    }
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    let available = 0
    let depth = 0
    let maximumDepth = 0
    const offsets: number[] = []
    const layout = (y: number, height: number): never => {
      const event: unknown = {
        nativeEvent: { layout: { x: 0, y, width: 390, height } }
      }
      return event as never
    }
    const scroll = (y: number): void => {
      const handler = head.screen.onScroll as unknown as {
        workletEventHandler: { worklet: (event: unknown) => void }
      }
      handler.workletEventHandler.worklet({
        eventName: 'onScroll',
        contentOffset: { x: 0, y },
        contentSize: { width: 390, height: available + 600 },
        layoutMeasurement: { width: 390, height: 600 }
      })
    }
    try {
      await act(async () => {
        root.render(<Harness />)
      })
      const view = {
        scrollTo: ({ y }: { y: number }): void => {
          depth++
          maximumDepth = Math.max(maximumDepth, depth)
          const landed = Math.min(y, available)
          offsets.push(landed)
          // Cap the predecessor's recursion so this regression test stays safe.
          if (depth <= 8) scroll(landed)
          depth--
        }
      }
      ;(head.screen.scrollRef as unknown as (node: unknown) => void)(view)
      await act(async () => {
        head.screen.onLayout!(layout(0, 600))
        head.pillBand.handleLayout!(layout(200, 60))
        // Content long enough after the row that the row can come to the top.
        head.content.handleLayout!(layout(260, 1500))
        head.rowSection.handleLayout!(layout(0, 1500))
        head.nextRow.handleLayout!(layout(800, 90))
      })
      await act(async () => {
        head.spacer.handleLayout!(
          layout(0, (head.spacer.style as { height: number }).height)
        )
        await new Promise(resolve => setTimeout(resolve, 180))
      })
      expect(offsets.length).greaterThan(0)
      expect(maximumDepth).equals(1)
      expect(offsets.at(-1)).equals(0)
      available = 2000
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 180))
      })
      expect(offsets.at(-1)).equals(800)
      expect(maximumDepth).equals(1)
    } finally {
      await act(async () => {
        root.unmount()
      })
      host.remove()
    }
  })

  /**
   * A page pinned on one tab, then another tab selected and laid out until
   * it has jumped; the scroll commands sent, and how often the screen was
   * told, are kept.
   */
  async function landOnSecondTab(
    options: { fingerDown?: boolean } = {}
  ): Promise<{
    sent: number[]
    told: () => number
    landed: number
    drag: (eventName: string) => void
    cleanup: () => Promise<void>
  }> {
    let head!: PinnedHead
    let told = 0
    const sent: number[] = []
    function Harness(props: { tab: string }): React.ReactElement {
      head = usePinnedHead({
        headerHeight: 72,
        ready: true,
        tab: props.tab,
        anchorOnRow: false,
        tail: 30,
        onScroll: () => {
          told++
        }
      })
      return <div />
    }
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    const layout = (y: number, height: number): never => {
      const event: unknown = {
        nativeEvent: { layout: { x: 0, y, width: 390, height } }
      }
      return event as never
    }
    const event = (eventName: string, y: number): void => {
      const handler = head.screen.onScroll as unknown as {
        workletEventHandler: { worklet: (event: unknown) => void }
      }
      handler.workletEventHandler.worklet({
        eventName,
        contentOffset: { x: 0, y },
        contentSize: { width: 390, height: 2000 },
        layoutMeasurement: { width: 390, height: 600 }
      })
    }
    const lay = async (): Promise<void> => {
      await act(async () => {
        head.screen.onLayout!(layout(0, 600))
        head.pillBand.handleLayout!(layout(200, 60))
        head.content.handleLayout!(layout(260, 1500))
        head.spacer.handleLayout!(
          layout(0, (head.spacer.style as { height: number }).height)
        )
      })
    }
    await act(async () => {
      root.render(<Harness tab="info" />)
    })
    // Lands where it is sent, and says so the first time only, as a page
    // already in place would not.
    ;(head.screen.scrollRef as unknown as (node: unknown) => void)({
      scrollTo: ({ y }: { y: number }): void => {
        sent.push(y)
        if (sent.length === 1) event('onScroll', y)
      }
    })
    await lay()
    // Once the first tab has landed, pinned, then another tab.
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 1000))
    })
    await act(async () => {
      event('onScroll', 300)
    })
    await act(async () => {
      // A finger on the page from before the pill was chosen, still down
      // through the jump.
      if (options.fingerDown === true) event('onScrollBeginDrag', 300)
      head.select('watch')
      root.render(<Harness tab="watch" />)
    })
    // The new tab lays out, then its room does, however long that takes.
    for (let tries = 0; tries < 20 && !sent.some(y => y > 0); tries++) {
      await lay()
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 50))
      })
    }
    return {
      sent,
      told: () => told,
      landed: sent.find(y => y > 0) ?? 0,
      drag: eventName => {
        event(eventName, sent.find(y => y > 0) ?? 0)
      },
      cleanup: async () => {
        await act(async () => {
          root.unmount()
        })
        host.remove()
      }
    }
  }

  it('writes the landed offset again with a scroll, then tells the screen, though the page sent none', async () => {
    const page = await landOnSecondTab()
    try {
      expect(page.landed).greaterThan(0)
      const before = page.told()
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 1200))
      })
      // A pixel short and back, after the retries.
      expect(page.sent.slice(-2)).deep.equals([page.landed - 1, page.landed])
      expect(page.told() - before).greaterThan(0)
    } finally {
      await page.cleanup()
    }
  })

  it('leaves a page a finger was already on as it jumped', async () => {
    const page = await landOnSecondTab({ fingerDown: true })
    try {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 1200))
      })
      expect(page.landed).greaterThan(0)
      expect(page.sent).not.includes(page.landed - 1)
    } finally {
      await page.cleanup()
    }
  })

  it('leaves a page a finger took after it landed, coasting or not', async () => {
    const page = await landOnSecondTab()
    try {
      // Flicked and let go before the landing is over: still coasting.
      await act(async () => {
        page.drag('onScrollBeginDrag')
        page.drag('onScrollEndDrag')
      })
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 1200))
      })
      expect(page.sent).not.includes(page.landed - 1)
    } finally {
      await page.cleanup()
    }
  })

  it('holds a row anchor as the rows above it settle, with no room after the last row, until a finger takes the page', async () => {
    let head!: PinnedHead
    function Harness(): React.ReactElement {
      head = usePinnedHead({
        headerHeight: 72,
        ready: true,
        tab: 'schedule',
        anchorOnRow: true,
        tail: 30,
        onScroll: () => undefined
      })
      return <div />
    }
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    const offsets: number[] = []
    const layout = (y: number, height: number): never => {
      const event: unknown = {
        nativeEvent: { layout: { x: 0, y, width: 390, height } }
      }
      return event as never
    }
    const worklet = (event: Record<string, unknown>): void => {
      const handler = head.screen.onScroll as unknown as {
        workletEventHandler: { worklet: (event: unknown) => void }
      }
      handler.workletEventHandler.worklet({
        contentOffset: { x: 0, y: offsets.at(-1) ?? 0 },
        contentSize: { width: 390, height: 3000 },
        layoutMeasurement: { width: 390, height: 600 },
        ...event
      })
    }
    const room = (): number => (head.spacer.style as { height: number }).height
    const settle = async (): Promise<void> => {
      await act(async () => {
        head.spacer.handleLayout!(layout(0, room()))
        await new Promise(resolve => setTimeout(resolve, 60))
      })
    }
    try {
      await act(async () => {
        root.render(<Harness />)
      })
      ;(head.screen.scrollRef as unknown as (node: unknown) => void)({
        scrollTo: ({ y }: { y: number }): void => {
          offsets.push(y)
        }
      })
      await act(async () => {
        head.screen.onLayout!(layout(0, 600))
        head.pillBand.handleLayout!(layout(200, 60))
        head.content.handleLayout!(layout(260, 900))
        head.rowSection.handleLayout!(layout(0, 900))
        head.nextRow.handleLayout!(layout(600, 90))
      })
      await settle()
      expect(offsets.at(-1)).equals(600)
      expect(room()).equals(0)
      // The rows above it settle shorter: the anchor follows its row.
      await act(async () => {
        head.content.handleLayout!(layout(260, 700))
        head.nextRow.handleLayout!(layout(400, 90))
      })
      await settle()
      expect(offsets.at(-1)).equals(400)
      expect(room()).equals(0)
      // Once a finger has the page, the page is left where it is taken.
      await act(async () => {
        worklet({ eventName: 'onScrollBeginDrag' })
      })
      const taken = offsets.length
      await act(async () => {
        head.content.handleLayout!(layout(260, 600))
        head.nextRow.handleLayout!(layout(300, 90))
      })
      await settle()
      expect(offsets.length).equals(taken)
    } finally {
      await act(async () => {
        root.unmount()
      })
      host.remove()
    }
  })

  /**
   * A tab at its top on a phone, laid out and landed, that asks where its page
   * is: the scroll commands sent and what `onPosition` was told are kept.
   * The content is `height` tall, from 260 in the column, under a 72 header,
   * with a 30 tail and a 600 viewport.
   */
  async function landAtTop(options: {
    followEnd: boolean
    /** `scrollToEnd` asked for before anything is laid out. */
    endFirst?: boolean
    /** Told before anything is laid out. */
    first?: (head: PinnedHead) => void
    /** The content's first height; 1500 if not given. */
    height?: number
    /** Anchored on a row this far down the content, not at its top. */
    row?: number
    /**
     * Followed by the screen's tail, as the Plays tab is: `followEnd` and
     * `followsEnd` from it, which a report of a move up stops.
     */
    tail?: boolean
  }): Promise<{
    head: () => PinnedHead
    /** How often the screen has rendered. */
    renders: () => number
    /**
     * How far the pills are drawn below the page, as their animated style
     * has it now: it moves with the head's y and collapse.
     */
    pills: () => number
    /** A scroll event of any kind, at `y`. */
    event: (eventName: string, y: number) => Promise<void>
    sent: Array<{ y: number; animated?: boolean }>
    positions: Array<{ y: number; end: number }>
    room: () => number
    end: () => number
    resize: (height: number) => Promise<void>
    /** A frame of a card that has grown this much since it was landed. */
    cardGrown: (by: number) => Promise<void>
    /** Its next game's row, laid out at `y` in a section at the top. */
    rowLaidOut: (y: number) => Promise<void>
    /** How often the hand-off has been told to measure. */
    told: () => number
    scroll: (y: number) => Promise<void>
    /** `scrollToEnd`, and the frame its scroll command is sent in. */
    toEnd: (animated: boolean) => Promise<void>
    /** Rendered again, following its end or not. */
    follow: (followEnd: boolean) => Promise<void>
    wait: (ms: number) => Promise<void>
    cleanup: () => Promise<void>
  }> {
    let head!: PinnedHead
    let height = options.height ?? 1500
    let renders = 0
    let grown = 0
    let told = 0
    let followEnd = options.followEnd
    const sent: Array<{ y: number; animated?: boolean }> = []
    const positions: Array<{ y: number; end: number }> = []
    const pinned: { current: PinnedHead | null } = { current: null }
    function Harness(): React.ReactElement {
      renders++
      const tail = usePageTailFollow({
        pinned,
        enabled: options.tail === true
      })
      head = usePinnedHead({
        headerHeight: 72,
        ready: true,
        tab: 'plays',
        anchorOnRow: options.row != null,
        tail: 30,
        onScroll: () => {
          told++
        },
        onPosition: at => {
          positions.push(at)
          if (options.tail === true) tail.onPosition(at)
        },
        followEnd: options.tail === true ? tail.followEnd : followEnd,
        followsEnd: options.tail === true ? tail.followsEnd : undefined
      })
      pinned.current = head
      return <div />
    }
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    const layout = (y: number, h: number): never => {
      const event: unknown = {
        nativeEvent: { layout: { x: 0, y, width: 390, height: h } }
      }
      return event as never
    }
    const room = (): number => (head.spacer.style as { height: number }).height
    const bottom = (): number => 72 + 260 + grown + height + 30
    const wait = async (ms: number): Promise<void> => {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, ms))
      })
    }
    const event = async (eventName: string, y: number): Promise<void> => {
      await act(async () => {
        const handler = head.screen.onScroll as unknown as {
          workletEventHandler: { worklet: (event: unknown) => void }
        }
        handler.workletEventHandler.worklet({
          eventName,
          contentOffset: { x: 0, y },
          contentSize: { width: 390, height: bottom() + room() },
          layoutMeasurement: { width: 390, height: 600 }
        })
      })
    }
    const scroll = async (y: number): Promise<void> => {
      await event('onScroll', y)
    }
    await act(async () => {
      root.render(<Harness />)
    })
    ;(head.screen.scrollRef as unknown as (node: unknown) => void)({
      scrollTo: ({ y, animated }: { y: number; animated?: boolean }): void => {
        sent.push({ y, animated })
      }
    })
    if (options.endFirst === true) {
      await act(async () => {
        head.scrollToEnd(false)
      })
    }
    if (options.first != null) {
      const first = options.first
      await act(async () => {
        first(head)
      })
    }
    await act(async () => {
      head.screen.onLayout!(layout(0, 600))
      head.pillBand.handleLayout!(layout(200, 60))
      head.content.handleLayout!(layout(260, height))
      if (options.row != null) {
        head.rowSection.handleLayout!(layout(0, height))
        head.nextRow.handleLayout!(layout(options.row, 90))
      }
      head.spacer.handleLayout!(layout(0, room()))
    })
    // Landed, and the landing's retries over.
    await wait(1100)
    return {
      head: () => head,
      renders: () => renders,
      pills: () => {
        const style = head.pillBand.style as unknown as {
          initial: {
            updater: () => { transform: Array<{ translateY: number }> }
          }
        }
        return style.initial.updater().transform[0].translateY
      },
      event,
      sent,
      positions,
      room,
      end: () => Math.max(200, bottom() - 600),
      resize: async next => {
        height = next
        await act(async () => {
          head.content.handleLayout!(layout(260 + grown, height))
        })
        await wait(20)
      },
      cardGrown: async by => {
        grown = by
        await act(async () => {
          head.pillBand.handleLayout!(layout(200 + by, 60))
          head.content.handleLayout!(layout(260 + by, height))
        })
        await wait(20)
      },
      rowLaidOut: async y => {
        await act(async () => {
          head.nextRow.handleLayout!(layout(y, 90))
          head.rowSection.handleLayout!(layout(0, 500))
        })
      },
      told: () => told,
      toEnd: async animated => {
        await act(async () => {
          head.scrollToEnd(animated)
        })
        await wait(20)
      },
      follow: async next => {
        followEnd = next
        await act(async () => {
          root.render(<Harness />)
        })
      },
      scroll,
      wait,
      cleanup: async () => {
        await act(async () => {
          root.unmount()
        })
        host.remove()
      }
    }
  }

  it('tells a screen where its page is only as it reaches its end or moves up from it', async () => {
    const page = await landAtTop({ followEnd: false })
    try {
      const end = page.end()
      for (const y of [300, 400, 500]) await page.scroll(y)
      expect(page.positions).deep.equals([])
      // At the end, and bouncing past it: told once.
      for (const y of [end, end + 1, end + 6, end]) await page.scroll(y)
      expect(page.positions).deep.equals([{ y: end, end }])
      // Flung up: told once, then nothing as it coasts.
      for (const y of [end - 100, end - 200, end - 300]) await page.scroll(y)
      expect(page.positions).deep.equals([
        { y: end, end },
        { y: end - 100, end }
      ])
      // Down, short of the end, and then to it.
      for (const y of [end - 200, end - 2]) await page.scroll(y)
      expect(page.positions).deep.equals([
        { y: end, end },
        { y: end - 100, end },
        { y: end - 2, end }
      ])
    } finally {
      await page.cleanup()
    }
  })

  it('tells a screen its page moved up from its end on a drag too slow to move a point an event', async () => {
    const page = await landAtTop({ followEnd: true })
    try {
      const end = page.end()
      await page.toEnd(false)
      await page.wait(1000)
      expect(page.positions.at(-1)).deep.equals({ y: end, end })
      const told = page.positions.length
      for (let step = 1; step <= 10; step++) await page.scroll(end - step / 2)
      expect(page.positions.slice(told)).deep.equals([{ y: end - 2.5, end }])
    } finally {
      await page.cleanup()
    }
  })

  it('tells a screen again where its page is once it stops following, though the page is at the same end', async () => {
    const page = await landAtTop({ followEnd: true })
    try {
      const end = page.end()
      await page.toEnd(false)
      await page.wait(1000)
      await page.scroll(end)
      expect(page.positions.at(-1)).deep.equals({ y: end, end })
      const told = page.positions.length
      // A line opened and shut again: no longer following, at the same end.
      await page.follow(false)
      for (const y of [end + 3, end]) await page.scroll(y)
      expect(page.positions.slice(told)).deep.equals([{ y: end + 3, end }])
    } finally {
      await page.cleanup()
    }
  })

  it('scrolls to the end of the page, smoothly when asked', async () => {
    const page = await landAtTop({ followEnd: false })
    try {
      const end = page.end()
      await page.toEnd(false)
      expect(page.sent.at(-1)).deep.equals({ y: end, animated: false })
      expect(page.positions.at(-1)).deep.equals({ y: end, end })
      expect(page.room()).equals(0)
      await page.wait(1000)
      await page.scroll(0)
      await page.toEnd(true)
      expect(page.sent.at(-1)).deep.equals({ y: end, animated: true })
    } finally {
      await page.cleanup()
    }
  })

  it('lets go of the room kept for a page that shrank at its end, and lands on the last content', async () => {
    const page = await landAtTop({ followEnd: false })
    try {
      await page.scroll(page.end())
      const at = page.end()
      // A line collapses under the page at its end: room is kept for it.
      await page.resize(1200)
      expect(page.room()).equals(at - page.end())
      await page.toEnd(false)
      expect(page.room()).equals(0)
      expect(page.sent.at(-1)).deep.equals({ y: page.end(), animated: false })
      expect(page.positions.at(-1)).deep.equals({
        y: page.end(),
        end: page.end()
      })
      // The scroll view's pull back to the new end is not put back.
      const sent = page.sent.length
      await page.scroll(page.end())
      await page.wait(300)
      expect(page.room()).equals(0)
      expect(page.sent.slice(sent).every(({ y }) => y === page.end())).equals(
        true
      )
    } finally {
      await page.cleanup()
    }
  })

  it('keeps no room below a page that follows its end as its content shrinks', async () => {
    const page = await landAtTop({ followEnd: true })
    try {
      await page.toEnd(false)
      await page.scroll(page.end())
      // A line collapses, laid out before any scroll says so.
      await page.resize(1200)
      expect(page.room()).equals(0)
      expect(page.sent.at(-1)).deep.equals({ y: page.end(), animated: false })
      expect(page.positions.at(-1)).deep.equals({
        y: page.end(),
        end: page.end()
      })
      await page.scroll(page.end())
      await page.wait(1000)
      // A line removed, and the scroll view pulls the page back first.
      const at = page.end()
      await act(async () => {
        const handler = page.head().screen.onScroll as unknown as {
          workletEventHandler: { worklet: (event: unknown) => void }
        }
        handler.workletEventHandler.worklet({
          eventName: 'onScroll',
          contentOffset: { x: 0, y: at - 100 },
          contentSize: { width: 390, height: at - 100 + 600 },
          layoutMeasurement: { width: 390, height: 600 }
        })
      })
      await page.resize(1100)
      await page.wait(300)
      expect(page.room()).equals(0)
      expect(page.sent.at(-1)?.y).equals(page.end())
      expect(page.positions.at(-1)).deep.equals({
        y: page.end(),
        end: page.end()
      })
    } finally {
      await page.cleanup()
    }
  })

  it('puts back a page that shrank after it stopped following, while its release was still settling', async () => {
    const page = await landAtTop({ followEnd: true })
    try {
      const at = page.end()
      const event = async (y: number, end: number): Promise<void> => {
        await act(async () => {
          const handler = page.head().screen.onScroll as unknown as {
            workletEventHandler: { worklet: (event: unknown) => void }
          }
          handler.workletEventHandler.worklet({
            eventName: 'onScroll',
            contentOffset: { x: 0, y },
            contentSize: { width: 390, height: end + 600 },
            layoutMeasurement: { width: 390, height: 600 }
          })
        })
      }
      // Sent smoothly to its end, the room it stood in not yet gone.
      await page.toEnd(true)
      await event(at + 300, at + 300)
      // The viewer opens a line: no longer following.
      await page.follow(false)
      // A line shuts under it, and the scroll view pulls the page back.
      await event(at + 150, at + 150)
      await page.wait(400)
      expect(page.sent.at(-1)).deep.equals({ y: at + 300, animated: false })
    } finally {
      await page.cleanup()
    }
  })

  it('waits for a pending anchor before scrolling to the end', async () => {
    const page = await landAtTop({ followEnd: false, endFirst: true })
    try {
      // Anchored at its top, then sent to its end; nothing sent it back.
      expect(page.sent.some(({ y }) => y === 0)).equals(true)
      expect(page.sent.at(-1)).deep.equals({ y: page.end(), animated: false })
      expect(page.positions.at(-1)).deep.equals({
        y: page.end(),
        end: page.end()
      })
    } finally {
      await page.cleanup()
    }
  })

  it('leaves a page a finger is on, and its head, as its content grows or it is sent to its end, and sends it to the new end once the finger lifts', async () => {
    const page = await landAtTop({ followEnd: true })
    try {
      await page.toEnd(false)
      await page.wait(1000)
      await page.scroll(page.end())
      await page.event('onScrollBeginDrag', page.end())
      const sent = page.sent.length
      const told = page.positions.length
      const pills = page.pills()
      const room = page.room()
      // Content grows under the finger, and the page is sent to its end.
      await page.resize(1600)
      await page.toEnd(false)
      await page.wait(300)
      expect(page.sent.length).equals(sent)
      expect(page.positions.length).equals(told)
      expect(page.pills()).equals(pills)
      expect(page.room()).equals(room)
      // Let go, with nothing laid out since: the lift itself takes the page,
      // and its head, to the end it was held from.
      await page.event('onScrollEndDrag', page.end() - 100)
      await page.wait(20)
      expect(page.sent.at(-1)).deep.equals({ y: page.end(), animated: false })
      expect(page.positions.slice(told)).deep.equals([
        { y: page.end(), end: page.end() }
      ])
      expect(page.pills()).equals(pills + 100)
      // And the next growth takes it on, as for any page at its end.
      await page.resize(1700)
      expect(page.sent.at(-1)).deep.equals({ y: page.end(), animated: false })
      expect(page.positions.slice(told)).deep.equals([
        { y: page.end() - 100, end: page.end() - 100 },
        { y: page.end(), end: page.end() }
      ])
      expect(page.pills()).equals(pills + 200)
    } finally {
      await page.cleanup()
    }
  })

  it('does not send a page to its end on the lift when it stopped following under the finger', async () => {
    const page = await landAtTop({ followEnd: true })
    try {
      await page.toEnd(false)
      await page.wait(1000)
      await page.scroll(page.end())
      await page.event('onScrollBeginDrag', page.end())
      const sent = page.sent.length
      const told = page.positions.length
      const pills = page.pills()
      // Held back by the finger, then a line opened under it.
      await page.resize(1600)
      await page.follow(false)
      await page.event('onScrollEndDrag', page.end() - 100)
      await page.wait(300)
      expect(page.sent.length).equals(sent)
      expect(page.positions.length).equals(told)
      expect(page.pills()).equals(pills)
    } finally {
      await page.cleanup()
    }
  })

  it('sizes the room once as the content eases its height, not on every frame of it', async () => {
    // Short content: the room makes up what the page lacks to pin the pills.
    const page = await landAtTop({ followEnd: false, height: 100 })
    try {
      expect(page.room()).equals(338)
      const renders = page.renders()
      const sent = page.sent.length
      const told = page.positions.length
      await act(async () => {
        page.head().content.ease!(100, 300)
      })
      for (const height of [130, 170, 200]) await page.resize(height)
      expect(page.room()).equals(338)
      expect(page.renders()).equals(renders)
      expect(page.sent.length).equals(sent)
      expect(page.positions.length).equals(told)
      // The ease over: sized for where the content came to rest.
      await page.wait(450)
      expect(page.room()).equals(238)
      expect(page.renders()).equals(renders + 1)
    } finally {
      await page.cleanup()
    }
  })

  it('sizes the room once as a card eases above the content, which moves with the pills on every frame', async () => {
    const page = await landAtTop({ followEnd: false, height: 100 })
    try {
      const renders = page.renders()
      const sent = page.sent.length
      await act(async () => {
        page.head().cardBand.ease!(60, 800)
      })
      for (const by of [20, 40, 60]) await page.cardGrown(by)
      expect(page.renders()).equals(renders)
      expect(page.sent.length).equals(sent)
      expect(page.room()).equals(338)
      // The pills are drawn where the card has them, on every frame.
      await page.scroll(400)
      expect(page.pills()).equals(140)
      await page.scroll(0)
      // The content came with a line of its own: sized for both, once.
      await page.resize(130)
      await page.wait(1000)
      expect(page.room()).equals(308)
      expect(page.renders()).equals(renders + 1)
    } finally {
      await page.cleanup()
    }
  })

  it('keeps a page held on its row at it as a card eases, with one scroll a frame and one anchoring at the end', async () => {
    // The row is so near the content's end that the page stands at its own.
    const page = await landAtTop({ followEnd: false, height: 500, row: 400 })
    try {
      expect(page.sent.at(-1)!.y).equals(262)
      const renders = page.renders()
      const told = page.told()
      let sent = page.sent.length
      await act(async () => {
        page.head().cardBand.ease!(60, 800)
      })
      for (const by of [20, 40, 60]) {
        await page.cardGrown(by)
        expect(page.sent.slice(sent).map(at => at.y)).deep.equals([262 + by])
        sent = page.sent.length
      }
      expect(page.renders()).equals(renders)
      expect(page.told()).equals(told)
      // Its own row moving in it on a frame of the ease is no anchoring.
      await page.rowLaidOut(410)
      expect(page.told()).equals(told)
      await page.wait(1000)
      expect(page.told()).equals(told + 1)
      expect(page.sent.at(-1)!.y).equals(322)
      expect(page.room()).equals(0)
    } finally {
      await page.cleanup()
    }
  })

  it('keeps a page that follows its end at it through an ease, unless a finger is on it, and tells the screen once it is over', async () => {
    const page = await landAtTop({ followEnd: true })
    try {
      await page.toEnd(false)
      await page.wait(1000)
      await page.scroll(page.end())
      const told = page.positions.length
      await act(async () => {
        page.head().content.ease!(300, 300)
      })
      for (const height of [1600, 1700]) {
        await page.resize(height)
        expect(page.sent.at(-1)).deep.equals({
          y: page.end(),
          animated: false
        })
      }
      expect(page.positions.length).equals(told)
      expect(page.room()).equals(0)
      // A finger on the page: left where it is.
      await page.event('onScrollBeginDrag', page.end())
      const sent = page.sent.length
      await page.resize(1800)
      expect(page.sent.length).equals(sent)
      await page.event('onScrollEndDrag', page.end() - 100)
      await page.wait(450)
      expect(page.sent.at(-1)).deep.equals({ y: page.end(), animated: false })
      expect(page.positions.slice(told)).deep.equals([
        { y: page.end(), end: page.end() }
      ])
    } finally {
      await page.cleanup()
    }
  })

  it('gives a shrink its room at once on a page that does not follow its end', async () => {
    const page = await landAtTop({ followEnd: false })
    try {
      expect(page.room()).equals(0)
      await act(async () => {
        page.head().content.ease!(-120, 300)
      })
      expect(page.room()).equals(120)
      await page.resize(1380)
      expect(page.room()).equals(120)
      await page.wait(450)
      expect(page.room()).equals(0)
    } finally {
      await page.cleanup()
    }
  })

  it('anchors at once under an ease told before it, then sizes the room as that ends', async () => {
    const page = await landAtTop({
      followEnd: false,
      height: 100,
      first: head => {
        head.cardBand.ease!(-500, 3000)
      }
    })
    try {
      // Not held off by the ease, and given no room for it.
      expect(page.room()).equals(338)
      const renders = page.renders()
      await page.resize(200)
      expect(page.renders()).equals(renders)
      await page.wait(2300)
      expect(page.room()).equals(238)
    } finally {
      await page.cleanup()
    }
  })

  it('ignores an ease told while a tab waits to be anchored', async () => {
    const page = await landAtTop({ followEnd: false })
    try {
      await act(async () => {
        page.head().select('stats')
      })
      const room = page.room()
      await act(async () => {
        page.head().content.ease!(-100, 300)
      })
      expect(page.room()).equals(room)
    } finally {
      await page.cleanup()
    }
  })

  /** A scroll at `y` of a page whose scroll view ends at `end`. */
  async function scrollTo(
    head: PinnedHead,
    y: number,
    end: number
  ): Promise<void> {
    await act(async () => {
      const handler = head.screen.onScroll as unknown as {
        workletEventHandler: { worklet: (event: unknown) => void }
      }
      handler.workletEventHandler.worklet({
        eventName: 'onScroll',
        contentOffset: { x: 0, y },
        contentSize: { width: 390, height: end + 600 },
        layoutMeasurement: { width: 390, height: 600 }
      })
    })
  }

  it('carries the head of a page that follows its end with each scroll as the content eases shorter, and puts back a shrink once the ease is over', async () => {
    const page = await landAtTop({ followEnd: true })
    try {
      await page.toEnd(false)
      await page.wait(1000)
      await page.scroll(page.end())
      const told = page.positions.length
      const sent = page.sent.length
      const pills = page.pills()
      await act(async () => {
        page.head().content.ease!(-200, 200)
      })
      await page.wait(20)
      // Each frame the content lays out shorter and the scroll view clamps
      // the page to the new end: the head goes with it in that frame.
      const ends: number[] = []
      for (const height of [1450, 1400, 1350, 1300]) {
        await page.resize(height)
        await scrollTo(page.head(), page.end(), page.end())
        ends.push(page.end())
        expect(page.pills()).equals(pills - (1500 - height))
      }
      // Kept at each end by the ease alone: not released, nor re-sent, and
      // nothing told until the ease is over.
      expect(page.sent.slice(sent).map(({ y }) => y)).deep.equals(ends)
      expect(page.positions.length).equals(told)
      // The ease over, and the release that ends it settled: the page is at
      // rest again, and a shrink under it is one to put back, with the head
      // left where it was.
      await page.wait(1100)
      await page.scroll(page.end())
      const settled = page.pills()
      await scrollTo(page.head(), page.end() - 100, page.end() - 100)
      expect(page.pills()).equals(settled)
      await page.wait(20)
      expect(page.sent.at(-1)).deep.equals({ y: page.end(), animated: false })
    } finally {
      await page.cleanup()
    }
  })

  it('does not release a page that follows its end on a clamp in the frame its ease is told', async () => {
    const page = await landAtTop({ followEnd: true })
    try {
      await page.toEnd(false)
      await page.wait(1000)
      await page.scroll(page.end())
      const at = page.end()
      const told = page.positions.length
      const sent = page.sent.length
      await act(async () => {
        page.head().content.ease!(-200, 200)
      })
      await scrollTo(page.head(), at - 50, at - 50)
      await page.wait(20)
      expect(page.sent.length).equals(sent)
      expect(page.positions.length).equals(told)
    } finally {
      await page.cleanup()
    }
  })

  it('stops a release re-sending a page that follows its end to the end it knew once the content eases', async () => {
    const page = await landAtTop({ followEnd: true })
    try {
      await page.toEnd(false)
      await page.wait(1000)
      await page.scroll(page.end())
      // The content grows: released to the new end, and re-sent there for
      // a while in case the first was clamped.
      await page.resize(1600)
      const stale = page.end()
      expect(page.sent.at(-1)).deep.equals({ y: stale, animated: false })
      await page.scroll(stale)
      const sent = page.sent.length
      const pills = page.pills()
      // A line shuts, easing, at once.
      await act(async () => {
        page.head().content.ease!(-200, 400)
      })
      for (const height of [1550, 1500, 1450, 1400]) {
        await page.resize(height)
        await page.scroll(page.end())
        expect(page.pills()).equals(pills - (1600 - height))
      }
      await page.wait(700)
      expect(page.sent.slice(sent).some(({ y }) => y === stale)).equals(false)
    } finally {
      await page.cleanup()
    }
  })

  it('keeps the end of a page that does not follow it up to date as the content eases taller, and sends it nowhere', async () => {
    const page = await landAtTop({ followEnd: false })
    try {
      const at = page.end()
      await page.scroll(at)
      await page.scroll(at - 100)
      expect(page.positions).deep.equals([
        { y: at, end: at },
        { y: at - 100, end: at }
      ])
      const sent = page.sent.length
      await act(async () => {
        page.head().content.ease!(300, 300)
      })
      for (const height of [1600, 1700]) await page.resize(height)
      // Down to where the end was: no longer the end.
      await page.scroll(at)
      expect(page.positions.length).equals(2)
      expect(page.sent.length).equals(sent)
    } finally {
      await page.cleanup()
    }
  })

  it('stops following a page dragged up from its end while its content eases, and sends it to no end after the lift', async () => {
    const page = await landAtTop({ followEnd: true, tail: true })
    try {
      await page.toEnd(false)
      await page.wait(1000)
      await page.scroll(page.end())
      const told = page.positions.length
      await act(async () => {
        page.head().content.ease!(300, 300)
      })
      await page.resize(1600)
      expect(page.sent.at(-1)).deep.equals({ y: page.end(), animated: false })
      const sent = page.sent.length
      // A finger takes the page up from its end as the content eases.
      const at = page.end()
      await page.event('onScrollBeginDrag', at)
      await page.scroll(at - 40)
      await page.scroll(at - 100)
      // Told it moved up, and so no longer followed.
      expect(page.positions.slice(told).at(0)).deep.equals({
        y: at - 40,
        end: at
      })
      await page.event('onScrollEndDrag', at - 100)
      await page.wait(20)
      // The content lays out taller after the lift, and the ease settles.
      await page.resize(1700)
      await page.wait(600)
      expect(page.sent.slice(sent)).deep.equals([])
      expect(page.positions.slice(told).every(({ y }) => y < at)).equals(true)
    } finally {
      await page.cleanup()
    }
  })

  it('puts back a page that does not follow its end when a shrink clamps it while the content eases, with its head where it was', async () => {
    const page = await landAtTop({ followEnd: false })
    try {
      const at = page.end()
      await page.scroll(at)
      const sent = page.sent.length
      const pills = page.pills()
      await act(async () => {
        page.head().content.ease!(100, 400)
      })
      // Another box shuts under the page: the scroll view clamps it.
      await scrollTo(page.head(), at - 50, at - 50)
      expect(page.pills()).equals(pills)
      await page.wait(300)
      expect(page.sent.slice(sent).at(-1)).deep.equals({
        y: at,
        animated: false
      })
    } finally {
      await page.cleanup()
    }
  })
})
