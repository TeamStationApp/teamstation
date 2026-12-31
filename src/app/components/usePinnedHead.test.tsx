import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useLayoutEffect, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { LayoutChangeEvent } from 'react-native'

import { usePinned } from './pinnedGlass'
import type { PinnedHead } from './pinnedHead'
import { SceneTopProvider, useSceneTop } from './sceneTop'
import { usePinnedHead } from './usePinnedHead'

/**
 * The browser's pinned head, against a page whose layout is played by hand:
 * jsdom lays nothing out, so each band reports the rectangle a browser would,
 * given the scroll offset and whether the band is stuck.
 */
const HEADER = 100
const VIEWPORT = 800
/** The column's gap and the screen's bottom margin, below the room. */
const TAIL = 150

/** Natural tops and heights, in page coordinates (the column starts at 100). */
const LAYOUT = {
  column: { top: HEADER, height: 2000 },
  card: { top: HEADER, height: 200 },
  pills: { top: HEADER + 200, height: 60 },
  content: { top: HEADER + 280, height: 1000 },
  row: { top: HEADER + 280 + 500, height: 90 }
}
const PIN_AT = LAYOUT.pills.top - LAYOUT.column.top

let root: Root | undefined
let host: HTMLElement | undefined
let scrollTop = 0

interface HarnessProps {
  tab: string
  ready: boolean
  anchorOnRow: boolean
  /** Its page drawn after it slides in, as `TabPages` keeps one. */
  late?: boolean
  /** Asks where the page is, into `positions`. */
  track?: boolean
  followEnd?: boolean
  /** Whether the page follows its end this moment, read live. */
  followsEnd?: () => boolean
  /** All there was to read has gone. */
  letsGo?: () => boolean
}

interface SceneProps extends HarnessProps {
  /** Whether its scene is the stack's top: false once one is pushed over it. */
  top?: boolean
}

let head: PinnedHead | undefined
let drawPage: (() => void) | undefined
const calls: string[] = []
const positions: Array<{ y: number; end: number }> = []
const named = (name: string): HTMLElement =>
  document.querySelector<HTMLElement>(`[data-name="${name}"]`)!

const ref = (value: unknown): React.Ref<HTMLDivElement> =>
  value as React.Ref<HTMLDivElement>

/** A spinner, until its own commit draws the page: the screen's does not. */
function LatePage(props: { head: PinnedHead }): React.ReactElement {
  const [drawn, setDrawn] = useState(false)
  drawPage = () => {
    setDrawn(true)
  }
  return drawn ? (
    <div data-name="content" ref={ref(props.head.content.ref)}>
      <div data-name="row" ref={ref(props.head.nextRow.ref)} />
    </div>
  ) : (
    <div data-name="spinner" />
  )
}

function Harness(props: HarnessProps): React.ReactElement {
  const { tab, ready, anchorOnRow, late = false, track = false } = props
  head = usePinnedHead({
    followEnd: props.followEnd,
    followsEnd: props.followsEnd,
    letsGo: props.letsGo,
    onPosition: track
      ? at => {
          positions.push(at)
        }
      : undefined,
    headerHeight: HEADER,
    ready,
    tab,
    anchorOnRow,
    tail: TAIL,
    onScroll: () => {
      // What the hand-off would read: the styles are already written.
      calls.push(`scroll card=${named('card').style.top}`)
    }
  })
  // As the pill band does: whether its scene is the stack's top.
  const top = useSceneTop()
  const { setTop } = head.pillBand
  useLayoutEffect(() => {
    setTop(top)
  }, [setTop, top])
  return (
    <div
      data-name="scroller"
      style={{ overflowY: 'auto' }}
      onScroll={() => {
        ;(head!.screen.onScroll as () => void)()
      }}
    >
      <div data-name="column">
        <div data-name="card" ref={ref(head.cardBand.ref)} />
        <div data-name="pills" ref={ref(head.pillBand.ref)}>
          <div data-name="glass" ref={ref(head.pillBand.glassRef)} />
          <div data-name="floor" ref={ref(head.pillBand.floorRef)} />
        </div>
        {late ? (
          <LatePage key={tab} head={head} />
        ) : (
          <div key={tab} data-name="content" ref={ref(head.content.ref)}>
            {anchorOnRow && <div data-name="row" ref={ref(head.nextRow.ref)} />}
          </div>
        )}
        <div data-name="spacer" ref={ref(head.spacer.ref)} />
      </div>
    </div>
  )
}

/** Whether any band carries the header's glass, as the header reads it. */
let carried: boolean | undefined
function Header(): null {
  carried = usePinned()
  return null
}

/** The harness in its scene, under the shell's header. */
function Scene(props: SceneProps): React.ReactElement {
  return (
    <>
      <Header />
      <SceneTopProvider value={props.top ?? true}>
        <Harness {...props} />
      </SceneTopProvider>
    </>
  )
}

/**
 * Every element reports the rectangle a browser would draw for it now: its
 * natural place less the scroll, or where it is stuck.
 */
const original = {
  // eslint-disable-next-line @typescript-eslint/unbound-method -- restored onto the prototype it came from
  rect: HTMLElement.prototype.getBoundingClientRect,
  clientHeight: Object.getOwnPropertyDescriptor(
    Element.prototype,
    'clientHeight'
  ),
  scrollTop: Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop'),
  offsetHeight: Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    'offsetHeight'
  )
}
function installLayout(): void {
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const name = this.dataset.name
    if (name === 'scroller') {
      return {
        top: 0,
        bottom: VIEWPORT,
        height: VIEWPORT
      } as unknown as DOMRect
    }
    if (name === 'spacer') {
      const height =
        this.style.height === '' ? 0 : Number.parseFloat(this.style.height)
      return { top: 0, bottom: height, height } as unknown as DOMRect
    }
    const place = LAYOUT[name as keyof typeof LAYOUT]
    if (place == null) return original.rect.call(this)
    let at = place.top - scrollTop
    if (this.style.position === 'sticky') {
      at = Math.max(at, Number.parseFloat(this.style.top))
    }
    // Where a move under way draws it.
    at += Number(/(-?\d+)\)$/.exec(this.style.transform)?.[1] ?? 0)
    return {
      top: at,
      bottom: at + place.height,
      height: place.height
    } as unknown as DOMRect
  }
  Object.defineProperty(Element.prototype, 'clientHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return this.dataset.name === 'scroller' ? VIEWPORT : 0
    }
  })
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get(this: HTMLElement) {
      const { name } = this.dataset
      return name === 'pills' || name === 'card' ? LAYOUT[name].height : 0
    }
  })
  Object.defineProperty(Element.prototype, 'scrollTop', {
    configurable: true,
    get(this: HTMLElement) {
      return this.dataset.name === 'scroller' ? scrollTop : 0
    },
    set(this: HTMLElement, y: number) {
      if (this.dataset.name === 'scroller') scrollTop = y
    }
  })
}

let props: SceneProps = { tab: 'videos', ready: true, anchorOnRow: false }

async function mount(initial: Partial<SceneProps> = {}): Promise<void> {
  installLayout()
  scrollTop = 0
  calls.length = 0
  positions.length = 0
  props = { tab: 'videos', ready: true, anchorOnRow: false, ...initial }
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(<Scene {...props} />)
  })
}

