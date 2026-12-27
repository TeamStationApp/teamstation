import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Text, View } from 'react-native'

import { transitionOf } from '../../test/handbackTransition'
import { ThemeProvider } from '../theme/ThemeContext'
import { HeaderSlotProvider } from './headerSlot'
import { usePinned } from './pinnedGlass'
import { SceneTopProvider } from './sceneTop'
import { StickySectionLayout } from './StickySectionLayout.native'

let root: Root | undefined
afterEach(async () => {
  await act(async () => root?.unmount())
  document.body.replaceChildren()
})
describe('the native division layout', () => {
  it('places its hero before its raised section strip and clears the overlay header', async () => {
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <HeaderSlotProvider headerHeight={72} onHandoff={() => undefined}>
            <StickySectionLayout
              hero={
                <View>
                  <Text>Division identity</Text>
                </View>
              }
              sections={<Text>Division sections</Text>}
              onScroll={() => undefined}
            >
              <Text>Division games</Text>
            </StickySectionLayout>
          </HeaderSlotProvider>
        </ThemeProvider>
      )
    })
    const content = host.textContent!
    expect(content.indexOf('Division identity')).lessThan(
      content.indexOf('Division sections')
    )
    expect(content.indexOf('Division sections')).lessThan(
      content.indexOf('Division games')
    )
    const sticky = host.querySelector<HTMLElement>(
      '[data-testid="sticky-division-sections"]'
    )!
    expect(getComputedStyle(sticky).zIndex).equals('3')
    expect(sticky.style.transform).contains('translateY(0px)')
    expect(
      [...host.querySelectorAll<HTMLElement>('div')].some(
        node => node.style.paddingTop === '72px'
      )
    ).equals(true)
  })

  describe('the native division layout: the glass its sections carry', () => {
    const HEADER = 72
    /** The section's top in the content, the header's padding included. */
    const SECTION_TOP = 400
    const PIN_AT = SECTION_TOP - HEADER
    const SECTION = 60
    let carried: boolean | undefined
    function Header(): null {
      carried = usePinned()
      return null
    }
    const draw = async (
      top: boolean,
      layout = true,
      header = HEADER
    ): Promise<void> => {
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <HeaderSlotProvider
              headerHeight={header}
              onHandoff={() => undefined}
            >
              <Header />
              {layout && (
                <SceneTopProvider value={top}>
                  <StickySectionLayout
                    hero={<Text>Division identity</Text>}
                    sections={<Text>Division sections</Text>}
                    onScroll={() => undefined}
                  >
                    <Text>Division games</Text>
                  </StickySectionLayout>
                </SceneTopProvider>
              )}
            </HeaderSlotProvider>
          </ThemeProvider>
        )
      })
    }
    const byId = (id: string): HTMLElement =>
      host.querySelector<HTMLElement>(`[data-testid="${id}"]`)!
    /** What the components above a node were given as `name`, nearest first. */
    const props = (node: Element, name: string): unknown[] => {
      const key = Object.keys(node).find(k => k.startsWith('__reactFiber$'))!
      let fiber = (node as unknown as Record<string, any>)[key]
      const found: unknown[] = []
      while (fiber != null) {
        if (fiber.memoizedProps?.[name] != null)
          found.push(fiber.memoizedProps[name])
        fiber = fiber.return
      }
      return found
    }
    const frames = async (): Promise<void> => {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 50))
      })
    }
    const scroll = async (y: number): Promise<void> => {
      const handler = props(byId('sticky-division-sections'), 'onScroll').find(
        h =>
          (h as { workletEventHandler?: unknown }).workletEventHandler != null
      ) as { workletEventHandler: { worklet: (event: unknown) => void } }
      await act(async () => {
        handler.workletEventHandler.worklet({
          eventName: 'onScroll',
          contentOffset: { x: 0, y },
          contentSize: { width: 390, height: 3000 },
          layoutMeasurement: { width: 390, height: 800 }
        })
      })
      await frames()
    }
    const layOut = async (y: number, height: number): Promise<void> => {
      const onLayout = props(
        byId('sticky-division-sections'),
        'onLayout'
      )[0] as (event: unknown) => void
      await act(async () => {
        onLayout({ nativeEvent: { layout: { x: 0, y, width: 390, height } } })
      })
      await frames()
    }
    const pane = (): { top: string; height: string } => {
      const { top, height } = byId('sticky-section-glass').style
      return { top, height }
    }
    let host: HTMLDivElement
    const mount = async (top = true): Promise<void> => {
      host = document.createElement('div')
      document.body.append(host)
      root = createRoot(host)
      await draw(top)
      await layOut(SECTION_TOP - HEADER, SECTION)
    }

    it('animates the pane from the scroll, pinning where the section meets the header', async () => {
      await mount()
      // Held still three section-heights out, further than it is shown.
      expect(pane()).deep.equals({
        top: `${-(HEADER + 3 * SECTION)}px`,
        height: `${HEADER}px`
      })
      await scroll(PIN_AT - 2 * SECTION)
      expect(pane()).deep.equals({
        top: `${-(HEADER + 2 * SECTION)}px`,
        height: `${HEADER}px`
      })
      await scroll(PIN_AT - SECTION)
      expect(pane()).deep.equals({
        top: `${-(HEADER + SECTION)}px`,
        height: `${HEADER}px`
      })
      await scroll(PIN_AT - SECTION / 2)
      expect(pane()).deep.equals({
        top: `${-(HEADER + SECTION / 2)}px`,
        height: `${HEADER + SECTION / 2}px`
      })
      await scroll(PIN_AT)
      expect(pane()).deep.equals({
        top: `${-HEADER}px`,
        height: `${HEADER + SECTION}px`
      })
      // A section that moves down moves the pin with it.
      await layOut(SECTION_TOP - HEADER + 100, SECTION)
      expect(pane()).deep.equals({
        top: `${-(HEADER + 100)}px`,
        height: `${HEADER}px`
      })
    })

    it('follows a header that grows once the section has laid out', async () => {
      await mount()
      // The status bar's inset arrives: the content's padding grows, and the
      // section, where it was in the content, hears no new layout.
      const grown = HEADER + 32
      await draw(true, true, grown)
      await frames()
      await scroll(PIN_AT - SECTION)
      expect(pane()).deep.equals({
        top: `${-(grown + SECTION)}px`,
        height: `${grown}px`
      })
      await scroll(PIN_AT + 20)
      expect(pane()).deep.equals({
        top: `${-grown}px`,
        height: `${grown + SECTION}px`
      })
      // Under a page long enough to hold it, it stays pinned.
      const resize = props(
        byId('sticky-division-sections'),
        'onContentSizeChange'
      )[0] as (width: number, height: number) => void
      await act(async () => {
        resize(390, 3000)
      })
      await scroll(PIN_AT + 21)
      expect(byId('sticky-division-sections').style.transform).contains(
        'translateY(21px)'
      )
    })

    it('stays joined to the header near the end of short content', async () => {
      await mount()
      const resize = props(
        byId('sticky-division-sections'),
        'onContentSizeChange'
      )[0] as (width: number, height: number) => void
      // Content that ends just after the section: it stops following.
      await act(async () => {
        resize(390, SECTION_TOP + SECTION + 20)
      })
      await scroll(PIN_AT + 300)
      expect(byId('sticky-division-sections').style.transform).contains(
        'translateY(20px)'
      )
      expect(pane()).deep.equals({
        top: `${-HEADER}px`,
        height: `${HEADER + SECTION}px`
      })
    })

    it('reports a section-height before the pane grows, clears the section, and draws the glass and its line', async () => {
      await mount()
      const section = byId('sticky-division-sections')
      const backdrop = byId('sticky-section-backdrop')
      const shown = (node: HTMLElement): string =>
        getComputedStyle(node).opacity
      // The section is clear; its page is a layer under the pane.
      expect(getComputedStyle(section).backgroundColor).equals(
        'rgba(0, 0, 0, 0)'
      )
      expect(getComputedStyle(backdrop).backgroundColor).not.equals(
        'rgba(0, 0, 0, 0)'
      )
      expect(shown(backdrop)).equals('1')
      expect(carried).equals(false)
      expect(byId('sticky-section-glass').children).length(0)
      await scroll(PIN_AT - 2 * SECTION)
      expect(carried).equals(false)
      // A section-height before the pane grows, where it lies exactly over
      // the header.
      await scroll(PIN_AT - 2 * SECTION + 2)
      expect(carried).equals(true)
      expect(pane().height).equals(`${HEADER}px`)
      expect(shown(backdrop)).equals('0')
      const glass = byId('sticky-section-glass')
      expect(shown(glass)).equals('1')
      // The scroll's swap is at once.
      expect(transitionOf(glass)).equals('0ms')
      expect(glass.children).length(2)
      expect(getComputedStyle(glass.children[1]).height).equals('1px')
      await scroll(PIN_AT + 100)
      expect(carried).equals(true)
      await scroll(10)
      expect(carried).equals(false)
      expect(shown(backdrop)).equals('1')
      // Kept, hidden: a fade back in starts from glass already drawn.
      expect(shown(glass)).equals('0')
      expect(byId('sticky-section-glass').children).length(2)
    })

    it('reports nothing while its scene is not the top', async () => {
      await mount(false)
      await scroll(PIN_AT)
      expect(carried).equals(false)
      expect(pane().height).equals(`${HEADER + SECTION}px`)
    })

    it('lets go while covered and reports again after Back with no new scroll', async () => {
      await mount()
      await scroll(PIN_AT + 100)
      expect(carried).equals(true)
      // A push over it: progress stays 1, and no reaction runs. The pane's
      // glass fades out over 200ms as the section's page fades in.
      await draw(false)
      expect(carried).equals(false)
      const glass = byId('sticky-section-glass')
      const backdrop = byId('sticky-section-backdrop')
      for (const node of [glass, backdrop])
        expect(transitionOf(node)).equals('200ms')
      expect(getComputedStyle(glass).opacity).equals('0')
      expect(getComputedStyle(backdrop).opacity).equals('1')
      // Back: still pinned, still no reaction; the kept progress reports,
      // and the glass fades back in.
      await draw(true)
      expect(carried).equals(true)
      expect(getComputedStyle(glass).opacity).equals('1')
      expect(transitionOf(glass)).equals('200ms')
      // And it lets go as it unmounts.
      await draw(true, false)
      expect(carried).equals(false)
    })

    it('stays let go when a report sent before it unmounted lands after', async () => {
      await mount()
      expect(carried).equals(false)
      const handler = props(byId('sticky-division-sections'), 'onScroll').find(
        h =>
          (h as { workletEventHandler?: unknown }).workletEventHandler != null
      ) as { workletEventHandler: { worklet: (event: unknown) => void } }
      // The reaction sends its change to the JS thread as a microtask: hold
      // those until the layout has unmounted.
      const held: Array<() => void> = []
      const queue = globalThis.queueMicrotask
      globalThis.queueMicrotask = (task: () => void): void => {
        held.push(task)
      }
      try {
        handler.workletEventHandler.worklet({
          eventName: 'onScroll',
          contentOffset: { x: 0, y: PIN_AT },
          contentSize: { width: 390, height: 3000 },
          layoutMeasurement: { width: 390, height: 800 }
        })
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
