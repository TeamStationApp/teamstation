import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Dimensions, Text } from 'react-native'

import { ThemeProvider } from '../theme/ThemeContext'
import { HeaderSlotProvider } from './headerSlot'
import { usePinned } from './pinnedGlass'
import { SceneTopProvider } from './sceneTop'
import { StickySectionLayout } from './StickySectionLayout'

/**
 * The browser's sticky section layout, against a page whose layout is played
 * by hand: jsdom lays nothing out, so the scroller, the marker and the
 * section report what a browser would, given the scroll.
 */
const HEADER = 100
/** The marker's natural top in the scroller's content: under a 400px hero. */
const NATURAL = 400
const SECTION = 60
/** Where the section meets the header. */
const PIN_AT = NATURAL - HEADER
/** The column's gap, as a browser computes it. */
const GAP = 16

let root: Root | undefined
let host: HTMLElement | undefined
let scrollTop = 0
let carried: boolean | undefined
let scrolled = 0
/** The pane's top as the caller's onScroll saw it, each scroll. */
let seenByCaller: string[] = []

/** Whether any band carries the header's glass, as the header reads it. */
function Header(): null {
  carried = usePinned()
  return null
}

interface Props {
  top?: boolean
  scrollRef?: React.ComponentProps<typeof StickySectionLayout>['scrollRef']
}

function Page(props: Props): React.ReactElement {
  return (
    <ThemeProvider>
      <HeaderSlotProvider headerHeight={HEADER} onHandoff={() => undefined}>
        <Header />
        <SceneTopProvider value={props.top ?? true}>
          <StickySectionLayout
            hero={<Text>Division identity</Text>}
            sections={<Text>Division sections</Text>}
            onScroll={() => {
              scrolled++
              seenByCaller.push(
                document.querySelector<HTMLElement>(
                  '[data-testid="sticky-section-glass"]'
                )?.style.top ?? ''
              )
            }}
            scrollRef={props.scrollRef}
          >
            <Text>Division games</Text>
          </StickySectionLayout>
        </SceneTopProvider>
      </HeaderSlotProvider>
    </ThemeProvider>
  )
}

const byId = (id: string): HTMLElement =>
  document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!

/** The element that scrolls: the nearest one above the marker that does. */
function scroller(): HTMLElement {
  let node = byId('sticky-section-marker').parentElement
  while (node != null && !/auto|scroll/.test(getComputedStyle(node).overflowY))
    node = node.parentElement
  return node!
}

/** A rectangle the window's width across, as `getBoundingClientRect` gives. */
function box(top: number, height: number): DOMRect {
  const rect = { x: 0, y: top, left: 0, top, width: 393, height }
  return {
    ...rect,
    right: 393,
    bottom: top + height,
    toJSON: () => rect
  }
}

/** Plays the browser's layout on the rendered page. */
function layOut(): void {
  const page = scroller()
  Object.defineProperty(page, 'scrollTop', {
    configurable: true,
    get: () => scrollTop,
    set: (y: number) => {
      scrollTop = y
    }
  })
  page.getBoundingClientRect = () => box(0, 852)
  const marker = byId('sticky-section-marker')
  marker.getBoundingClientRect = () => box(NATURAL - scrollTop, 0)
  Object.defineProperty(byId('sticky-division-sections'), 'offsetHeight', {
    configurable: true,
    get: () => SECTION
  })
  marker.parentElement!.style.rowGap = `${GAP}px`
}

async function render(props: Props = {}): Promise<void> {
  scrollTop = 0
  scrolled = 0
  seenByCaller = []
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(<Page {...props} />)
  })
  layOut()
  await setScroll(0)
}

async function rerender(props: Props): Promise<void> {
  await act(async () => {
    root!.render(<Page {...props} />)
  })
}

/** Scrolls the page to `y` and waits out the scroll view's last event. */
async function setScroll(y: number): Promise<void> {
  scrollTop = y
  await act(async () => {
    scroller().dispatchEvent(new window.Event('scroll'))
    await new Promise(resolve => setTimeout(resolve, 150))
  })
}

const pane = (): { top: string; height: string } => {
  const { top, height } = byId('sticky-section-glass').style
  return { top, height }
}

afterEach(async function () {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  host?.remove()
  host = undefined
})

