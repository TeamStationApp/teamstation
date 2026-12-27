import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
  AccessibilityInfo,
  Dimensions,
  type LayoutChangeEvent,
  Text
} from 'react-native'

import { mount, preferMotion, unmount } from '../../test/gameFormDom'
import { transitionOf } from '../../test/handbackTransition'
import { movedViews, movingEverything } from '../../test/movedViews'
import { ThemeProvider } from '../theme/ThemeContext'
import { ContentEase, type EaseContent } from './contentEase'
import { CardBand, PillBand, PinnedContent } from './PinnedBands'
import { holdHeaderGlass, markPinned } from './pinnedGlass'
import type { PinnedHead } from './pinnedHead'
import { TabPages } from './TabPages'

interface Fiber {
  return: Fiber | null
  memoizedProps: Record<string, unknown> | null
}

/** The nearest React element above a DOM node that takes `onLayout`. */
function layoutHandler(
  node: Element,
  skip = 0
): ((event: LayoutChangeEvent) => void) | undefined {
  const key = Object.keys(node).find(one => one.startsWith('__reactFiber'))!
  let fiber: Fiber | null = (node as unknown as Record<string, unknown>)[
    key
  ] as Fiber
  let found = 0
  while (fiber != null) {
    const handler = fiber.memoizedProps?.onLayout
    if (typeof handler === 'function' && found++ === skip)
      return handler as (event: LayoutChangeEvent) => void
    fiber = fiber.return
  }
  return undefined
}

function layout(y: number, height = 300): LayoutChangeEvent {
  return {
    nativeEvent: { layout: { x: 0, y, width: 402, height } }
  } as unknown as LayoutChangeEvent
}

describe('pinned content in pill pages', function () {
  // eslint-disable-next-line @typescript-eslint/unbound-method -- Restored after each case.
  const query = AccessibilityInfo.isReduceMotionEnabled
  // eslint-disable-next-line @typescript-eslint/unbound-method -- Restored after each case.
  const subscribe = AccessibilityInfo.addEventListener
  let root: Root | undefined
  let host: HTMLDivElement
  const seen: number[] = []
  const part: PinnedHead['content'] = {
    handleLayout: event => {
      seen.push(event.nativeEvent.layout.y)
    }
  }

  async function render(page: string, index: number): Promise<void> {
    // Motion on: a page slides out rather than vanishing.
    AccessibilityInfo.isReduceMotionEnabled = async () => false
    AccessibilityInfo.addEventListener = () => ({ remove: () => undefined })
    if (root == null) {
      host = document.createElement('div')
      document.body.append(host)
      root = createRoot(host)
    }
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <TabPages page={page} index={index}>
            <PinnedContent key={page} part={part} testID={`content-${page}`}>
              <Text>{page}</Text>
            </PinnedContent>
          </TabPages>
        </ThemeProvider>
      )
    })
  }
  const content = (page: string): Element =>
    host.querySelector(`[data-testid="content-${page}"]`)!

  afterEach(async () => {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    host?.remove()
    seen.length = 0
    AccessibilityInfo.isReduceMotionEnabled = query
    AccessibilityInfo.addEventListener = subscribe
  })

  it('reports where it sits in the column, and again when its page moves', async function () {
    await render('videos', 0)
    await act(async () => {
      layoutHandler(content('videos'))!(layout(16))
    })
    // Nothing until the pages know where they are: a report from 0 would
    // have the pinned head anchor twice.
    expect(seen).deep.equals([])
    // The pages start 120 down the column: the content is there too.
    const pages = layoutHandler(content('videos'), 1)!
    await act(async () => {
      pages(layout(120, 600))
    })
    expect(seen).deep.equals([136])
    // And again when the pages move.
    await act(async () => {
      pages(layout(140, 600))
    })
    expect(seen.at(-1)).equals(156)
  })

  it('tells the head of what eases in the card, and of what eases in the content', async function () {
    const card: EaseContent = () => undefined
    const content: EaseContent = () => undefined
    const told: Array<EaseContent | undefined> = []
    function Box(): null {
      told.push(React.useContext(ContentEase))
      return null
    }
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <CardBand part={{ style: {}, ease: card }}>
            <Box />
          </CardBand>
          <PinnedContent part={{ ease: content }}>
            <Box />
          </PinnedContent>
        </ThemeProvider>
      )
    })
    expect(told).deep.equals([card, content])
  })

  it('reports again for a page that comes back mid-slide', async function () {
    await render('videos', 0)
    await act(async () => {
      await Promise.resolve()
    })
    await act(async () => {
      layoutHandler(content('videos'), 1)!(layout(0, 600))
      layoutHandler(content('videos'))!(layout(24))
    })
    expect(seen.at(-1)).equals(24)
    // Schedule, then Videos again before the slide is over: nothing about
    // the Videos page moved, so no layout event comes.
    await render('team', 2)
    await act(async () => {
      layoutHandler(content('team'))!(layout(8))
    })
    expect(seen.at(-1)).equals(8)
    await render('videos', 0)
    expect(seen.at(-1)).equals(24)
  })

  it('lets a page sliding out stop reporting', async function () {
    await render('videos', 0)
    // The motion preference settles after its promise.
    await act(async () => {
      await Promise.resolve()
    })
    await render('team', 2)
    // The leaving page's content no longer takes a layout handler of its
    // own: the nearest one above it is the pages' container.
    const leaving = layoutHandler(content('videos'))
    const arriving = layoutHandler(content('team'))
    expect(leaving).not.equals(arriving)
    await act(async () => {
      layoutHandler(content('team'), 1)!(layout(0, 600))
      arriving!(layout(8))
    })
    expect(seen.at(-1)).equals(8)
  })
})

