import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
  AccessibilityInfo,
  Keyboard,
  Platform,
  Text,
  TextInput,
  View
} from 'react-native'

import { transitionOf } from '../../test/handbackTransition'
import { hearPlaces, standInLayout } from '../../test/placedPage'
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
    const draw = async (top: boolean, layout = true): Promise<void> => {
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <HeaderSlotProvider
              headerHeight={HEADER}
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
    const scroll = async (y: number, eventName = 'onScroll'): Promise<void> => {
      const handler = props(byId('sticky-division-sections'), 'onScroll').find(
        h =>
          (h as { workletEventHandler?: unknown }).workletEventHandler != null
      ) as { workletEventHandler: { worklet: (event: unknown) => void } }
      await act(async () => {
        handler.workletEventHandler.worklet({
          eventName,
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
      // `sectionTop` is the header's padding plus the section's own y.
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

    describe('when a place from during the scroll is drawn after it', () => {
      const os = Platform.OS
      afterEach(() => {
        Platform.OS = os
      })
      /** The section, pinned a hundred points into a long page. */
      const pinned = async (): Promise<CSSStyleDeclaration> => {
        await mount()
        const resize = props(
          byId('sticky-division-sections'),
          'onContentSizeChange'
        )[0] as (width: number, height: number) => void
        await act(async () => {
          resize(390, 3000)
        })
        await scroll(PIN_AT + 100)
        const { style } = byId('sticky-division-sections')
        expect(style.transform).equals('translateY(100px)')
        return style
      }
      for (const end of ['onMomentumScrollEnd', 'onScrollEndDrag'])
        it(`draws an iPhone's section in its place again on ${end}`, async () => {
          Platform.OS = 'ios'
          const style = await pinned()
          style.transform = 'translateY(5px)'
          await scroll(PIN_AT + 100, end)
          expect(style.transform).equals('translateY(100px)')
        })

      it('leaves the section alone on Android', async () => {
        Platform.OS = 'android'
        const style = await pinned()
        style.transform = 'translateY(5px)'
        await scroll(PIN_AT + 100, 'onScrollEndDrag')
        await scroll(PIN_AT + 100, 'onMomentumScrollEnd')
        expect(style.transform).equals('translateY(5px)')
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

    describe('with Android’s keyboard', () => {
      const os = Platform.OS
      const real = Object.getOwnPropertyDescriptors(Keyboard)
      const proto = window.HTMLElement.prototype
      const rect = Object.getOwnPropertyDescriptor(
        proto,
        'getBoundingClientRect'
      )
      const state = TextInput.State as unknown as {
        currentlyFocusedInput?: () => unknown
      }
      const focused = state.currentlyFocusedInput
      const reduced = Object.getOwnPropertyDescriptors(AccessibilityInfo)
      let undo = (): void => undefined
      afterEach(() => {
        undo()
        Platform.OS = os
        Object.defineProperties(AccessibilityInfo, reduced)
        delete (Keyboard as { metrics?: unknown }).metrics
        Object.defineProperties(Keyboard, real)
        state.currentlyFocusedInput = focused
        if (rect == null)
          delete (proto as { getBoundingClientRect?: unknown })
            .getBoundingClientRect
        else Object.defineProperty(proto, 'getBoundingClientRect', rect)
      })

      it('makes room for it, scrolls the field once it is laid out, stays pinned, and closes the room', async () => {
        Platform.OS = 'android'
        // jsdom has no media queries, which reads as Reduce Motion on.
        AccessibilityInfo.isReduceMotionEnabled = async () => false
        const listeners: Record<string, () => void> = {}
        let up = false
        Object.assign(Keyboard, {
          metrics: () =>
            up
              ? { screenX: 0, screenY: 500, width: 390, height: 300 }
              : undefined,
          isVisible: () => up,
          addListener: (event: string, listener: () => void) => {
            listeners[event] = listener
            return { remove: () => undefined }
          }
        })
        state.currentlyFocusedInput = () => document.activeElement
        // The page fills the window; the note is at its foot.
        Object.defineProperty(proto, 'getBoundingClientRect', {
          configurable: true,
          value(this: HTMLElement) {
            return this.dataset.testid === 'note'
              ? { top: 892, left: 0, width: 80, height: 48 }
              : this === byId('page-keyboard-column')?.parentElement
                ? { top: 0, left: 0, width: 390, height: 1300 }
                : { top: 0, left: 0, width: 390, height: 800 }
          }
        })
        host = document.createElement('div')
        document.body.append(host)
        root = createRoot(host)
        await act(async () => {
          root!.render(
            <ThemeProvider>
              <HeaderSlotProvider
                headerHeight={HEADER}
                onHandoff={() => undefined}
              >
                <StickySectionLayout
                  hero={<Text>Division identity</Text>}
                  sections={<Text>Division sections</Text>}
                  onScroll={() => undefined}
                >
                  <TextInput testID="note" />
                </StickySectionLayout>
              </HeaderSlotProvider>
            </ThemeProvider>
          )
        })
        await layOut(SECTION_TOP - HEADER, SECTION)
        const room = byId('page-keyboard-room') as HTMLElement & {
          __reactLayoutHandler?: (event: object) => void
        }
        const place = async (): Promise<void> => {
          await act(async () => {
            room.__reactLayoutHandler?.({
              nativeEvent: {
                layout: {
                  x: 0,
                  y: 1000,
                  width: 390,
                  height:
                    room.style.height === '' ? 0 : parseFloat(room.style.height)
                }
              }
            })
          })
          await frames()
        }
        const view = room.parentElement!.parentElement!
        undo = standInLayout(node =>
          node.dataset.testid === 'note' ? { top: 892, height: 48 } : undefined
        )
        // Each place the page is given, with the section's own as the frame
        // that gives it ends.
        const rise: number[] = []
        const off: number[] = []
        const by = (): number =>
          parseFloat(
            byId('sticky-division-sections').style.transform.replace(
              /^.*translateY\(/,
              ''
            )
          )
        hearPlaces(view, y => {
          rise.push(y)
          queueMicrotask(() => {
            requestAnimationFrame(() => {
              const now = by() + PIN_AT
              if (now > PIN_AT)
                off.push(Math.min(...rise.map(one => Math.abs(one - now))))
            })
          })
        })
        const stuck = async (): Promise<string> => {
          await scroll(PIN_AT + 200)
          return byId('sticky-division-sections').style.transform
        }
        const resize = props(
          byId('sticky-division-sections'),
          'onContentSizeChange'
        )[0] as (width: number, height: number) => void
        await act(async () => {
          resize(390, 1000)
        })
        expect(await stuck()).equals('translateY(200px)')
        await act(async () => {
          byId('note').focus()
        })
        up = true
        await act(async () => {
          listeners.keyboardDidShow()
        })
        for (
          let turn = 0;
          turn < 50 && parseFloat(room.style.height) !== 300;
          turn++
        )
          await frames()
        expect(room.style.height).equals('300px')
        await place()
        for (let turn = 0; turn < 80 && rise.at(-1) !== 488; turn++)
          await frames()
        // Past where the section pins.
        expect(rise.at(-1)).equals(488)
        expect(rise).length.greaterThan(2)
        // It goes by the places given: no scroll was heard of on the way.
        expect(off).length.greaterThan(0)
        expect(Math.max(...off)).lessThan(1)
        for (let turn = 0; turn < 8; turn++) await frames()
        await act(async () => {
          resize(390, 1300)
        })
        expect(await stuck()).equals('translateY(200px)')
        // The page scrolled to its end, over the room; from here the section
        // hears of no scroll, and goes by where the closing takes the page.
        view.scrollTop = 500
        await act(async () => {
          view.dispatchEvent(new window.Event('scroll'))
        })
        await scroll(500)
        expect(byId('sticky-division-sections').style.transform).equals(
          `translateY(${500 - PIN_AT}px)`
        )
        const unheard = (event: Event): void => {
          event.stopImmediatePropagation()
        }
        window.addEventListener('scroll', unheard, true)
        const pinned: Array<{ by: number; page: number }> = []
        /** How far off its place the glass was, where it moves at all. */
        const glass: number[] = []
        const watch = setInterval(() => {
          const { transform } = byId('sticky-division-sections').style
          // The phone puts the page at its end as it lays the room out.
          const end = 1000 + parseFloat(room.style.height) - 800
          view.scrollTop = Math.min(view.scrollTop, end)
          pinned.push({
            by: parseFloat(transform.replace(/^.*translateY\(/, '')),
            page: Math.max(0, view.scrollTop - PIN_AT)
          })
          const left = PIN_AT - view.scrollTop
          if (left > 0 && left < 3 * SECTION)
            glass.push(Math.abs(-parseFloat(pane().top) - HEADER - left))
        }, 4)
        up = false
        await act(async () => {
          listeners.keyboardDidHide()
        })
        for (
          let turn = 0;
          turn < 50 && room.__reactLayoutHandler != null;
          turn++
        )
          await place()
        expect(parseFloat(room.style.height)).equals(0)
        expect(room.__reactLayoutHandler).equals(undefined)
        clearInterval(watch)
        window.removeEventListener('scroll', unheard, true)
        expect(view.scrollTop).equals(200)
        // In every frame the section stands where that room puts the page.
        const closing = pinned.filter(({ page }) => page > 0)
        expect(
          closing.filter(({ by, page }) => Math.abs(by - page) > 0.5)
        ).deep.equals([])
        expect(
          closing.filter(({ by }) => by > 0 && by < 500 - PIN_AT)
        ).length.greaterThan(1)
        expect(Math.min(...pinned.map(({ by }) => by))).equals(0)
        // And its glass over the last of the way to its pin.
        expect(glass).length.greaterThan(1)
        expect(Math.max(...glass)).lessThan(1)
        // And goes by the scroll again, the room's last place never heard of:
        // that is waited for a few frames, no more.
        for (let turn = 0; turn < 5; turn++) await frames()
        await scroll(PIN_AT + 200)
        expect(byId('sticky-division-sections').style.transform).equals(
          'translateY(200px)'
        )
      })
    })
  })
})