describe('the sticky section layout in a browser', function () {
  it('places the pane from the top of the screen to how far it has grown', async function () {
    await render()
    // At rest, further than it is ever shown from: held still, the header's
    // height three section-heights above the section.
    expect(pane()).deep.equals({
      top: `${-(HEADER + 3 * SECTION)}px`,
      height: `${HEADER}px`
    })
    // Nearer, the header's height, from the top of the screen.
    await setScroll(PIN_AT - 2 * SECTION)
    expect(pane()).deep.equals({
      top: `${-(HEADER + 2 * SECTION)}px`,
      height: `${HEADER}px`
    })
    // A section-height from the header, it has not grown yet.
    await setScroll(PIN_AT - SECTION)
    expect(pane()).deep.equals({
      top: `${-(HEADER + SECTION)}px`,
      height: `${HEADER}px`
    })
    // Halfway there, it has grown half the section's height.
    await setScroll(PIN_AT - SECTION / 2)
    expect(pane()).deep.equals({
      top: `${-(HEADER + SECTION / 2)}px`,
      height: `${HEADER + SECTION / 2}px`
    })
    // Pinned, and beyond: from the top of the screen to the section's
    // lower edge.
    for (const y of [PIN_AT, PIN_AT + 500]) {
      await setScroll(y)
      expect(pane()).deep.equals({
        top: `${-HEADER}px`,
        height: `${HEADER + SECTION}px`
      })
    }
  })

  it('takes back the column’s gap after its marker, so the section does not move', async function () {
    await render()
    const marker = byId('sticky-section-marker')
    expect(marker.style.marginBottom).equals(`${-GAP}px`)
    // In the column, just before the section.
    expect(marker.nextElementSibling).equals(byId('sticky-division-sections'))
  })

  it('gives a caller’s object and function refs the scroller, and still calls its onScroll', async function () {
    const object: { current: unknown } = { current: null }
    await render({
      scrollRef: object as React.RefObject<never>
    })
    const node = (
      object.current as { getScrollableNode: () => unknown }
    ).getScrollableNode()
    expect(node).equals(scroller())
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    host?.remove()

    const called: unknown[] = []
    await render({
      scrollRef: (instance: unknown) => {
        if (instance != null) called.push(instance)
      }
    })
    expect(called).length.greaterThan(0)
    expect(
      (called[0] as { getScrollableNode: () => unknown }).getScrollableNode()
    ).equals(scroller())
    const before = scrolled
    await setScroll(PIN_AT)
    expect(scrolled).greaterThan(before)
    // Its own update ran on the same scroll.
    expect(pane().height).equals(`${HEADER + SECTION}px`)
  })

  it('calls the caller’s onScroll before it writes the pane, so the caller reads a clean layout', async function () {
    await render()
    await setScroll(PIN_AT - SECTION / 2)
    expect(pane().top).equals(`${-(HEADER + SECTION / 2)}px`)
    const first = seenByCaller.length
    await setScroll(PIN_AT)
    // The caller, on this scroll's first event, saw the pane where the last
    // scroll left it: this scroll's write came after. (The scroll view
    // calls it again as the scroll ends.)
    expect(seenByCaller[first]).equals(`${-(HEADER + SECTION / 2)}px`)
    expect(pane().top).equals(`${-HEADER}px`)
  })

  it('runs the cleanup a caller’s ref callback hands back', async function () {
    const seen: string[] = []
    await render({
      scrollRef: (instance: unknown) => {
        seen.push(instance == null ? 'null' : 'node')
        return () => {
          seen.push('cleanup')
        }
      }
    })
    expect(seen).deep.equals(['node'])
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    // React 19 calls the cleanup in place of calling the ref with null.
    expect(seen).deep.equals(['node', 'cleanup'])
  })

  it('reports the glass carried a section-height before the pane grows, and not on the way back', async function () {
    await render()
    expect(carried).equals(false)
    await setScroll(PIN_AT - 2 * SECTION)
    expect(carried).equals(false)
    // The pane, the header's height, lies exactly over the header.
    await setScroll(PIN_AT - 2 * SECTION + 1)
    expect(carried).equals(true)
    expect(pane().height).equals(`${HEADER}px`)
    await setScroll(PIN_AT + 200)
    expect(carried).equals(true)
    await setScroll(PIN_AT - 2 * SECTION)
    expect(carried).equals(false)
  })

  it('is transparent with the glass and its line while it carries it, opaque without', async function () {
    await render()
    const section = byId('sticky-division-sections')
    const glass = byId('sticky-section-glass')
    const backdrop = byId('sticky-section-backdrop')
    // The section is clear; its page is a layer behind its content.
    expect(section.style.backgroundColor).equals('')
    expect(backdrop.style.backgroundColor).not.equals('')
    expect(backdrop.style.zIndex).equals('-1')
    expect(backdrop.style.opacity).equals('1')
    expect(glass.children).length(0)
    await setScroll(PIN_AT)
    expect(backdrop.style.opacity).equals('0')
    expect(glass.style.opacity).equals('1')
    // The scroll's swap is at once.
    expect(glass.style.transition).equals('none')
    // The glass, then the 1px line at its lower edge.
    expect(glass.children).length(2)
    const line = getComputedStyle(glass.children[1])
    expect(line.height).equals('1px')
    expect(line.bottom).equals('0px')
    // Behind the section's own content, and wider than its column.
    expect(glass.style.zIndex).equals('-1')
    const wide = `${-Dimensions.get('window').width}px`
    expect([glass.style.left, glass.style.right]).deep.equals([wide, wide])
    expect(glass.style.pointerEvents).equals('none')
    await setScroll(0)
    expect(backdrop.style.opacity).equals('1')
    // Kept, hidden: a fade back in starts from glass already drawn.
    expect(glass.style.opacity).equals('0')
    expect(glass.children).length(2)
  })

  it('reports only while its scene is the top, and again when it is the top once more', async function () {
    await render()
    await setScroll(PIN_AT)
    expect(carried).equals(true)
    // A screen pushed over it: the pane keeps its growth, the header its
    // glass, and the pane's glass fades out as the section's page fades in.
    await rerender({ top: false })
    expect(carried).equals(false)
    expect(pane().height).equals(`${HEADER + SECTION}px`)
    const glass = byId('sticky-section-glass')
    const backdrop = byId('sticky-section-backdrop')
    for (const node of [glass, backdrop])
      expect(node.style.transition).equals('opacity 200ms ease-out')
    expect(glass.style.opacity).equals('0')
    expect(backdrop.style.opacity).equals('1')
    await setScroll(PIN_AT + 10)
    expect(carried).equals(false)
    // Back, with no scroll: it carries the glass again, fading back in.
    await rerender({ top: true })
    expect(carried).equals(true)
    expect(glass.style.opacity).equals('1')
    expect(glass.style.transition).equals('opacity 200ms ease-out')
  })

  it('lets go of the glass when it goes', async function () {
    await render()
    await setScroll(PIN_AT)
    expect(carried).equals(true)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <Header />
        </ThemeProvider>
      )
    })
    expect(carried).equals(false)
  })

  it('moves the pin when the page’s layout changes under it, with no scroll', async function () {
    const observers: Array<{ observed: Element[]; callback: () => void }> = []
    const saved = (globalThis as { ResizeObserver?: unknown }).ResizeObserver
    ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
      observed: Element[] = []
      constructor(public callback: () => void) {
        observers.push(this)
      }

      observe(node: Element): void {
        this.observed.push(node)
      }

      disconnect(): void {
        this.observed = []
      }
    }
    try {
      await render()
      await setScroll(PIN_AT)
      expect(pane().height).equals(`${HEADER + SECTION}px`)
      const watching = observers.find(o => o.observed.length > 0)!
      // The section and its column, which grows with anything above it.
      expect(watching.observed).deep.equals([
        byId('sticky-division-sections'),
        byId('sticky-section-marker').parentElement
      ])
      // The hero grows by 150 under a pinned section: it is 150 from the
      // pin, further than the glass is carried from.
      byId('sticky-section-marker').getBoundingClientRect = () =>
        box(NATURAL + 150 - scrollTop, 0)
      await act(async () => {
        watching.callback()
      })
      expect(pane()).deep.equals({
        top: `${-(HEADER + 150)}px`,
        height: `${HEADER}px`
      })
      expect(carried).equals(false)
      await act(async () => {
        root?.unmount()
      })
      root = undefined
      expect(watching.observed).length(0)
    } finally {
      ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver = saved
    }
  })
})