async function rerender(patch: Partial<SceneProps>): Promise<void> {
  props = { ...props, ...patch }
  await act(async () => {
    root!.render(<Scene {...props} />)
  })
}

async function setScroll(y: number): Promise<void> {
  scrollTop = y
  await act(async () => {
    named('scroller').dispatchEvent(new window.Event('scroll'))
  })
}

/** A pill tapped: the head is told, and the new tab drawn, in one render. */
async function select(tab: string, anchorOnRow: boolean): Promise<void> {
  props = { ...props, tab, anchorOnRow }
  await act(async () => {
    head!.select(tab)
    root!.render(<Scene {...props} />)
  })
}

afterEach(async function () {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  host?.remove()
  host = undefined
  HTMLElement.prototype.getBoundingClientRect = original.rect
  for (const key of ['clientHeight', 'scrollTop'] as const) {
    const descriptor = original[key]
    if (descriptor != null)
      Object.defineProperty(Element.prototype, key, descriptor)
  }
  if (original.offsetHeight != null)
    Object.defineProperty(
      HTMLElement.prototype,
      'offsetHeight',
      original.offsetHeight
    )
})

describe('the pinned head in a browser', function () {
  it('sticks the pills under the header and leaves the card in the flow', async function () {
    await mount()
    expect(named('pills').style.position).equals('sticky')
    expect(named('pills').style.top).equals(`${HEADER}px`)
    expect(named('card').style.position).equals('')
    expect(named('scroller').scrollTop).equals(0)
  })

  it('makes room so even a short tab can be dragged until the pills pin', async function () {
    await mount()
    // Content ends at 1380; pinning needs 200 + 800 of page below the top.
    expect(named('spacer').style.height).equals('0px')
    LAYOUT.content.height = 300
    try {
      await select('team', false)
      const bottom = LAYOUT.content.top + 300
      // Exactly enough: with the tail below it, the page stops where the
      // pills pin over the tab's top, not past it.
      expect(named('spacer').style.height).equals(
        `${PIN_AT + VIEWPORT - (bottom + TAIL)}px`
      )
    } finally {
      LAYOUT.content.height = 1000
    }
  })

  it('opens the schedule at its next game without moving the card', async function () {
    await mount()
    await select('schedule', true)
    const rowOffset = LAYOUT.row.top - LAYOUT.content.top
    expect(named('scroller').scrollTop).equals(rowOffset)
    // Held: both bands stuck exactly where they were drawn at rest.
    expect(named('card').style.position).equals('sticky')
    expect(named('card').style.top).equals(`${HEADER}px`)
    expect(named('pills').style.top).equals(`${HEADER + PIN_AT}px`)
    expect(calls.at(-1)).equals(`scroll card=${HEADER}px`)
  })

  it('ignores the scroll its own jump causes', async function () {
    await mount()
    await select('schedule', true)
    await setScroll(named('scroller').scrollTop)
    expect(named('card').style.top).equals(`${HEADER}px`)
  })

  it('brings a view of the content back under the pills, eased or at once, only when it has gone up under them', async function () {
    await mount()
    const show = async (animated: boolean): Promise<void> => {
      await act(async () => {
        head!.content.show!(named('content') as never, animated)
      })
    }
    await setScroll(PIN_AT)
    await show(false)
    expect(scrollTop).equals(PIN_AT)
    await setScroll(900)
    await show(false)
    expect(scrollTop).equals(PIN_AT)
    expect(named('pills').style.top).equals(`${HEADER}px`)
    await setScroll(900)
    const eased: unknown[] = []
    named('scroller').scroll = (to: unknown) => {
      eased.push(to)
    }
    await show(true)
    expect(eased).deep.equals([{ top: PIN_AT, behavior: 'smooth' }])
    // Ahead of its last scroll as the content resizes: not put back.
    scrollTop = 600
    await rerender({ ready: true })
    expect(scrollTop).equals(600)
  })

  it('takes the head up with the content, and back down to the top', async function () {
    await mount()
    await select('schedule', true)
    const anchor = named('scroller').scrollTop
    await setScroll(anchor - 200)
    expect(named('card').style.top).equals(`${HEADER}px`)
    await setScroll(anchor - 200 + 60)
    expect(named('card').style.top).equals(`${HEADER - 60}px`)
    expect(named('pills').style.top).equals(`${HEADER + PIN_AT - 60}px`)
    expect(calls.at(-1)).equals(`scroll card=${HEADER - 60}px`)
    await setScroll(0)
    expect(named('card').style.position).equals('')
    expect(named('pills').style.top).equals(`${HEADER}px`)
  })

  it('measures where the pills belong, not where they are stuck', async function () {
    await mount()
    // Pinned in step, far down the page: the pills report the header's edge.
    await setScroll(900)
    expect(named('pills').getBoundingClientRect().top).equals(HEADER)
    await select('schedule', true)
    const rowOffset = LAYOUT.row.top - LAYOUT.content.top
    expect(named('scroller').scrollTop).equals(rowOffset + PIN_AT)
    expect(named('pills').style.top).equals(`${HEADER}px`)
  })

  it('keeps pinned pills pinned when a tab starts at its top', async function () {
    await mount()
    await setScroll(900)
    await select('stats', false)
    expect(named('scroller').scrollTop).equals(PIN_AT)
    expect(named('card').style.position).equals('')
    expect(named('pills').style.top).equals(`${HEADER}px`)
  })

  it('holds the head while the new tab lands, whatever the page does', async function () {
    await mount()
    await setScroll(900)
    props = { ...props, tab: 'videos' }
    await act(async () => {
      head!.select('videos')
      // The provisional room: wherever the page is, plus a screen.
      expect(named('spacer').style.height).equals(`${900 + VIEWPORT}px`)
      // A clamp as short content lands is not a scroll the head follows.
      scrollTop = 150
      named('scroller').dispatchEvent(new window.Event('scroll'))
      root!.render(<Scene {...props} />)
    })
    expect(named('scroller').scrollTop).equals(PIN_AT)
    expect(named('pills').style.top).equals(`${HEADER}px`)
  })

  it('waits for the content before anchoring', async function () {
    await mount({ ready: false })
    expect(named('scroller').scrollTop).equals(0)
    await rerender({ ready: false, tab: 'schedule', anchorOnRow: true })
    expect(named('scroller').scrollTop).equals(0)
    await rerender({ ready: true })
    expect(named('scroller').scrollTop).equals(
      LAYOUT.row.top - LAYOUT.content.top
    )
  })

  it('opens a kept schedule at its next game once it is drawn, pinned pills staying pinned', async function () {
    const watchers: Array<() => void> = []
    const observed = new Set<Element>()
    const globals = globalThis as { ResizeObserver?: unknown }
    const before = globals.ResizeObserver
    globals.ResizeObserver = class {
      constructor(callback: () => void) {
        watchers.push(callback)
      }

      observe(node: Element): void {
        observed.add(node)
      }

      unobserve(node: Element): void {
        observed.delete(node)
      }

      disconnect(): void {
        observed.clear()
      }
    }
    try {
      await mount()
      await setScroll(PIN_AT + 300)
      expect(named('pills').style.top).equals(`${HEADER}px`)
      props = { ...props, late: true }
      await select('schedule', true)
      // A spinner: the tab stands at its top, with the pills where they were.
      expect(named('scroller').scrollTop).equals(PIN_AT)
      expect(named('pills').style.top).equals(`${HEADER}px`)
      // Landed: the page draws itself, and the screen does not commit.
      await act(async () => {
        drawPage!()
      })
      expect(observed.has(named('content'))).equals(true)
      await act(async () => {
        for (const watcher of watchers) watcher()
      })
      const rowOffset = LAYOUT.row.top - LAYOUT.content.top
      expect(named('scroller').scrollTop).equals(PIN_AT + rowOffset)
      expect(named('pills').style.top).equals(`${HEADER}px`)
    } finally {
      globals.ResizeObserver = before
    }
  })

  it('holds the head while a kept tab at its top is drawn, whatever the page does', async function () {
    const watchers: Array<() => void> = []
    const globals = globalThis as { ResizeObserver?: unknown }
    const before = globals.ResizeObserver
    globals.ResizeObserver = class {
      constructor(callback: () => void) {
        watchers.push(callback)
      }

      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    try {
      await mount()
      await setScroll(PIN_AT + 300)
      props = { ...props, late: true }
      await select('stats', false)
      expect(named('scroller').scrollTop).equals(PIN_AT)
      // Landed: a long list drawing has the page shorter for a moment, which
      // pulls it to the top without anybody scrolling.
      await act(async () => {
        drawPage!()
        scrollTop = 0
        named('scroller').dispatchEvent(new window.Event('scroll'))
      })
      await act(async () => {
        for (const watcher of watchers) watcher()
      })
      expect(named('scroller').scrollTop).equals(PIN_AT)
      expect(named('pills').style.top).equals(`${HEADER}px`)
    } finally {
      globals.ResizeObserver = before
    }
  })

  it('reads where the pills pin again when the card changes height', async function () {
    // jsdom has no ResizeObserver: a stand-in that the test can fire.
    const watchers: Array<() => void> = []
    const observed = new Set<Element>()
    const globals = globalThis as { ResizeObserver?: unknown }
    const before = globals.ResizeObserver
    globals.ResizeObserver = class {
      constructor(callback: () => void) {
        watchers.push(callback)
      }

      observe(node: Element): void {
        observed.add(node)
      }

      unobserve(node: Element): void {
        observed.delete(node)
      }

      disconnect(): void {
        observed.clear()
      }
    }
    try {
      await mount()
      // Watched from the first commit: the bands, the tab and the page.
      expect(observed.has(named('card'))).equals(true)
      expect(observed.has(named('pills'))).equals(true)
      expect(observed.has(named('content'))).equals(true)
      expect(observed.has(named('scroller'))).equals(true)
      const oldContent = named('content')
      await select('schedule', true)
      // A new tab is a new view, as on the team screen: the old one has left
      // the page and is let go of, and the new one is watched.
      expect(oldContent.isConnected).equals(false)
      expect(observed.has(oldContent)).equals(false)
      expect(observed.has(named('content'))).equals(true)
      expect(named('pills').style.top).equals(`${HEADER + PIN_AT}px`)
      // The team's name wraps: the card is 40 taller, and so is pinAt.
      LAYOUT.pills.top += 40
      LAYOUT.content.top += 40
      LAYOUT.row.top += 40
      // With Reduce Motion on, the pills first fade where they stood.
      for (const drawn of ['matrix(1, 0, 0, 1, 0, -40)', '']) {
        named('pills').style.transform = drawn
        await act(async () => {
          for (const watcher of watchers) watcher()
        })
        expect(named('pills').style.top).equals(`${HEADER + PIN_AT + 40}px`)
      }
    } finally {
      LAYOUT.pills.top -= 40
      LAYOUT.content.top -= 40
      LAYOUT.row.top -= 40
      globals.ResizeObserver = before
    }
  })

  it('holds a row anchor as the rows above it settle, with no room after the last row, until somebody scrolls', async function () {
    const watchers: Array<() => void> = []
    const globals = globalThis as { ResizeObserver?: unknown }
    const before = globals.ResizeObserver
    globals.ResizeObserver = class {
      constructor(callback: () => void) {
        watchers.push(callback)
      }

      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    const heightOf = Object.getOwnPropertyDescriptor(
      Element.prototype,
      'scrollHeight'
    )
    Object.defineProperty(Element.prototype, 'scrollHeight', {
      configurable: true,
      get(this: HTMLElement) {
        if (this.dataset.name !== 'scroller') return 0
        const room = named('spacer').style.height
        return (
          LAYOUT.content.top +
          LAYOUT.content.height +
          TAIL +
          (room === '' ? 0 : Number.parseFloat(room))
        )
      }
    })
    const saved = { content: LAYOUT.content.height, row: LAYOUT.row.top }
    const resized = async (): Promise<void> => {
      await act(async () => {
        for (const watcher of watchers) watcher()
      })
    }
    try {
      await mount()
      await select('schedule', true)
      expect(named('scroller').scrollTop).equals(500)
      expect(named('spacer').style.height).equals('0px')
      // The rows above it settle 100 shorter: the page follows its row.
      LAYOUT.content.height -= 100
      LAYOUT.row.top -= 100
      await resized()
      expect(named('scroller').scrollTop).equals(400)
      expect(named('spacer').style.height).equals('0px')
      // Shorter again, so the page cannot reach the row, and the browser
      // pulls the page back to its new end before the tab is measured: the
      // page stays at its end, with no room under the last row.
      await setScroll(named('scroller').scrollTop)
      LAYOUT.content.height = 300
      LAYOUT.row.top = LAYOUT.content.top + 250
      await setScroll(30)
      expect(named('scroller').scrollTop).equals(30)
      expect(named('spacer').style.height).equals('0px')
      // That was the browser, not somebody scrolling: still held, so when
      // the rows grow back the page goes to its row again.
      LAYOUT.content.height = 900
      await resized()
      expect(named('scroller').scrollTop).equals(250)
      // Once somebody scrolls, the page is theirs.
      await setScroll(0)
      LAYOUT.row.top -= 50
      await resized()
      expect(named('scroller').scrollTop).equals(0)
    } finally {
      LAYOUT.content.height = saved.content
      LAYOUT.row.top = saved.row
      globals.ResizeObserver = before
      if (heightOf != null)
        Object.defineProperty(Element.prototype, 'scrollHeight', heightOf)
      else
        delete (Element.prototype as unknown as Record<string, unknown>)
          .scrollHeight
    }
  })

  it('keeps the page and pinned pills put when the tab shrinks under them', async function () {
    const watchers: Array<() => void> = []
    const globals = globalThis as { ResizeObserver?: unknown }
    const before = globals.ResizeObserver
    globals.ResizeObserver = class {
      constructor(callback: () => void) {
        watchers.push(callback)
      }

      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    const height = LAYOUT.content.height
    const room = (): string =>
      `${PIN_AT + VIEWPORT - (LAYOUT.content.top + LAYOUT.content.height + TAIL)}px`
    try {
      // A short tab, opened with the pills pinned: the page ends where it is.
      LAYOUT.content.height = 200
      await mount()
      await setScroll(900)
      await select('stats', false)
      expect(named('scroller').scrollTop).equals(PIN_AT)
      expect(named('spacer').style.height).equals(room())
      // A filter leaves 100 less to show, and the browser pulls the page
      // back to its new end before the tab is measured again.
      LAYOUT.content.height -= 100
      scrollTop = PIN_AT - 100
      await act(async () => {
        for (const watcher of watchers) watcher()
      })
      expect(named('spacer').style.height).equals(room())
      expect(named('scroller').scrollTop).equals(PIN_AT)
      // The pull's own scroll, arriving after, finds nothing moved.
      await setScroll(named('scroller').scrollTop)
      expect(named('pills').style.top).equals(`${HEADER}px`)
      expect(named('card').style.position).equals('')
    } finally {
      LAYOUT.content.height = height
      globals.ResizeObserver = before
    }
  })

  it('told the tab has got shorter at once, gives the page its room before anything is measured', async function () {
    const height = LAYOUT.content.height
    try {
      LAYOUT.content.height = 200
      await mount()
      await setScroll(900)
      await select('stats', false)
      const room = Number.parseFloat(named('spacer').style.height)
      const told = calls.length
      const content = named('content')
      const measure = content.getBoundingClientRect.bind(content)
      // The room there is each time the page is laid out to be read.
      const rooms: number[] = []
      content.getBoundingClientRect = () => {
        rooms.push(Number.parseFloat(named('spacer').style.height))
        return measure()
      }
      LAYOUT.content.height -= 100
      await act(async () => {
        head!.content.shrank!(300)
      })
      expect(rooms).deep.equals([room + 300])
      expect(named('spacer').style.height).equals(`${room + 100}px`)
      expect(named('scroller').scrollTop).equals(PIN_AT)
      expect(calls.length).equals(told)
      // Of the same height after all: no room is left over.
      await act(async () => {
        head!.content.shrank!(300)
      })
      expect(named('spacer').style.height).equals(`${room + 100}px`)
    } finally {
      LAYOUT.content.height = height
    }
  })

  it('puts the page back when the shrinking tab is scrolled before it is measured', async function () {
    // The page's height, as a browser lays it out: the tab and its room.
    const original = Object.getOwnPropertyDescriptor(
      Element.prototype,
      'scrollHeight'
    )
    Object.defineProperty(Element.prototype, 'scrollHeight', {
      configurable: true,
      get(this: HTMLElement) {
        if (this.dataset.name !== 'scroller') return 0
        const room = named('spacer').style.height
        return (
          LAYOUT.content.top +
          LAYOUT.content.height +
          TAIL +
          (room === '' ? 0 : Number.parseFloat(room))
        )
      }
    })
    const height = LAYOUT.content.height
    try {
      LAYOUT.content.height = 200
      await mount()
      await setScroll(900)
      await select('stats', false)
      expect(named('scroller').scrollTop).equals(PIN_AT)
      const room = Number.parseFloat(named('spacer').style.height)
      // The tab loses 100 and the browser's pull reaches the page first.
      LAYOUT.content.height -= 100
      await setScroll(PIN_AT - 100)
      expect(named('scroller').scrollTop).equals(PIN_AT)
      expect(named('spacer').style.height).equals(`${room + 100}px`)
      expect(named('pills').style.top).equals(`${HEADER}px`)
      // A scroll somebody makes is still followed, and left where it went.
      const told = calls.length
      await setScroll(PIN_AT - 50)
      expect(named('scroller').scrollTop).equals(PIN_AT - 50)
      expect(calls.length).equals(told + 1)
    } finally {
      LAYOUT.content.height = height
      if (original != null)
        Object.defineProperty(Element.prototype, 'scrollHeight', original)
    }
  })

  /** The page's height as a browser lays it out: the tab, its room, the tail. */
  function layOutPage(): () => void {
    const original = Object.getOwnPropertyDescriptor(
      Element.prototype,
      'scrollHeight'
    )
    Object.defineProperty(Element.prototype, 'scrollHeight', {
      configurable: true,
      get(this: HTMLElement) {
        if (this.dataset.name !== 'scroller') return 0
        const room = named('spacer').style.height
        return (
          LAYOUT.content.top +
          LAYOUT.content.height +
          TAIL +
          (room === '' ? 0 : Number.parseFloat(room))
        )
      }
    })
    return () => {
      if (original != null)
        Object.defineProperty(Element.prototype, 'scrollHeight', original)
      else
        delete (Element.prototype as unknown as Record<string, unknown>)
          .scrollHeight
    }
  }
  /** What a resize reports: the elements that changed size. */
  type Resized = Array<{ target: Element }>
  /** A ResizeObserver the test fires by hand, with the entries it is given. */
  function watchResizes(): {
    fire: (entries?: Resized) => Promise<void>
    restore: () => void
  } {
    const watchers: Array<(entries?: Resized) => void> = []
    const globals = globalThis as { ResizeObserver?: unknown }
    const before = globals.ResizeObserver
    globals.ResizeObserver = class {
      constructor(callback: (entries?: Resized) => void) {
        watchers.push(callback)
      }

      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    return {
      fire: async (entries?: Resized) => {
        await act(async () => {
          for (const watcher of watchers) watcher(entries)
        })
      },
      restore: () => {
        globals.ResizeObserver = before
      }
    }
  }
  /** The bands whose rectangles are read while `during` runs, in order. */
  async function readsDuring(during: () => Promise<void>): Promise<string[]> {
    // eslint-disable-next-line @typescript-eslint/unbound-method -- called on the node it is put back on
    const measure = HTMLElement.prototype.getBoundingClientRect
    const reads: string[] = []
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      reads.push(this.dataset.name ?? '')
      return measure.call(this)
    }
    try {
      await during()
    } finally {
      HTMLElement.prototype.getBoundingClientRect = measure
    }
    return reads
  }
  /** Where the page ends with no room kept: the tab and the tail, less a screen. */
  const contentEnd = (): number =>
    Math.max(
      PIN_AT,
      LAYOUT.content.top + LAYOUT.content.height + TAIL - VIEWPORT
    )

  it('reports where the page is and where its content ends on a scroll, to a screen that asks', async function () {
    await mount({ track: true })
    await setScroll(300)
    expect(positions.at(-1)).deep.equals({ y: 300, end: contentEnd() })
    await setScroll(120)
    expect(positions.at(-1)).deep.equals({ y: 120, end: contentEnd() })
    // The end is the one measured when the tab was anchored: a scroll reads
    // where the page is, and measures nothing.
    // eslint-disable-next-line @typescript-eslint/unbound-method -- called on the node it is put back on
    const measure = HTMLElement.prototype.getBoundingClientRect
    let reads = 0
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      reads++
      return measure.call(this)
    }
    await setScroll(200)
    HTMLElement.prototype.getBoundingClientRect = measure
    expect(positions.at(-1)).deep.equals({ y: 200, end: contentEnd() })
    expect(reads).equals(0)
    // A screen that does not ask is told nothing, and scrolls as before.
    await act(async () => {
      root?.unmount()
    })
    host?.remove()
    await mount()
    await setScroll(300)
    expect(positions).deep.equals([])
    expect(named('pills').style.top).equals(`${HEADER}px`)
    expect(calls.at(-1)).equals(`scroll card=`)
  })

  it('scrolls to the end of the page, smoothly when asked', async function () {
    const unlay = layOutPage()
    try {
      await mount({ track: true })
      await act(async () => {
        head!.scrollToEnd(false)
      })
      expect(named('scroller').scrollTop).equals(contentEnd())
      expect(positions.at(-1)).deep.equals({
        y: contentEnd(),
        end: contentEnd()
      })
      expect(named('pills').style.top).equals(`${HEADER}px`)
      await setScroll(0)
      const smooth: ScrollToOptions[] = []
      // A scroll view's own `scrollTo` (react-native-web's, { x, y }) is
      // never what the head calls.
      named('scroller').scrollTo = () => {
        throw new Error('scrollTo')
      }
      named('scroller').scroll = ((options: ScrollToOptions) => {
        smooth.push(options)
      }) as typeof Element.prototype.scroll
      await act(async () => {
        head!.scrollToEnd(true)
      })
      expect(smooth).deep.equals([{ top: contentEnd(), behavior: 'smooth' }])
    } finally {
      unlay()
    }
  })

  it('waits for a pending anchor before scrolling to the end', async function () {
    const unlay = layOutPage()
    try {
      await mount({ ready: false })
      await act(async () => {
        head!.scrollToEnd(false)
      })
      expect(named('scroller').scrollTop).equals(0)
      await rerender({ ready: true })
      expect(named('scroller').scrollTop).equals(contentEnd())
    } finally {
      unlay()
    }
  })

  it('measures where the content ends for a scroll before the tab is anchored', async function () {
    await mount({ track: true, ready: false })
    await setScroll(120)
    // No end recorded yet: the one reported is measured from the content.
    expect(positions.at(-1)).deep.equals({ y: 120, end: contentEnd() })
    await setScroll(40)
    expect(positions.at(-1)).deep.equals({ y: 40, end: contentEnd() })
  })

  it('lets go of the room kept for a page that shrank at its end, and lands on the last content', async function () {
    const unlay = layOutPage()
    const height = LAYOUT.content.height
    try {
      await mount({ track: true })
      await setScroll(contentEnd())
      const end = contentEnd()
      // A line collapses: the browser pulls the page back, and the room is
      // kept for where it was, as on every pinned screen.
      LAYOUT.content.height -= 300
      await setScroll(contentEnd())
      expect(named('scroller').scrollTop).equals(end)
      expect(named('spacer').style.height).equals('300px')
      await act(async () => {
        head!.scrollToEnd(false)
      })
      expect(named('spacer').style.height).equals('0px')
      expect(named('scroller').scrollTop).equals(contentEnd())
      // The browser's own scroll as the room goes finds nothing to undo.
      await setScroll(named('scroller').scrollTop)
      expect(named('scroller').scrollTop).equals(contentEnd())
      expect(named('spacer').style.height).equals('0px')
      expect(positions.at(-1)).deep.equals({
        y: contentEnd(),
        end: contentEnd()
      })
      expect(named('pills').style.top).equals(`${HEADER}px`)
    } finally {
      LAYOUT.content.height = height
      unlay()
    }
  })

  it('keeps no room below a page that follows its end as its content shrinks', async function () {
    const unlay = layOutPage()
    const resizes = watchResizes()
    const height = LAYOUT.content.height
    try {
      await mount({ track: true, followEnd: true })
      await act(async () => {
        head!.scrollToEnd(false)
      })
      // A line collapses and the browser's pull reaches the page first.
      LAYOUT.content.height -= 300
      await setScroll(contentEnd())
      expect(named('spacer').style.height).equals('0px')
      expect(named('scroller').scrollTop).equals(contentEnd())
      expect(positions.at(-1)).deep.equals({
        y: contentEnd(),
        end: contentEnd()
      })
      // A line removed, measured before the browser pulls the page.
      LAYOUT.content.height -= 100
      await resizes.fire()
      expect(named('spacer').style.height).equals('0px')
      expect(named('scroller').scrollTop).equals(contentEnd())
      expect(positions.at(-1)).deep.equals({
        y: contentEnd(),
        end: contentEnd()
      })
      expect(named('pills').style.top).equals(`${HEADER}px`)
    } finally {
      LAYOUT.content.height = height
      resizes.restore()
      unlay()
    }
  })

  it('keeps the room for where the page was when it does not follow its end', async function () {
    const unlay = layOutPage()
    const resizes = watchResizes()
    const height = LAYOUT.content.height
    try {
      await mount({ track: true })
      await act(async () => {
        head!.scrollToEnd(false)
      })
      const end = contentEnd()
      LAYOUT.content.height -= 100
      await resizes.fire()
      expect(named('spacer').style.height).equals('100px')
      expect(named('scroller').scrollTop).equals(end)
      // Reported against the content, not the room: the page is past it.
      await setScroll(end)
      expect(positions.at(-1)).deep.equals({ y: end, end: contentEnd() })
    } finally {
      LAYOUT.content.height = height
      resizes.restore()
      unlay()
    }
  })
  it('leaves the page where the browser moved it to keep the line being read as the card or a line above it shrinks', async function () {
    const unlay = layOutPage()
    const resizes = watchResizes()
    try {
      await mount({ track: true })
      const at = PIN_AT + 200
      await setScroll(at)
      const pinned = named('pills').style.top
      LAYOUT.pills.top -= 40
      LAYOUT.content.top -= 40
      scrollTop -= 40
      await resizes.fire()
      expect(scrollTop).equals(at - 40)
      expect(named('pills').style.top).equals(pinned)
      LAYOUT.content.height -= 30
      scrollTop -= 30
      await resizes.fire()
      expect(scrollTop).equals(at - 70)
      // The browser's own scroll event then finds nothing to undo.
      await setScroll(at - 70)
      expect(scrollTop).equals(at - 70)
    } finally {
      LAYOUT.pills.top += 40
      LAYOUT.content.top += 40
      LAYOUT.content.height += 30
      resizes.restore()
      unlay()
    }
  })

  it('moves the page with a card that changes out of sight above it, once, when the browser has not', async function () {
    const unlay = layOutPage()
    const resizes = watchResizes()
    // What the browser says of moving pages itself: nothing, as Safari.
    let anchoring = ''
    const computed = window.getComputedStyle.bind(window)
    const styled = (node: Element): CSSStyleDeclaration => {
      const style = computed(node)
      const read = style.getPropertyValue.bind(style)
      style.getPropertyValue = name =>
        name === 'overflow-anchor' ? anchoring : read(name)
      return style
    }
    const was = Object.getOwnPropertyDescriptor(globalThis, 'getComputedStyle')!
    Object.defineProperty(globalThis, 'getComputedStyle', {
      configurable: true,
      value: styled
    })
    const card = async (by: number): Promise<void> => {
      LAYOUT.pills.top += by
      LAYOUT.content.top += by
      await resizes.fire()
    }
    const settle = async (): Promise<void> => {
      await new Promise(resolve => setTimeout(resolve, 60))
    }
    try {
      await mount({ track: true })
      const at = PIN_AT + 200
      await setScroll(at)
      await settle()
      await card(-60)
      expect(scrollTop).equals(at - 60)
      await setScroll(at - 60)
      await settle()
      await card(60)
      expect(scrollTop).equals(at)
      // Moved by the browser, and told so, before the card is measured.
      anchoring = 'auto'
      await setScroll(at - 60)
      await card(-60)
      expect(scrollTop).equals(at - 60)
      // Moved by it only a part of the way: the rest is made up.
      await setScroll(at)
      await settle()
      await setScroll(at + 3)
      await card(24)
      expect(scrollTop).equals(at + 24)
      await setScroll(at)
      await settle()
      await card(-24)
      // A browser that moves no page: the scroll was the reader's, and stands.
      anchoring = ''
      await setScroll(at)
      await settle()
      await setScroll(at + 8)
      await card(2)
      expect(scrollTop).equals(at + 10)
      await settle()
      await card(-2)
      // With the card in sight the page stays, and what is below it moves.
      await setScroll(20)
      await settle()
      await card(60)
      expect(scrollTop).equals(20)
    } finally {
      Object.defineProperty(globalThis, 'getComputedStyle', was)
      resizes.restore()
      unlay()
    }
  })

  it('lets a page go to its new end as all there was to read goes, and leaves one that is not past it', async function () {
    const unlay = layOutPage()
    const resizes = watchResizes()
    const height = LAYOUT.content.height
    try {
      await mount({ track: true, letsGo: () => true })
      const at = contentEnd() - 50
      await setScroll(at)
      LAYOUT.content.height -= 20
      await resizes.fire()
      expect(named('scroller').scrollTop).equals(at)
      LAYOUT.content.height -= 100
      await resizes.fire()
      expect(named('scroller').scrollTop).equals(contentEnd())
      expect(positions.at(-1)).deep.equals({
        y: contentEnd(),
        end: contentEnd()
      })
      // Moved up by the browser as what was above it went, it comes back no
      // further than where the pills pin.
      LAYOUT.content.height -= 40
      scrollTop = 0
      await resizes.fire()
      expect(named('scroller').scrollTop).equals(PIN_AT)
      await setScroll(contentEnd())
      // The browser pulls it back before it is measured: not put back.
      LAYOUT.content.height -= 40
      await setScroll(contentEnd())
      expect(named('scroller').scrollTop).equals(contentEnd())
    } finally {
      LAYOUT.content.height = height
      resizes.restore()
      unlay()
    }
  })

  it('moves the page in the commit that changes a card out of sight above it', async function () {
    const unlay = layOutPage()
    const { height } = LAYOUT.card
    try {
      await mount({ track: true })
      const at = PIN_AT + 200
      await setScroll(at)
      await new Promise(resolve => setTimeout(resolve, 60))
      LAYOUT.card.height -= 60
      LAYOUT.pills.top -= 60
      LAYOUT.content.top -= 60
      await rerender({})
      expect(scrollTop).equals(at - 60)
      // Once: the next commit finds it as it was measured.
      await rerender({})
      expect(scrollTop).equals(at - 60)
    } finally {
      LAYOUT.card.height = height
      LAYOUT.pills.top += 60
      LAYOUT.content.top += 60
      unlay()
    }
  })

  for (const [what, off, lands] of [
    ['made up for the last of its layouts alone', 3, -60],
    ['made up for a part of it', -20, -60],
    ['made up for it all', -60, -60],
    ['made up for it all, and for a little of the tab', -64, -64],
    ['been scrolled much further', -300, -300]
  ] as const)
    it(`moves the page with a card out of sight in a commit where the browser has ${what}`, async function () {
      const unlay = layOutPage()
      const { height } = LAYOUT.card
      try {
        await mount({ track: true })
        const at = PIN_AT + 400
        await setScroll(at)
        await new Promise(resolve => setTimeout(resolve, 60))
        LAYOUT.card.height -= 60
        LAYOUT.pills.top -= 60
        LAYOUT.content.top -= 60
        // Not told yet: the scroll event comes with the next frame.
        scrollTop = at + off
        await rerender({})
        expect(scrollTop).equals(at + lands)
      } finally {
        LAYOUT.card.height = height
        LAYOUT.pills.top += 60
        LAYOUT.content.top += 60
        unlay()
      }
    })

  it('makes the room in the commit that leaves the page too short for the pills to pin', async function () {
    const unlay = layOutPage()
    const height = LAYOUT.content.height
    try {
      await mount()
      expect(named('spacer').style.height).equals('0px')
      // Nothing has told the observer: the commit alone makes the room.
      LAYOUT.content.height = 100
      await rerender({})
      const room = `${PIN_AT + VIEWPORT - (LAYOUT.content.top + 100 + TAIL)}px`
      expect(named('spacer').style.height).equals(room)
      expect(scrollTop).equals(0)
      // Room enough: the next commit leaves it.
      LAYOUT.content.height = 101
      await rerender({})
      expect(named('spacer').style.height).equals(room)
    } finally {
      LAYOUT.content.height = height
      unlay()
    }
  })

  it('lets a page go in the commit that takes all there was to read away', async function () {
    const unlay = layOutPage()
    const height = LAYOUT.content.height
    try {
      const at = PIN_AT + 200
      await mount({ track: true, letsGo: () => false })
      await setScroll(at)
      LAYOUT.content.height = 40
      await rerender({})
      expect(scrollTop).equals(at)
      await rerender({ letsGo: () => true })
      expect(scrollTop).equals(PIN_AT)
      expect(named('pills').style.top).equals(`${HEADER}px`)
      // Once: where the page goes from there is the viewer's.
      await setScroll(20)
      await rerender({ letsGo: () => true })
      expect(scrollTop).equals(20)
    } finally {
      LAYOUT.content.height = height
      unlay()
    }
  })

  it('tells a screen where its page is when it asks', async function () {
    const unlay = layOutPage()
    try {
      await mount({ track: true })
      await setScroll(20)
      const told = positions.length
      head!.tellPosition()
      expect(positions.slice(told)).deep.equals([{ y: 20, end: contentEnd() }])
    } finally {
      unlay()
    }
  })

  it('keeps the room when a page that followed its end was scrolled up since the last render', async function () {
    const unlay = layOutPage()
    const resizes = watchResizes()
    const height = LAYOUT.content.height
    let following = true
    try {
      // Rendered following its end; the screen's live read says otherwise
      // once somebody scrolls up, before it renders again.
      await mount({ track: true, followEnd: true, followsEnd: () => following })
      await act(async () => {
        head!.scrollToEnd(false)
      })
      const end = contentEnd()
      expect(named('scroller').scrollTop).equals(end)
      following = false
      // A line removed, measured before the browser pulls the page: the room
      // is kept for where the page is, not let go to the new end.
      LAYOUT.content.height -= 100
      await resizes.fire()
      expect(named('spacer').style.height).equals('100px')
      expect(named('scroller').scrollTop).equals(end)
    } finally {
      LAYOUT.content.height = height
      resizes.restore()
      unlay()
    }
  })

  it('puts a page back that was scrolled up from its end since the last render when the browser pulls it', async function () {
    const unlay = layOutPage()
    const height = LAYOUT.content.height
    let following = true
    try {
      await mount({ track: true, followEnd: true, followsEnd: () => following })
      await act(async () => {
        head!.scrollToEnd(false)
      })
      const end = contentEnd()
      following = false
      // A line collapses and the browser's pull reaches the page first.
      LAYOUT.content.height -= 300
      await setScroll(contentEnd())
      expect(named('scroller').scrollTop).equals(end)
      expect(named('spacer').style.height).equals('300px')
    } finally {
      LAYOUT.content.height = height
      unlay()
    }
  })

  it('follows the card with where the pills pin, and lifts nothing, when only the content, the pills or a card that eases resized', async function () {
    const resizes = watchResizes()
    const saved = {
      card: LAYOUT.card.height,
      pills: LAYOUT.pills.top,
      content: LAYOUT.content.top,
      row: LAYOUT.row.top
    }
    try {
      await mount()
      await select('schedule', true)
      // Somebody scrolls: the row is let go of, and the card stays held.
      await setScroll(named('scroller').scrollTop - 200)
      expect(named('pills').style.top).equals(`${HEADER + PIN_AT}px`)
      // The pills would measure 40 lower, but the card is as tall as it was:
      // where they pin is kept, and they are not read.
      LAYOUT.pills.top += 40
      LAYOUT.content.top += 40
      LAYOUT.row.top += 40
      for (const resized of [['content'], ['pills'], ['pills', 'content']]) {
        const light = await readsDuring(async () => {
          await resizes.fire(resized.map(name => ({ target: named(name) })))
        })
        expect(named('pills').style.top).equals(`${HEADER + PIN_AT}px`)
        expect([...new Set(light)].sort()).deep.equals([
          'card',
          'content',
          'scroller'
        ])
      }
      // The card eases, a little a frame: the pills pin as much lower, still
      // not read.
      head!.cardBand.ease!(40, 5000)
      for (const grown of [12.5, 30.25, 40]) {
        LAYOUT.card.height = saved.card + grown
        const light = await readsDuring(async () => {
          await resizes.fire([
            { target: named('content') },
            { target: named('card') }
          ])
        })
        expect(named('pills').style.top).equals(`${HEADER + PIN_AT + grown}px`)
        expect(light).not.includes('pills')
      }
      // The page among them, or a resize that names nothing: read in full.
      LAYOUT.card.height = saved.card
      LAYOUT.pills.top = saved.pills
      LAYOUT.content.top = saved.content
      LAYOUT.row.top = saved.row
      for (const resized of [[{ target: named('scroller') }], []]) {
        const full = await readsDuring(async () => {
          await resizes.fire(resized)
        })
        expect(named('pills').style.top).equals(`${HEADER + PIN_AT}px`)
        expect(full).includes('pills')
        expect(full).includes('column')
      }
    } finally {
      LAYOUT.card.height = saved.card
      LAYOUT.pills.top = saved.pills
      LAYOUT.content.top = saved.content
      LAYOUT.row.top = saved.row
      resizes.restore()
    }
  })

  it('keeps the room for the pills to pin as their band loses a row', async function () {
    const resizes = watchResizes()
    const saved = { ...LAYOUT.content }
    try {
      LAYOUT.content.height = 300
      await mount()
      const room = (): number => parseFloat(named('spacer').style.height)
      const before = room()
      expect(before).greaterThan(0)
      LAYOUT.content.top -= 30
      await resizes.fire([{ target: named('pills') }])
      expect(room()).equals(before + 30)
    } finally {
      Object.assign(LAYOUT.content, saved)
      resizes.restore()
    }
  })

  for (const [held, how] of [
    [false, 'a page somebody has scrolled'],
    [true, 'a page held on its row']
  ] as const)
    it(`moves the pills of ${how} with a card that eases, lifting nothing until its end, then measures once`, async function () {
      const resizes = watchResizes()
      const saved = {
        card: LAYOUT.card.height,
        pills: LAYOUT.pills.top,
        content: LAYOUT.content.top,
        row: LAYOUT.row.top
      }
      const grow = (by: number): void => {
        LAYOUT.card.height = saved.card + by
        LAYOUT.pills.top = saved.pills + by
        LAYOUT.content.top = saved.content + by
        LAYOUT.row.top = saved.row + by
      }
      try {
        await mount()
        await select('schedule', true)
        if (!held) await setScroll(named('scroller').scrollTop - 200)
        const at = named('scroller').scrollTop
        const told = calls.length
        const card = { target: named('card') }
        head!.cardBand.ease!(60, 600)
        for (const by of [20, 40, 60]) {
          grow(by)
          const read = await readsDuring(async () => {
            await resizes.fire([card])
          })
          expect(read).not.includes('pills')
          expect(read).not.includes('column')
          expect(named('pills').style.top).equals(`${HEADER + PIN_AT + by}px`)
          expect(named('scroller').scrollTop).equals(at)
        }
        expect(calls.length).equals(told)
        const last = await readsDuring(async () => {
          await act(async () => {
            await new Promise(resolve => setTimeout(resolve, 900))
          })
        })
        expect(last.filter(name => name === 'pills')).length(1)
        expect(named('pills').style.top).equals(`${HEADER + PIN_AT + 60}px`)
        expect(named('scroller').scrollTop).equals(at)
        // The ease over, a card that changes is measured in full.
        grow(0)
        const full = await readsDuring(async () => {
          await resizes.fire([card])
        })
        expect(full).includes('pills')
        expect(named('pills').style.top).equals(`${HEADER + PIN_AT}px`)
      } finally {
        grow(0)
        resizes.restore()
      }
    })

  it('waits for the last of a card’s eases, and for none once it is gone', async function () {
    const resizes = watchResizes()
    try {
      await mount()
      const settled = await readsDuring(async () => {
        head!.cardBand.ease!(20, 100)
        await act(async () => {
          await new Promise(resolve => setTimeout(resolve, 40))
          head!.cardBand.ease!(20, 1000)
          await new Promise(resolve => setTimeout(resolve, 200))
        })
      })
      expect(settled).not.includes('pills')
      const last = await readsDuring(async () => {
        await act(async () => {
          await new Promise(resolve => setTimeout(resolve, 1200))
        })
      })
      expect(last.filter(name => name === 'pills')).length(1)
      head!.cardBand.ease!(20, 50)
      await act(async () => {
        root!.unmount()
      })
      root = undefined
      expect(
        await readsDuring(async () => {
          await new Promise(resolve => setTimeout(resolve, 150))
        })
      ).deep.equals([])
    } finally {
      resizes.restore()
    }
  })

  it('takes a page that follows its end to the new end from the content alone as a line grows', async function () {
    const unlay = layOutPage()
    const resizes = watchResizes()
    const height = LAYOUT.content.height
    try {
      await mount({ track: true, followEnd: true })
      await act(async () => {
        head!.scrollToEnd(false)
      })
      LAYOUT.content.height += 200
      const light = await readsDuring(async () => {
        await resizes.fire([{ target: named('content') }])
      })
      expect([...new Set(light)].sort()).deep.equals([
        'card',
        'content',
        'scroller'
      ])
      expect(named('scroller').scrollTop).equals(contentEnd())
      expect(named('spacer').style.height).equals('0px')
      expect(positions.at(-1)).deep.equals({
        y: contentEnd(),
        end: contentEnd()
      })
      expect(named('pills').style.top).equals(`${HEADER}px`)
      // The page among them: the pills are measured again.
      LAYOUT.content.height += 100
      const full = await readsDuring(async () => {
        await resizes.fire([
          { target: named('content') },
          { target: named('scroller') }
        ])
      })
      expect(full).includes('pills')
      expect(named('scroller').scrollTop).equals(contentEnd())
    } finally {
      LAYOUT.content.height = height
      resizes.restore()
      unlay()
    }
  })

  describe('the pinned head in a browser: the glass the pills carry', function () {
    const BAND = LAYOUT.pills.height
    const pane = (): { top: string; height: string } => {
      const { top, height } = named('glass').style
      return { top, height }
    }

    it('places the pane from the top of the screen to how far it has grown', async function () {
      await mount()
      // At rest, further than it is ever shown from: held still, the
      // header's own height three band-heights above the band.
      expect(pane()).deep.equals({
        top: `${-(HEADER + 3 * BAND)}px`,
        height: `${HEADER}px`
      })
      await setScroll(10)
      expect(pane().top).equals(`${-(HEADER + 3 * BAND)}px`)
      // Nearer, the header's own height from the screen's top, which is the
      // pill band's top less the header and the distance to the pin.
      await setScroll(PIN_AT - 2 * BAND)
      expect(pane()).deep.equals({
        top: `${-(HEADER + 2 * BAND)}px`,
        height: `${HEADER}px`
      })
      await setScroll(PIN_AT - BAND)
      expect(pane()).deep.equals({
        top: `${-(HEADER + BAND)}px`,
        height: `${HEADER}px`
      })
      await setScroll(PIN_AT - BAND / 2)
      expect(pane()).deep.equals({
        top: `${-(HEADER + BAND / 2)}px`,
        height: `${HEADER + BAND / 2}px`
      })
      await setScroll(PIN_AT)
      expect(pane()).deep.equals({
        top: `${-HEADER}px`,
        height: `${HEADER + BAND}px`
      })
      await setScroll(PIN_AT + 500)
      expect(pane()).deep.equals({
        top: `${-HEADER}px`,
        height: `${HEADER + BAND}px`
      })
    })

    it('is as tall as the band after it grows and shrinks, with no scroll and nothing lifted', async function () {
      const resizes = watchResizes()
      try {
        await mount()
        await setScroll(PIN_AT + 300)
        const at = named('scroller').scrollTop
        for (const grown of [120, 245, 0]) {
          LAYOUT.pills.height = BAND + grown
          LAYOUT.content.top += grown
          const read = await readsDuring(async () => {
            await resizes.fire([
              { target: named('pills') },
              { target: named('content') }
            ])
          })
          LAYOUT.content.top -= grown
          expect(read).not.includes('column')
          expect(pane()).deep.equals({
            top: `${-HEADER}px`,
            height: `${HEADER + BAND + grown}px`
          })
          expect(named('pills').style.top).equals(`${HEADER}px`)
          expect(named('scroller').scrollTop).equals(at)
        }
      } finally {
        LAYOUT.pills.height = BAND
        resizes.restore()
      }
    })

    it('grows over the pills’ own height however tall what is under them is', async function () {
      const pills = (height: number | undefined): void => {
        const event: unknown = { nativeEvent: { layout: { height } } }
        head!.pillBand.handlePillsLayout!(
          height == null ? undefined : (event as LayoutChangeEvent)
        )
      }
      const under = 245
      try {
        await mount()
        LAYOUT.pills.height = BAND + under
        pills(BAND)
        // The pills are their own height from the pin: the card shows whole.
        await setScroll(PIN_AT - BAND)
        expect(pane()).deep.equals({
          top: `${-(HEADER + BAND)}px`,
          height: `${HEADER}px`
        })
        await setScroll(PIN_AT)
        expect(pane().height).equals(`${HEADER + BAND + under}px`)
        await setScroll(PIN_AT - 2 * BAND)
        expect(carried).equals(false)
        // With no pills of its own to say, the band is what it grows over.
        pills(undefined)
        await setScroll(PIN_AT - BAND)
        expect(pane().height).not.equals(`${HEADER}px`)
      } finally {
        LAYOUT.pills.height = BAND
      }
    })

    it('is as tall as the band while a tab still waits for its content', async function () {
      const resizes = watchResizes()
      try {
        await mount()
        await setScroll(PIN_AT + 300)
        await rerender({ ready: false })
        await select('schedule', true)
        LAYOUT.pills.height = BAND + 120
        await resizes.fire([{ target: named('pills') }])
        expect(pane().height).equals(`${HEADER + BAND + 120}px`)
      } finally {
        LAYOUT.pills.height = BAND
        resizes.restore()
      }
    })

    it('reports the glass carried a band-height before the pane grows, and not on the way back', async function () {
      await mount()
      expect(carried).equals(false)
      await setScroll(PIN_AT - 2 * BAND)
      expect(carried).equals(false)
      // Where the pane, the header's height, lies exactly over the header.
      await setScroll(PIN_AT - 2 * BAND + 1)
      expect(carried).equals(true)
      expect(pane().height).equals(`${HEADER}px`)
      await setScroll(PIN_AT)
      expect(carried).equals(true)
      await setScroll(PIN_AT - 2 * BAND)
      expect(carried).equals(false)
    })

    it('keeps the band’s page below the pane where the pane has not reached', async function () {
      await mount()
      const floor = (): string => named('floor').style.top
      expect(floor()).equals('0px')
      await setScroll(PIN_AT - BAND / 4)
      // Three quarters grown, a quarter band below the header: the pane
      // ends half a band into the band.
      expect(floor()).equals(`${BAND / 2}px`)
      await setScroll(PIN_AT)
      expect(floor()).equals(`${BAND}px`)
    })

    it('lets go of the header as it unmounts', async function () {
      await mount()
      await setScroll(PIN_AT)
      expect(carried).equals(true)
      await act(async () => {
        root!.render(<Header />)
      })
      expect(carried).equals(false)
    })

    it('reports only while its scene is the top, from where it was left', async function () {
      await mount()
      await setScroll(PIN_AT)
      expect(carried).equals(true)
      // A player pushed over the pinned team: its header is the normal one.
      await rerender({ top: false })
      expect(carried).equals(false)
      expect(pane().height).equals(`${HEADER + BAND}px`)
      // Back, with no scroll: the band carries the glass again.
      await rerender({ top: true })
      expect(carried).equals(true)
    })

    it('does not report from a scroll while it is not the top', async function () {
      await mount({ top: false })
      await setScroll(PIN_AT)
      expect(carried).equals(false)
      await rerender({ top: true })
      expect(carried).equals(true)
    })
  })
})