describe('pinned content in pill pages: the pill band’s glass', function () {
  // eslint-disable-next-line @typescript-eslint/unbound-method -- Restored after each case.
  const query = AccessibilityInfo.isReduceMotionEnabled
  // eslint-disable-next-line @typescript-eslint/unbound-method -- Restored after each case.
  const subscribe = AccessibilityInfo.addEventListener
  let root: Root | undefined
  let host: HTMLDivElement
  const key = {}
  const panes: unknown[] = []
  /** What the band told the head of its scene, as it mounted or changed. */
  const tops: boolean[] = []
  const part: PinnedHead['pillBand'] = {
    style: {},
    glassKey: key,
    glassRef: (node: unknown) => {
      panes.push(node)
    },
    floorStyle: { top: 12 },
    setTop: (top: boolean) => {
      tops.push(top)
    }
  }

  async function render(page = 'videos', index = 0): Promise<void> {
    AccessibilityInfo.isReduceMotionEnabled = async () => false
    AccessibilityInfo.addEventListener = () => ({ remove: () => undefined })
    if (root == null) {
      host = document.createElement('div')
      document.body.append(host)
      root = createRoot(host)
    }
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <TabPages page={page} index={index}>
            <PillBand key={page} part={part} testID={`band-${page}`}>
              <Text>{page}</Text>
            </PillBand>
          </TabPages>
        </ThemeProvider>
      )
    })
  }
  const band = (page = 'videos'): HTMLElement =>
    host.querySelector<HTMLElement>(`[data-testid="band-${page}"]`)!
  const pane = (page = 'videos'): HTMLElement =>
    band(page).querySelector<HTMLElement>('[data-testid="pill-band-glass"]')!
  /** The band's opaque page, and the sliver of it above the band. */
  const backdrop = (page = 'videos'): HTMLElement =>
    band(page).querySelector<HTMLElement>('[data-testid="pill-band-backdrop"]')!
  const sliver = (page = 'videos'): HTMLElement =>
    band(page).querySelector<HTMLElement>('[data-testid="pill-band-edge"]')!
  const shown = (node: HTMLElement): string => getComputedStyle(node).opacity
  const eased = (node: HTMLElement): string | undefined => transitionOf(node)

  afterEach(async () => {
    markPinned(key, false)
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    host?.remove()
    panes.length = 0
    tops.length = 0
    AccessibilityInfo.isReduceMotionEnabled = query
    AccessibilityInfo.addEventListener = subscribe
  })

  it('always draws the pane, with the backdrop and an opaque band until the glass is handed over', async function () {
    await render()
    expect(pane()).not.equals(null)
    expect(pane().children.length).equals(0)
    // A window's width past the band either way, for the scene to clip.
    const { width } = Dimensions.get('window')
    expect(getComputedStyle(pane()).left).equals(`${-width}px`)
    expect(getComputedStyle(pane()).right).equals(`${-width}px`)
    expect(getComputedStyle(pane()).position).equals('absolute')
    // The band is clear; its page is a layer under the pane, opaque.
    expect(getComputedStyle(band()).backgroundColor).equals('rgba(0, 0, 0, 0)')
    expect(getComputedStyle(backdrop()).backgroundColor).not.equals(
      'rgba(0, 0, 0, 0)'
    )
    expect(getComputedStyle(backdrop()).position).equals('absolute')
    expect(shown(backdrop())).equals('1')
    expect(shown(sliver())).equals('1')
    expect(shown(pane())).equals('0')
    expect(panes.at(-1)).equals(pane())
    // It tells the head its scene is the top (outside a stack, it is).
    expect(tops).deep.equals([true])
  })

  it('keeps its page below the pane where the head places it, whoever carries the glass', async function () {
    await render()
    const floor = band().querySelector<HTMLElement>(
      '[data-testid="pill-band-floor"]'
    )!
    expect(getComputedStyle(floor).top).equals('12px')
    expect(getComputedStyle(floor).bottom).equals('0px')
    expect(getComputedStyle(floor).backgroundColor).equals(
      getComputedStyle(backdrop()).backgroundColor
    )
    await act(async () => {
      markPinned(key, true)
    })
    expect(shown(floor)).equals('1')
  })

  it('holds the glass and the line, over a clear band, while its key is reported', async function () {
    await render()
    await act(async () => {
      markPinned(key, true)
    })
    expect(pane().children.length).equals(2)
    const line = pane().children[1] as HTMLElement
    expect(getComputedStyle(line).height).equals('1px')
    expect(getComputedStyle(line).bottom).equals('0px')
    expect(shown(pane())).equals('1')
    expect(shown(backdrop())).equals('0')
    expect(shown(sliver())).equals('0')
    // The scroll's swap: at once.
    expect(eased(pane())).equals('0ms')
    await act(async () => {
      markPinned(key, false)
    })
    // Kept, hidden: a fade back in starts from glass already drawn.
    expect(pane().children.length).equals(2)
    expect(shown(pane())).equals('0')
    expect(shown(backdrop())).equals('1')
  })

  it('keeps its pane and its page as they were while the header is held', async function () {
    await render()
    await act(async () => {
      markPinned(key, true)
    })
    const page = {}
    await act(async () => {
      holdHeaderGlass(page, true)
    })
    expect(shown(pane())).equals('1')
    expect(shown(backdrop())).equals('0')
    await act(async () => {
      holdHeaderGlass(page, false)
    })
    expect(shown(pane())).equals('1')
    expect(shown(backdrop())).equals('0')
  })

  it('cross-fades the pane’s glass with the band’s page over 200ms in a handback', async function () {
    await render()
    await act(async () => {
      markPinned(key, true)
    })
    // Its scene pushed under: the glass fades out as the page fades in.
    await act(async () => {
      markPinned(key, false, true)
    })
    for (const node of [pane(), backdrop(), sliver()])
      expect(eased(node)).equals('200ms')
    expect(shown(pane())).equals('0')
    expect(shown(backdrop())).equals('1')
    // Back: the reverse.
    await act(async () => {
      markPinned(key, true, true)
    })
    expect(eased(pane())).equals('200ms')
    expect(shown(pane())).equals('1')
    expect(shown(backdrop())).equals('0')
  })

  it('gives a page sliding out no pane ref and no glass', async function () {
    await render('videos', 0)
    await act(async () => {
      await Promise.resolve()
    })
    await act(async () => {
      markPinned(key, true)
    })
    expect(pane('videos').children.length).equals(2)
    await render('team', 2)
    // Both pages are drawn while one slides out: only the arriving one has
    // the head's pane and shows the glass.
    expect(band('videos')).not.equals(null)
    expect(shown(pane('videos'))).equals('0')
    expect(shown(backdrop('videos'))).equals('1')
    expect(pane('team').children.length).equals(2)
    expect(shown(pane('team'))).equals('1')
    expect(panes.at(-1)).equals(pane('team'))
  })
})

describe('the band of pills under a card', function () {
  const part: PinnedHead['pillBand'] = {
    style: {},
    glassKey: {},
    glassRef: () => undefined,
    floorStyle: {},
    setTop: () => undefined
  }
  afterEach(unmount)

  it('fades to where the card’s new height puts it with Reduce Motion on, only as what is above it changes, and goes along with motion', async function () {
    for (const reduced of [true, false]) {
      let change: (above: string) => void = () => undefined
      function Page(): React.ReactElement {
        const [above, setAbove] = useState('Every team')
        const [, draw] = useState(0)
        change = next => {
          setAbove(next)
          draw(count => count + 1)
        }
        return (
          <PillBand part={part} above={above}>
            <Text>Schedule</Text>
          </PillBand>
        )
      }
      const undo = preferMotion(reduced)
      await mount(<Page />)
      const back = movingEverything()
      try {
        await act(async () => {
          change('Every team')
        })
        expect(movedViews()).deep.equals([])
        await act(async () => {
          change('Every team · published Feb 1')
        })
        expect(movedViews()).deep.equals(reduced ? ['Schedule'] : [])
      } finally {
        back()
        undo()
        await unmount()
      }
    }
  })
})
