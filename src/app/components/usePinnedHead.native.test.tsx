import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useLayoutEffect } from 'react'
import { createRoot } from 'react-dom/client'
import Animated from 'react-native-reanimated'

import { onSteadyClock } from '../../test/steadyClock'
import { usePageTailFollow } from '../scoring/tailFollow'
import { ThemeProvider } from '../theme/ThemeContext'
import { PillBand } from './PinnedBands'
import { usePinned } from './pinnedGlass'
import { headAround, type PinnedHead } from './pinnedHead'
import { SceneTopProvider, useSceneTop } from './sceneTop'
import { usePinnedHead } from './usePinnedHead.native'

function layoutOf(y: number, height: number): never {
  const event: unknown = {
    nativeEvent: { layout: { x: 0, y, width: 390, height } }
  }
  return event as never
}

describe('native pinned schedule anchoring', () => {
  onSteadyClock()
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
    card: (node: object) => void
    /** The card, as the hand-off was given it. */
    handed: () => unknown
    cleanup: () => Promise<void>
  }> {
    let head!: PinnedHead
    let told = 0
    const sent: number[] = []
    const handed: React.RefObject<never> = { current: null as never }
    function Harness(props: { tab: string }): React.ReactElement {
      head = usePinnedHead({
        headerHeight: 72,
        ready: true,
        tab: props.tab,
        anchorOnRow: false,
        tail: 30,
        cardRef: handed,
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
      card: node => {
        ;(head.cardBand.ref as unknown as (node: object) => void)(node)
      },
      handed: () => handed.current,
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

  it('tells a page how far its card is held, for what is in the card', async () => {
    const page = await landOnSecondTab()
    try {
      const card = { parentElement: null }
      page.card(card)
      expect(page.handed()).equals(card)
      const { y, collapse } = headAround({ parentElement: card })!
      expect(y.value).equals(page.landed)
      // Where the page was as the tab was chosen, and not where it went.
      expect(collapse.value).equals(200)
      expect(headAround({ parentElement: null })).equals(undefined)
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
    /** All there was to read has gone. */
    letsGo?: () => boolean
  }): Promise<{
    head: () => PinnedHead
    /** How often the screen has rendered. */
    renders: () => number
    /**
     * How far the pills are drawn below the page, as their animated style
     * has it now: it moves with the head's y and collapse.
     */
    pills: () => number
    /** The same of the card. */
    card: () => number
    /** A scroll event of any kind, at `y`. */
    event: (eventName: string, y: number) => Promise<void>
    sent: Array<{ y: number; animated?: boolean }>
    positions: Array<{ y: number; end: number }>
    room: () => number
    end: () => number
    /** The content laid out at another height, inside an `act`. */
    grow: (height: number) => void
    /** `grow`, and the frame its scroll command is sent in. */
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
    /** Android's keyboard room: its height on the page, and what the head is told. */
    keyboard: (
      height: number,
      told: { held: number; shrinking: boolean; lead?: number }
    ) => Promise<void>
    cleanup: () => Promise<void>
  }> {
    let head!: PinnedHead
    let keys = 0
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
        followsEnd: options.tail === true ? tail.followsEnd : undefined,
        letsGo: options.letsGo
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
    const drawnBelow = (style: unknown): number =>
      (
        style as {
          initial: {
            updater: () => { transform: Array<{ translateY: number }> }
          }
        }
      ).initial.updater().transform[0].translateY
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
          contentSize: { width: 390, height: bottom() + room() + keys },
          layoutMeasurement: { width: 390, height: 600 }
        })
      })
    }
    const scroll = async (y: number): Promise<void> => {
      await event('onScroll', y)
    }
    const grow = (next: number): void => {
      height = next
      head.content.handleLayout!(layout(260 + grown, height))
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
      pills: () => drawnBelow(head.pillBand.style),
      card: () => drawnBelow(head.cardBand.style),
      event,
      sent,
      positions,
      room,
      end: () => Math.max(200, bottom() - 600),
      grow,
      resize: async next => {
        await act(async () => {
          grow(next)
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
      keyboard: async (next, told) => {
        keys = next
        const { held, shrinking, lead } = head.screen.keyboardRoom!
        await act(async () => {
          held.value = told.held
          shrinking.value = told.shrinking
          lead.value = told.lead
        })
        await wait(40)
      },
      cleanup: async () => {
        await act(async () => {
          root.unmount()
        })
        host.remove()
      }
    }
  }

  /**
   * The page of a game opened at its plays: they are laid out, its end is
   * asked for in the same moment, and the screen is still only as long as
   * before them, so every scroll is cut off at `cut`.
   */
  async function cutOff(tail: boolean): Promise<{
    page: Awaited<ReturnType<typeof landAtTop>>
    cut: number
    /** Where each scroll sent since the page was cut off goes. */
    sentTo: () => number[]
  }> {
    const page = await landAtTop({ followEnd: true, tail, height: 500 })
    const cut = page.end()
    await page.scroll(0)
    const before = page.sent.length
    await act(async () => {
      page.grow(1500)
      page.head().scrollToEnd(true)
    })
    await page.scroll(cut)
    await page.wait(60)
    return { page, cut, sentTo: () => page.sent.slice(before).map(at => at.y) }
  }

  it('sends the page to its end until it stands there, when the end is asked for before the content is on the screen', async () => {
    const { page, sentTo } = await cutOff(false)
    try {
      const end = page.end()
      const waiting = sentTo().length
      expect(waiting).above(3)
      expect(page.sent.at(-1)).deep.equals({ y: end, animated: false })
      // The content is on the screen: the next one takes the page there.
      await page.scroll(end)
      const arrived = sentTo().length
      await page.wait(40)
      expect(sentTo().length - arrived).at.most(1)
      expect(new Set(sentTo())).deep.equals(new Set([end]))
      expect(page.pills()).equals(end - 200)
      // There, it glides to its end again when it is asked to.
      await page.wait(1000)
      await page.toEnd(true)
      expect(page.sent.at(-1)).deep.equals({ y: end, animated: true })
    } finally {
      await page.cleanup()
    }
  })

  it('states where its head is again once the page stands at the end it was sent to, not only before it came', async () => {
    const { page, sentTo } = await cutOff(false)
    try {
      const end = page.end()
      await page.scroll(end)
      await page.wait(20)
      const arrived = sentTo().length
      const said = page.told()
      await page.wait(1000)
      const after = sentTo().slice(arrived)
      // A pixel up and back: two scrolls, each of which draws the head.
      expect(after.slice(-2)).deep.equals([end - 1, end])
      for (const y of after.slice(-2)) await page.scroll(y)
      expect(page.told() - said).greaterThan(1)
      expect(page.pills()).equals(end - 200)
      // Said, the page is let go of.
      await page.wait(1000)
      expect(sentTo().length).equals(arrived + after.length)
    } finally {
      await page.cleanup()
    }
  })

  it('leaves the page to a finger that takes it on its way to the end', async () => {
    const { page, cut, sentTo } = await cutOff(true)
    try {
      await page.event('onScrollBeginDrag', cut)
      const taken = sentTo().length
      for (const y of [cut - 20, cut - 60]) await page.scroll(y)
      await page.event('onScrollEndDrag', cut - 60)
      await page.wait(1000)
      expect(sentTo().length).equals(taken)
      // The plays go on, and the page stays where the reader has it.
      await page.resize(1600)
      await page.wait(100)
      expect(sentTo().length).equals(taken)
    } finally {
      await page.cleanup()
    }
  })

  it('sends the page only to the last end when that moves on its way there', async () => {
    const { page, cut, sentTo } = await cutOff(false)
    try {
      const first = page.end()
      await page.resize(1620)
      const moved = sentTo().length
      const end = page.end()
      expect(end).equals(first + 120)
      await page.scroll(cut)
      await page.wait(60)
      const after = sentTo().slice(moved)
      expect(after.length).above(2)
      expect(new Set(after)).deep.equals(new Set([end]))
    } finally {
      await page.cleanup()
    }
  })

  it('draws the head where the page is when it never gets to the end it was sent to', async () => {
    const { page, cut, sentTo } = await cutOff(false)
    try {
      await page.wait(600)
      // Frame by frame no longer, but as ever while the room settles.
      expect(sentTo().length).at.most(40)
      await page.wait(500)
      // The pills under the header, and the card gone up with the page.
      expect(page.pills()).equals(cut - 200)
      expect(page.card()).equals(0)
      for (const [y, pills] of [
        [cut + 40, cut - 160],
        [100, 0],
        [cut, cut - 200]
      ]) {
        await page.scroll(y)
        expect(page.pills()).equals(pills)
        expect(page.card()).equals(0)
      }
    } finally {
      await page.cleanup()
    }
  })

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

  describe('with room kept for Android’s keyboard', () => {
    const PIN = 200
    it('lets the page come down as that room closes, its head in step, and puts back the same clamp otherwise', async () => {
      const page = await landAtTop({ followEnd: false })
      try {
        const end = page.end()
        await page.keyboard(300, { held: 300, shrinking: false })
        await page.scroll(end + 300)
        const sent = page.sent.length
        for (const left of [200, 100, 0]) {
          await page.keyboard(left, { held: 300, shrinking: true })
          await page.scroll(end + left)
          expect(page.pills()).equals(end + left - PIN)
        }
        await page.keyboard(0, { held: 0, shrinking: false })
        await page.wait(400)
        expect(page.sent).length(sent)
        expect(page.room()).equals(0)
        expect(page.pills()).equals(end - PIN)

        await page.keyboard(300, { held: 300, shrinking: false })
        await page.scroll(end + 300)
        await page.keyboard(100, { held: 300, shrinking: false })
        await page.scroll(end + 100)
        await page.wait(400)
        expect(page.sent.at(-1)!.y).equals(end + 300)
        expect(page.pills()).equals(end + 300 - PIN)
      } finally {
        await page.cleanup()
      }
    })

    it('stands where that room takes the page next, before its scroll is heard', async () => {
      const page = await landAtTop({ followEnd: false })
      try {
        const end = page.end()
        await page.keyboard(300, { held: 300, shrinking: false })
        await page.scroll(end + 300)
        const told = { held: 300, shrinking: true }
        await page.keyboard(200, { ...told, lead: end + 200 })
        expect(page.pills()).equals(end + 200 - PIN)
        await page.scroll(end + 200)
        expect(page.pills()).equals(end + 200 - PIN)
        await page.keyboard(200, told)
        expect(page.pills()).equals(end + 200 - PIN)
      } finally {
        await page.cleanup()
      }
    })

    it('keeps no space of its own for that room as the content changes height', async () => {
      const page = await landAtTop({ followEnd: false })
      try {
        await page.keyboard(300, { held: 300, shrinking: false })
        await page.scroll(page.end() + 300)
        await page.resize(1550)
        expect(page.room()).equals(0)
      } finally {
        await page.cleanup()
      }
    })

    it('keeps no space of its own for that room under a tab taken in hand before it was anchored', async () => {
      const page = await landAtTop({ followEnd: false })
      try {
        const at = page.end() + 300
        await page.keyboard(300, { held: 300, shrinking: false })
        await page.scroll(at)
        await act(async () => {
          page.head().select('stats')
        })
        await page.event('onScrollBeginDrag', at)
        await page.resize(1500)
        await page.event('onMomentumScrollEnd', at)
        await page.wait(20)
        expect(page.room()).equals(0)
      } finally {
        await page.cleanup()
      }
    })

    it('ends a jump still being kept as that room opens', async () => {
      const page = await landAtTop({ followEnd: false })
      try {
        const end = page.end()
        // Put back after a shrink, and kept there.
        await page.keyboard(300, { held: 0, shrinking: false })
        await page.scroll(end + 300)
        await page.keyboard(100, { held: 0, shrinking: false })
        await page.scroll(end + 100)
        // No layout tells of the room here, so the jump is a timer's, 250 ms
        // on: later on a busy machine, and kept for 900 ms from then.
        for (let turn = 0; turn < 30 && page.sent.at(-1)!.y === 0; turn++)
          await page.wait(20)
        expect(page.sent.at(-1)!.y).equals(end + 300)
        await page.keyboard(400, { held: 400, shrinking: false })
        const sent = page.sent.length
        await page.scroll(end + 350)
        expect(page.pills()).equals(end + 350 - PIN)
        await page.wait(900)
        expect(page.sent).length(sent)
      } finally {
        await page.cleanup()
      }
    })
  })

  it('lets a page go to its new end as all there was to read goes, and leaves one that is not past it', async () => {
    const page = await landAtTop({ followEnd: false, letsGo: () => true })
    try {
      const at = page.end() - 100
      await page.scroll(at)
      const sent = page.sent.length
      await page.resize(1450)
      expect(page.sent.slice(sent)).deep.equals([])
      await page.resize(900)
      expect(page.end()).lessThan(at)
      expect(page.room()).equals(0)
      expect(page.sent.at(-1)).deep.equals({ y: page.end(), animated: false })
      expect(page.positions.at(-1)).deep.equals({
        y: page.end(),
        end: page.end()
      })
    } finally {
      await page.cleanup()
    }
  })

  it('tells a screen of a page that stands at its new end, with no scroll to say so, as all there was to read goes', async () => {
    const page = await landAtTop({ followEnd: false, letsGo: () => true })
    try {
      // Where the pills pin: the end of a page with nothing under them.
      await page.scroll(200)
      const told = page.positions.length
      await page.resize(0)
      expect(page.end()).equals(200)
      expect(page.positions.slice(told)).deep.equals([{ y: 200, end: 200 }])
    } finally {
      await page.cleanup()
    }
  })

  it('tells a screen where its page is when it asks', async () => {
    const page = await landAtTop({ followEnd: false })
    try {
      await page.scroll(120)
      const told = page.positions.length
      await act(async () => {
        page.head().tellPosition()
      })
      expect(page.positions.slice(told)).deep.equals([
        { y: 120, end: page.end() }
      ])
    } finally {
      await page.cleanup()
    }
  })

  it('lets go of a page pulled to its top as all there was to read goes, though an ease began while it still followed', async () => {
    let gone = false
    const page = await landAtTop({ followEnd: true, letsGo: () => gone })
    try {
      await page.toEnd(false)
      await page.wait(1000)
      await page.scroll(page.end())
      // The hero starts to ease, and the screen stops at once.
      await act(async () => {
        page.head().content.ease!(-35, 300)
      })
      await page.wait(20)
      await page.follow(false)
      gone = true
      const sent = page.sent.length
      // Pulled to the top, there being nothing left to scroll through.
      await act(async () => {
        const handler = page.head().screen.onScroll as unknown as {
          workletEventHandler: { worklet: (event: unknown) => void }
        }
        handler.workletEventHandler.worklet({
          eventName: 'onScroll',
          contentOffset: { x: 0, y: 0 },
          contentSize: { width: 390, height: 600 },
          layoutMeasurement: { width: 390, height: 600 }
        })
      })
      await page.resize(0)
      await page.wait(450)
      expect(page.sent.slice(sent).at(-1)).deep.equals({
        y: page.end(),
        animated: false
      })
      expect(page.positions.at(-1)).deep.equals({
        y: page.end(),
        end: page.end()
      })
    } finally {
      await page.cleanup()
    }
  })

  it('does not put a page back that the scroll view pulls to its end as all there was to read goes', async () => {
    const page = await landAtTop({ followEnd: false, letsGo: () => true })
    try {
      const at = page.end()
      await page.scroll(at)
      const sent = page.sent.length
      // Pulled back before the shorter content is laid out.
      await act(async () => {
        const handler = page.head().screen.onScroll as unknown as {
          workletEventHandler: { worklet: (event: unknown) => void }
        }
        handler.workletEventHandler.worklet({
          eventName: 'onScroll',
          contentOffset: { x: 0, y: at - 150 },
          contentSize: { width: 390, height: at - 150 + 600 },
          layoutMeasurement: { width: 390, height: 600 }
        })
      })
      await page.wait(400)
      expect(page.sent.length).greaterThan(sent)
      expect(page.room()).equals(0)
      // Shorter by as much, laid out: its end is where it was pulled to.
      await page.resize(1350)
      await page.wait(300)
      expect(page.end()).equals(at - 150)
      expect(page.sent.at(-1)).deep.equals({ y: at - 150, animated: false })
      expect(page.room()).equals(0)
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

  it('sizes the page once for what opens under the pills, after it has opened, anchoring nothing meanwhile', async () => {
    const page = await landAtTop({ followEnd: false, height: 100 })
    try {
      expect(page.room()).equals(338)
      const renders = page.renders()
      const sent = page.sent.length
      await act(async () => {
        page.head().pillBand.ease!(100, 300)
      })
      for (const grown of [40, 80, 100]) {
        await act(async () => {
          const { pillBand, content } = page.head()
          pillBand.handleLayout!(layoutOf(200, 60 + grown))
          content.handleLayout!(layoutOf(260 + grown, 100))
        })
        await page.wait(20)
      }
      expect(page.room()).equals(338)
      expect(page.renders()).equals(renders)
      expect(page.sent.length).equals(sent)
      await page.wait(450)
      expect(page.room()).equals(238)
      expect(page.renders()).equals(renders + 1)
    } finally {
      await page.cleanup()
    }
  })

  it('makes the room for what closes under the pills before it shrinks', async () => {
    const page = await landAtTop({ followEnd: false })
    try {
      expect(page.room()).equals(0)
      await act(async () => {
        page.head().pillBand.ease!(-120, 300)
      })
      expect(page.room()).equals(120)
      await act(async () => {
        page.head().pillBand.handleLayout!(layoutOf(200, 40))
      })
      expect(page.room()).equals(120)
      await page.wait(450)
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

  it('gives every shrink of one commit its room, not only the last', async () => {
    const page = await landAtTop({ followEnd: false })
    try {
      const renders = page.renders()
      await act(async () => {
        page.head().content.ease!(-120, 300)
        page.head().content.ease!(-80, 300)
      })
      expect(page.room()).equals(200)
      expect(page.renders(), 'one render for both').equals(renders + 1)
      await page.resize(1300)
      expect(page.room()).equals(200)
      await page.wait(450)
      expect(page.room()).equals(0)
    } finally {
      await page.cleanup()
    }
  })

  it('sizes the room once as the card above the pills eases its height, and then for where the pills came to rest', async () => {
    const page = await landAtTop({ followEnd: false, height: 100 })
    try {
      const room = page.room()
      const renders = page.renders()
      const band = async (y: number): Promise<void> => {
        const event: unknown = {
          nativeEvent: { layout: { x: 0, y, width: 390, height: 60 } }
        }
        await act(async () => {
          page.head().pillBand.handleLayout!(event as never)
        })
      }
      await act(async () => {
        page.head().cardBand.ease!(60, 300)
      })
      for (const grown of [10, 30, 50, 60]) await band(200 + grown)
      expect(page.room()).equals(room)
      expect(page.renders()).equals(renders)
      await page.wait(450)
      expect(page.room()).equals(room + 60)
      expect(page.renders()).equals(renders + 1)
    } finally {
      await page.cleanup()
    }
  })

  it('gives two shrinks told at once the room of both, and keeps it as the card above the pills eases too', async () => {
    const page = await landAtTop({ followEnd: false })
    try {
      const at = page.end()
      await page.scroll(at)
      const sent = page.sent.length
      await act(async () => {
        page.head().content.ease!(-68, 300)
        page.head().content.ease!(-60, 300)
      })
      expect(page.room()).equals(128)
      // The card's line grows, a little a frame, as the content shortens.
      for (const [step, height] of [1480, 1430, 1372].entries()) {
        const event: unknown = {
          nativeEvent: {
            layout: { x: 0, y: 200 + 6 * step, width: 390, height: 60 }
          }
        }
        await act(async () => {
          page.head().pillBand.handleLayout!(event as never)
        })
        expect(page.room()).equals(128)
        await page.resize(height)
        expect(page.room()).equals(128)
      }
      // The ease over, what it needs to stay where it is, and never moved.
      await page.wait(450)
      expect(page.room()).equals(128)
      expect(page.sent.length).equals(sent)
    } finally {
      await page.cleanup()
    }
  })

  it('follows an ease that holds it past its time to its end, and sizes the page only then, once the last has ended', async () => {
    const page = await landAtTop({ followEnd: false })
    try {
      const at = page.end()
      await page.scroll(at)
      const sent = page.sent.length
      let ends: Array<(() => void) | undefined> = []
      await act(async () => {
        ends = [
          page.head().content.ease!(-68, 100, true),
          page.head().content.ease!(-60, 100, true)
        ]
      })
      expect(ends.every(end => end != null)).equals(true)
      expect(page.room()).equals(128)
      // The time told is long over: the page is still held, frame by frame.
      await page.wait(300)
      const renders = page.renders()
      for (const height of [1480, 1430]) {
        await page.resize(height)
        expect(page.room()).equals(128)
      }
      // Ended twice, it counts once.
      ends[0]!()
      ends[0]!()
      await page.wait(100)
      await page.resize(1400)
      expect(page.room()).equals(128)
      expect(page.renders()).equals(renders)
      await page.resize(1372)
      ends[1]!()
      await page.wait(100)
      expect(page.room()).equals(128)
      expect(page.sent.length).equals(sent)
      // Let go, it is sized as the content lays out.
      await page.scroll(0)
      await page.resize(1300)
      expect(page.room()).not.equals(128)
    } finally {
      await page.cleanup()
    }
  })

  it('holds the page for the time told when the ease ends sooner', async () => {
    const page = await landAtTop({ followEnd: false })
    try {
      await page.scroll(page.end())
      let end: (() => void) | undefined
      await act(async () => {
        end = page.head().content.ease!(-200, 300, true)
      })
      end!()
      await page.wait(100)
      const renders = page.renders()
      await page.resize(1400)
      expect(page.renders(), 'still held').equals(renders)
      expect(page.room()).equals(200)
    } finally {
      await page.cleanup()
    }
  })

  it('gives what closes under the pills and what shrinks in the content in one commit their own room, each once', async () => {
    const page = await landAtTop({ followEnd: false })
    try {
      await act(async () => {
        page.head().pillBand.ease!(-225, 300)
        page.head().content.ease!(-80, 300)
      })
      expect(page.room()).equals(305)
      await page.wait(450)
      expect(page.room()).equals(0)
    } finally {
      await page.cleanup()
    }
  })

  it('brings a view of the content back under the pills, eased or at once, with room for the page as the content gets shorter', async () => {
    const page = await landAtTop({ followEnd: false })
    const at = (top: number): never => {
      const node: unknown = { getBoundingClientRect: () => ({ top }) }
      return node as never
    }
    const show = async (offset: number, animated: boolean): Promise<void> => {
      await act(async () => {
        const { ref, show } = page.head().content
        ;(ref as { current: unknown }).current = at(-700)
        show!(at(-700 + offset), animated)
      })
      await page.wait(20)
    }
    try {
      // Still in sight: nothing moves.
      await page.scroll(200)
      const sent = page.sent.length
      await show(0, true)
      expect(page.sent.length).equals(sent)
      await page.scroll(900)
      await show(0, true)
      expect(page.sent.at(-1)).deep.equals({ y: 200, animated: true })
      expect(page.room()).equals(1500)
      await page.resize(300)
      await page.scroll(200)
      await page.wait(700)
      // The room the pills need to stay pinned, and no more.
      expect(page.room()).equals(200 + 600 - (72 + 260 + 300 + 30))
      await page.resize(1500)
      await page.scroll(900)
      await show(120, false)
      expect(page.sent.at(-1)).deep.equals({ y: 320, animated: false })
      expect(page.pills()).equals(120)
      // Not under a finger.
      await page.scroll(900)
      await page.event('onScrollBeginDrag', 900)
      const before = page.sent.length
      await show(0, true)
      expect(page.sent.length).equals(before)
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

  describe('native pinned schedule anchoring: the glass the pills carry', () => {
    const HEADER = 72
    const PIN_AT = 200
    const BAND = 60
    let head!: PinnedHead
    let carried: boolean | undefined
    function Header(): null {
      carried = usePinned()
      return null
    }
    function Harness(): React.ReactElement {
      head = usePinnedHead({
        headerHeight: HEADER,
        ready: true,
        tab: 'info',
        anchorOnRow: false,
        tail: 30,
        onScroll: () => undefined
      })
      // As the pill band does: whether its scene is the stack's top.
      const top = useSceneTop()
      const { setTop } = head.pillBand
      useLayoutEffect(() => {
        setTop(top)
      }, [setTop, top])
      return (
        <>
          <Animated.View testID="glass" style={head.pillBand.glassStyle} />
          <Animated.View testID="floor" style={head.pillBand.floorStyle} />
        </>
      )
    }
    let host: HTMLDivElement
    let root: ReturnType<typeof createRoot> | undefined
    const draw = async (top: boolean, band = true): Promise<void> => {
      await act(async () => {
        root!.render(
          <>
            <Header />
            {band && (
              <SceneTopProvider value={top}>
                <Harness />
              </SceneTopProvider>
            )}
          </>
        )
      })
    }
    const layout = (y: number, height: number): never => {
      const event: unknown = {
        nativeEvent: { layout: { x: 0, y, width: 390, height } }
      }
      return event as never
    }
    const frames = async (): Promise<void> => {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 50))
      })
    }
    const emit = (y: number): void => {
      const handler = head.screen.onScroll as unknown as {
        workletEventHandler: { worklet: (event: unknown) => void }
      }
      handler.workletEventHandler.worklet({
        eventName: 'onScroll',
        contentOffset: { x: 0, y },
        contentSize: { width: 390, height: 3000 },
        layoutMeasurement: { width: 390, height: 600 }
      })
    }
    const scroll = async (y: number): Promise<void> => {
      await act(async () => {
        emit(y)
      })
      await frames()
    }
    const pane = (): { top: string; height: string } => {
      const node = host.querySelector<HTMLElement>('[data-testid="glass"]')!
      return { top: node.style.top, height: node.style.height }
    }
    const mount = async (top = true): Promise<void> => {
      host = document.createElement('div')
      document.body.append(host)
      root = createRoot(host)
      await draw(top)
      // Lands where it is sent, as a page with room would.
      ;(head.screen.scrollRef as unknown as (node: unknown) => void)({
        scrollTo: ({ y }: { y: number }): void => {
          emit(y)
        }
      })
      await act(async () => {
        head.screen.onLayout!(layout(0, 600))
        head.pillBand.handleLayout!(layout(PIN_AT, BAND))
        head.content.handleLayout!(layout(PIN_AT + BAND, 2000))
        head.spacer.handleLayout!(
          layout(0, (head.spacer.style as { height: number }).height)
        )
      })
      // The first tab lands, through the anchor's own retries.
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 1000))
      })
    }
    afterEach(async () => {
      await act(async () => {
        root?.unmount()
      })
      root = undefined
      host?.remove()
    })

    it('animates the pane from the scroll and the band’s measured height', async () => {
      await mount()
      // Held still three band-heights out, further than it is ever shown.
      expect(pane()).deep.equals({
        top: `${-(HEADER + 3 * BAND)}px`,
        height: `${HEADER}px`
      })
      await scroll(10)
      expect(pane().top).equals(`${-(HEADER + 3 * BAND)}px`)
      await scroll(PIN_AT - 2 * BAND)
      expect(pane()).deep.equals({
        top: `${-(HEADER + 2 * BAND)}px`,
        height: `${HEADER}px`
      })
      await scroll(PIN_AT - BAND / 2)
      expect(pane()).deep.equals({
        top: `${-(HEADER + BAND / 2)}px`,
        height: `${HEADER + BAND / 2}px`
      })
      await scroll(PIN_AT + 300)
      expect(pane()).deep.equals({
        top: `${-HEADER}px`,
        height: `${HEADER + BAND}px`
      })
      // A taller band grows further.
      await act(async () => {
        head.pillBand.handleLayout!(layout(PIN_AT, 90))
      })
      await frames()
      expect(pane().height).equals(`${HEADER + 90}px`)
    })

    it('draws the pane and the floor as tall as the pills and what is under them in every frame, with no layout', async () => {
      await mount()
      const floor = (): string =>
        host.querySelector<HTMLElement>('[data-testid="floor"]')!.style.top
      const { pillBand } = head
      await act(async () => {
        pillBand.handlePillsLayout!(layout(0, BAND))
      })
      await scroll(PIN_AT + 300)
      // Nothing under them: as a band of pills alone.
      expect(pane().height).equals(`${HEADER + BAND}px`)
      for (const drawn of [12, 90, 200, 245, 130, 3, 0]) {
        await act(async () => {
          pillBand.underDrawn!.value = drawn
        })
        await frames()
        expect(pane().height, String(drawn)).equals(
          `${HEADER + BAND + drawn}px`
        )
        expect(floor(), String(drawn)).equals(`${BAND + drawn}px`)
      }
      // As tall as its layout: the band's own is what there is.
      await act(async () => {
        pillBand.underDrawn!.value = -1
        pillBand.handleLayout!(layout(PIN_AT, BAND + 245))
      })
      await frames()
      expect(pane().height).equals(`${HEADER + BAND + 245}px`)
      // The next band has pills alone, and has not been laid out yet.
      await act(async () => {
        pillBand.handlePillsLayout!(undefined)
      })
      await frames()
      expect(pane().height).equals(`${HEADER + BAND}px`)
    })

    it('grows over the pills’ own height however tall what is under them is', async () => {
      await mount()
      const under = 245
      const { pillBand } = head
      await act(async () => {
        pillBand.handlePillsLayout!(layout(0, BAND))
        pillBand.underDrawn!.value = under
        pillBand.handleLayout!(layout(PIN_AT, BAND + under))
      })
      // The pills are their own height from the pin: the card shows whole.
      await scroll(PIN_AT - BAND)
      expect(pane()).deep.equals({
        top: `${-(HEADER + BAND)}px`,
        height: `${HEADER}px`
      })
      await scroll(PIN_AT)
      expect(pane().height).equals(`${HEADER + BAND + under}px`)
      // Far off, the header has its glass back as with the pills alone.
      await scroll(PIN_AT - 2 * BAND)
      expect(carried).equals(false)
    })

    it('still grows over the pills alone in the band itself, after the page’s room has changed', async () => {
      // The band as a screen draws it, on the phone's head.
      function Banded(): React.ReactElement {
        head = usePinnedHead({
          headerHeight: HEADER,
          ready: true,
          tab: 'recap',
          anchorOnRow: false,
          tail: 30,
          onScroll: () => undefined
        })
        return (
          <PillBand part={head.pillBand} under={<Animated.View />}>
            <Animated.View testID="pills" />
          </PillBand>
        )
      }
      const under = 245
      const glass = (): { top: string; height: string } => {
        const { top, height } = host.querySelector<HTMLElement>(
          '[data-testid="pill-band-glass"]'
        )!.style
        return { top, height }
      }
      host = document.createElement('div')
      document.body.append(host)
      root = createRoot(host)
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <Banded />
          </ThemeProvider>
        )
      })
      ;(head.screen.scrollRef as unknown as (node: unknown) => void)({
        scrollTo: ({ y }: { y: number }): void => {
          emit(y)
        }
      })
      // The pills are laid out once, as on a phone, where only a change of
      // their own place or size would say it again.
      await act(async () => {
        head.pillBand.handlePillsLayout!(layout(0, BAND))
      })
      const room = (): number =>
        (head.spacer.style as { height: number }).height
      const before = room()
      await act(async () => {
        head.screen.onLayout!(layout(0, 600))
        head.pillBand.handleLayout!(layout(PIN_AT, BAND))
        head.content.handleLayout!(layout(PIN_AT + BAND, 100))
      })
      expect(room(), 'the room changed').not.equals(before)
      await act(async () => {
        head.spacer.handleLayout!(layout(0, room()))
        await new Promise(resolve => setTimeout(resolve, 1000))
      })
      await act(async () => {
        head.pillBand.underDrawn!.value = under
        head.pillBand.handleLayout!(layout(PIN_AT, BAND + under))
      })
      // Most of a player short of the pin, the card above shows whole.
      await scroll(PIN_AT - 1.5 * BAND)
      expect(glass()).deep.equals({
        top: `${-(HEADER + 1.5 * BAND)}px`,
        height: `${HEADER}px`
      })
      await scroll(PIN_AT)
      expect(glass().height).equals(`${HEADER + BAND + under}px`)
    })

    it('says how far the pills have moved to stay under the header', async () => {
      await mount()
      await scroll(PIN_AT - 20)
      expect(head.pillsShift!.value).equals(0)
      await scroll(PIN_AT + 120)
      expect(head.pillsShift!.value).equals(120)
    })

    it('reports a band-height before the pane grows, and when it goes back past that', async () => {
      await mount()
      expect(carried).equals(false)
      await scroll(PIN_AT - 2 * BAND)
      expect(carried).equals(false)
      // The pane is still the header's height, exactly over the header.
      await scroll(PIN_AT - 2 * BAND + 2)
      expect(carried).equals(true)
      expect(pane().height).equals(`${HEADER}px`)
      await scroll(PIN_AT + 100)
      expect(carried).equals(true)
      await scroll(10)
      expect(carried).equals(false)
    })

    it('keeps the band’s page below the pane where the pane has not reached', async () => {
      await mount()
      const floor = (): string =>
        host.querySelector<HTMLElement>('[data-testid="floor"]')!.style.top
      expect(floor()).equals('0px')
      await scroll(PIN_AT - BAND / 4)
      expect(floor()).equals(`${BAND / 2}px`)
      await scroll(PIN_AT + 50)
      expect(floor()).equals(`${BAND}px`)
    })

    it('reports nothing while its scene is not the top', async () => {
      await mount(false)
      await scroll(PIN_AT)
      expect(carried).equals(false)
    })

    it('lets go while covered and reports again after Back with no new scroll', async () => {
      await mount()
      await scroll(PIN_AT + 100)
      expect(carried).equals(true)
      // A push over it: progress stays 1, and no reaction runs.
      await draw(false)
      expect(carried).equals(false)
      // Back: still pinned, still no reaction; the kept progress reports.
      await draw(true)
      expect(carried).equals(true)
      // And it lets go as it unmounts.
      await draw(true, false)
      expect(carried).equals(false)
    })

    it('stays let go when a report sent before it unmounted lands after', async () => {
      await mount()
      expect(carried).equals(false)
      // The reaction sends its change to the JS thread as a microtask: hold
      // those until the band has unmounted.
      const held: Array<() => void> = []
      const queue = globalThis.queueMicrotask
      globalThis.queueMicrotask = (task: () => void): void => {
        held.push(task)
      }
      try {
        emit(PIN_AT)
        await new Promise(resolve => setTimeout(resolve, 50))
      } finally {
        globalThis.queueMicrotask = queue
      }
      expect(held.length).greaterThan(0)
      await draw(true, false)
      await act(async () => {
        for (const task of held) task()
      })
      expect(carried).equals(false)
    })
  })
})
