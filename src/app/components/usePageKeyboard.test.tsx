import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
  AccessibilityInfo,
  Dimensions,
  Keyboard,
  type LayoutChangeEvent,
  PixelRatio,
  Platform,
  ScrollView,
  TextInput,
  View
} from 'react-native'
import { makeMutable } from 'react-native-reanimated'

import { transitionOf } from '../../test/handbackTransition'
import { hearPlaces, standInLayout } from '../../test/placedPage'
import { ThemeProvider } from '../theme/ThemeContext'
import { AppHeader } from './AppHeader'
import { HeaderSlotProvider } from './headerSlot'
import { KEYBOARD_GAP } from './keyboardGap'
import { PillBand } from './PinnedBands'
import { markPinned } from './pinnedGlass'
import { markCard, type PinnedHead, scrolled } from './pinnedHead'
import { Screen, type ScreenProps } from './Screen'
import { StickySectionLayout } from './StickySectionLayout.native'
import { TabPages, useActiveRef } from './TabPages'
import { TextField } from './TextField'
import {
  type FadeWith,
  type KeyboardRoom,
  MULTILINE_MIN_REM,
  usePageKeyboard
} from './usePageKeyboard'
import { usePinnedHead } from './usePinnedHead.native'
import { WeekScheduleBlocks } from './WeekScheduleBlocks'

/*
 * The page is a model of a phone's: jsdom lays nothing out, so a field's
 * place, the page's end and the room's layouts come from here, and the page
 * goes where its `contentOffset` puts it, as Android's does.
 */

const HEADER = 72
const VIEWPORT = 800
/** 3 rem, a multiline field's line and its padding below, in points. */
const GAP = 48
const LINE = 24

interface Field {
  /** Its top in the scroll content, and its height. */
  y: number
  h: number
  /** The test id of the band it is in, which a transform pins. */
  band?: string
}

type Listener = () => void

const wait = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

describe('a page’s side of Android’s keyboard', function () {
  const platform = Platform.OS
  // The web's Keyboard, put back after each case; it has no metrics.
  const keyboard = Object.getOwnPropertyDescriptors(Keyboard)
  const element = window.HTMLElement.prototype
  const rect = Object.getOwnPropertyDescriptor(element, 'getBoundingClientRect')
  // eslint-disable-next-line @typescript-eslint/unbound-method -- Restored after each case.
  const query = AccessibilityInfo.isReduceMotionEnabled
  // eslint-disable-next-line @typescript-eslint/unbound-method -- Restored after each case.
  const subscribe = AccessibilityInfo.addEventListener
  const state = TextInput.State as unknown as {
    currentlyFocusedInput?: () => unknown
    blurTextInput: (node: unknown) => void
  }
  const inputOf = state.currentlyFocusedInput
  const blurInput = state.blurTextInput

  let root: Root | undefined
  let host: HTMLDivElement
  let listeners: Record<string, Listener[]>
  let motion: ((reduced: boolean) => void) | undefined
  let keyboardTop: number | undefined
  let reduced: boolean

  /** The fields by test id, and the page's own content's height. */
  let fields: Record<string, Field>
  let content: number
  /** A centred page's column. */
  let column: number
  /** Whether the room's layouts are reported as they come. */
  let laying: boolean
  let laid: { height: number; y: number } | undefined
  let unheard: number
  /** Every height, opacity and place seen. */
  let heights: number[]
  let fades: number[]
  let offsets: number[]
  /** The room's unseen colour, whose changes send the page's places out. */
  let sent: string[]
  /** How often the phone had to put the page back at its end. */
  let clamps: number
  /** Where each move of the page's own took it. */
  let asked: number[]
  /**
   * The frames drawn so far, and the one that last moved the page. What a move
   * is goes by these and not by the time: a busy machine that stalls in a move
   * draws no frame meanwhile, and the move is still one.
   */
  let drawn: number
  let moved: number
  let beat: number
  let undoLayout: () => void
  /**
   * How far each band was moved at React's last commit. A phone measures by
   * that and by today's scroll: what moves a band between commits goes to its
   * view alone.
   */
  let committed: Record<string, number>
  /** Commits of the page and of a child of it. */
  let commits: number
  let childRenders: number

  const byId = (id: string): HTMLElement =>
    host.querySelector<HTMLElement>(`[data-testid="${id}"]`)!
  const room = (): HTMLElement | null =>
    host.querySelector<HTMLElement>('[data-testid="page-keyboard-room"]')
  const roomHeight = (): number => {
    const height = parseFloat(room()?.style.height ?? '')
    return Number.isNaN(height) ? 0 : height
  }
  /** The view the hook puts the column in, or off Android the column. */
  const columnNode = (): HTMLElement =>
    host.querySelector<HTMLElement>('[data-testid="page-keyboard-column"]') ??
    host.querySelector<HTMLElement>('[data-breakpoint]')!
  /** How far a transform draws the band `id` from its place, on the screen. */
  const shift = (id: string): number =>
    Number(/translateY\(([^p]+)px/.exec(byId(id)?.style.transform)?.[1] ?? 0)
  const scroller = (): HTMLElement => columnNode().parentElement!.parentElement!
  /** How far the scrollers between `node` and the page have scrolled. */
  const scrolledIn = (node: HTMLElement): number => {
    let sum = 0
    for (
      let at = node.parentElement;
      at != null && at !== columnNode();
      at = at.parentElement
    )
      sum += at.scrollTop
    return sum
  }
  const opacity = (): number => {
    const value = columnNode().style.opacity
    return value === '' ? 1 : Number(value)
  }
  const pageEnd = (): number => Math.max(0, content + roomHeight() - VIEWPORT)
  const scrollTo = (y: number): void => {
    scroller().scrollTop = y
    scroller().dispatchEvent(new window.Event('scroll'))
  }

  beforeEach(() => {
    Platform.OS = 'android'
    listeners = {}
    motion = undefined
    keyboardTop = undefined
    reduced = false
    fields = {}
    content = 2000
    column = 0
    laying = true
    laid = undefined
    unheard = 0
    heights = []
    fades = []
    offsets = []
    sent = []
    clamps = 0
    asked = []
    drawn = 0
    moved = -Infinity
    const count = (): void => {
      drawn++
      beat = requestAnimationFrame(count)
    }
    beat = requestAnimationFrame(count)
    committed = {}
    commits = 0
    childRenders = 0
    AccessibilityInfo.isReduceMotionEnabled = async () => reduced
    AccessibilityInfo.addEventListener = ((
      event: string,
      listener: (on: boolean) => void
    ) => {
      if (event === 'reduceMotionChanged') motion = listener
      return { remove: () => undefined }
    }) as typeof AccessibilityInfo.addEventListener
    state.currentlyFocusedInput = () => {
      const at = document.activeElement
      return at instanceof window.HTMLInputElement ||
        at instanceof window.HTMLTextAreaElement
        ? at
        : null
    }
    // The web's scroll view takes every scroll, and the end of one, for the
    // drag that puts a keyboard away, and a phone's only a finger's.
    state.blurTextInput = () => undefined
    Object.assign(Keyboard, {
      metrics: () =>
        keyboardTop == null
          ? undefined
          : {
              screenX: 0,
              screenY: keyboardTop,
              width: 400,
              height: VIEWPORT - keyboardTop
            },
      isVisible: () => keyboardTop != null,
      addListener: (event: string, listener: Listener) => {
        ;(listeners[event] ??= []).push(listener)
        return {
          remove: () => {
            listeners[event] = listeners[event].filter(one => one !== listener)
          }
        }
      }
    })
    Object.defineProperty(element, 'getBoundingClientRect', {
      configurable: true,
      value(this: HTMLElement): Partial<DOMRect> {
        const field = fields[this.dataset.testid ?? '']
        if (field != null)
          return {
            top:
              field.y +
              (committed[field.band ?? ''] ?? 0) -
              scrolledIn(this) -
              scroller().scrollTop,
            left: 0,
            width: 300,
            height: field.h
          }
        if (this === columnNode())
          return { top: HEADER, left: 0, width: 400, height: column }
        // The page's content, its room with it.
        if (this === columnNode()?.parentElement)
          return {
            top: -scroller().scrollTop,
            left: 0,
            width: 400,
            height: content + roomHeight()
          }
        return { top: 0, left: 0, width: 400, height: VIEWPORT }
      }
    })
    undoLayout = standInLayout(node => {
      const inside = node.firstElementChild as HTMLElement | null
      const field =
        inside?.dataset?.testid === 'week-error'
          ? fields.message
          : fields[node.dataset.testid ?? '']
      return field == null ? undefined : { top: field.y, height: field.h }
    })
  })

  afterEach(async () => {
    cancelAnimationFrame(beat)
    await act(async () => root?.unmount())
    root = undefined
    document.body.replaceChildren()
    Platform.OS = platform
    delete (Keyboard as { metrics?: unknown }).metrics
    Object.defineProperties(Keyboard, keyboard)
    if (rect == null)
      delete (element as { getBoundingClientRect?: unknown })
        .getBoundingClientRect
    else Object.defineProperty(element, 'getBoundingClientRect', rect)
    state.currentlyFocusedInput = inputOf
    state.blurTextInput = blurInput
    AccessibilityInfo.isReduceMotionEnabled = query
    undoLayout()
    AccessibilityInfo.addEventListener = subscribe
  })

  function Child(): null {
    childRenders++
    return null
  }

  /** Moves the page to each place it is given, and notes where each move went. */
  const standIn = (): void => {
    hearPlaces(scroller(), y => {
      if (drawn - moved > 3) asked.push(y)
      else asked[asked.length - 1] = y
      moved = drawn
      scrollTo(Math.min(y, pageEnd()))
    })
  }

  async function draw(node: React.ReactElement): Promise<void> {
    if (root == null) {
      host = document.createElement('div')
      document.body.append(host)
      root = createRoot(host)
      // A phone reports the layout of each new page's room.
      laid = undefined
    }
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <HeaderSlotProvider headerHeight={HEADER} onHandoff={() => undefined}>
            <React.Profiler
              id="page"
              onRender={() => {
                commits++
                for (const { band } of Object.values(fields))
                  if (band != null) committed[band] = shift(band)
              }}
            >
              {node}
            </React.Profiler>
          </HeaderSlotProvider>
        </ThemeProvider>
      )
    })
    if (host.querySelector('[data-breakpoint]') != null) standIn()
    await run(20)
  }

  /** A page of `fields`, multiline where `long` names them. */
  async function mount(
    given: Record<string, Field>,
    props: Partial<ScreenProps> = {},
    long: string[] = []
  ): Promise<void> {
    fields = given
    await draw(
      <Screen {...props}>
        <Child />
        {Object.keys(given).map(id => (
          <TextInput key={id} testID={id} multiline={long.includes(id)} />
        ))}
      </Screen>
    )
  }

  /** Reports the room's layout, as the phone does once it has mounted it. */
  function layOut(height = roomHeight()): void {
    const node = room() as unknown as {
      __reactLayoutHandler?: (event: object) => void
    } | null
    if (node?.__reactLayoutHandler == null) {
      unheard++
      return
    }
    laid = { height, y: content }
    node.__reactLayoutHandler({
      nativeEvent: { layout: { x: 0, y: content, width: 400, height } }
    })
  }

  /** Lets `ms` pass, the phone laying out and clamping the page as it goes. */
  async function run(ms: number): Promise<void> {
    const until = performance.now() + ms
    do {
      await act(async () => {
        await wait(4)
        if (room() == null) return
        const height = roomHeight()
        if (heights.at(-1) !== height) heights.push(height)
        if (fades.at(-1) !== opacity()) fades.push(opacity())
        if (scroller().scrollTop > pageEnd()) {
          clamps++
          scrollTo(pageEnd())
        }
        const colour = room()!.style.borderTopColor
        if (sent.at(-1) !== colour) sent.push(colour)
        const at = scroller().scrollTop
        if (offsets.at(-1) !== at) offsets.push(at)
        const known = laid ?? { height: 0, y: content }
        if (laying && (known.height !== height || known.y !== content)) layOut()
      })
    } while (performance.now() < until)
  }
  /** `run`, for a move to have begun, then on until the page has stopped. */
  async function rest(ms = 0): Promise<void> {
    const from = drawn
    const stopped = (): boolean => drawn - from >= 9 && drawn - moved >= 5
    await run(Math.max(ms, 150))
    while (!stopped()) await run(8)
  }

  const tell = async (event: string): Promise<void> => {
    await act(async () => {
      for (const listener of [...(listeners[event] ?? [])]) listener()
    })
  }
  async function show(top: number, ms = 0): Promise<void> {
    keyboardTop = top
    await tell('keyboardDidShow')
    await rest(ms)
  }
  async function hide(ms = 400): Promise<void> {
    keyboardTop = undefined
    await tell('keyboardDidHide')
    await run(ms)
  }
  async function focus(id: string, ms = 0): Promise<void> {
    await act(async () => {
      byId(id).focus()
    })
    await rest(ms)
  }
  /** What React was given for `from`, or above it below `until`, as `name`. */
  const propOf = (
    from: HTMLElement,
    name: string,
    until?: unknown
  ): unknown => {
    const node = from as unknown as Record<string, any>
    const key = Object.keys(node).find(k => k.startsWith('__reactFiber$'))!
    let fiber = node[key]
    while (fiber != null) {
      if (fiber.stateNode === until) return undefined
      if (fiber.memoizedProps?.[name] != null) return fiber.memoizedProps[name]
      fiber = fiber.return
    }
    return undefined
  }
  /** The same for the column. */
  const columnProp = (name: string): unknown =>
    propOf(columnNode(), name, scroller())
  /** A tap `y` points down `target`, which focuses it if it has no focus. */
  async function tap(target: string | HTMLElement, y: number): Promise<void> {
    const node = typeof target === 'string' ? byId(target) : target
    await act(async () => {
      ;(columnProp('onTouchEnd') as (event: object) => void)({
        target: node,
        nativeEvent: { locationY: y }
      })
      if (document.activeElement !== node) node.focus()
    })
    await rest()
  }
  /** Gives a field `by` more height, and the page with it. */
  async function grow(id: string, by: number, ms = 0): Promise<void> {
    fields[id] = { ...fields[id], h: fields[id].h + by }
    content += by
    await rest(ms)
  }
  /** Where a field's foot is in the window. */
  const foot = (id: string): number =>
    fields[id].y + fields[id].h - scroller().scrollTop
  const strictlyBetween = (all: number[], a: number, b: number): number[] =>
    all.filter(one => one > Math.min(a, b) && one < Math.max(a, b))
  /** Forgets what was seen so far. */
  const forget = (): void => {
    heights = heights.slice(-1)
    fades = fades.slice(-1)
    offsets = offsets.slice(-1)
    sent = sent.slice(-1)
    clamps = 0
    asked = []
  }

  describe('with motion', function () {
    // U1
    it('opens room for what the keyboard covers, and scrolls the field once it is laid out', async () => {
      await mount({ low: { y: 700, h: 48 } })
      laying = false
      await focus('low')
      expect(heights).deep.equals([0])
      await show(500)
      // The height is there, in one step, and nothing has scrolled yet.
      expect(heights).deep.equals([0, 300])
      expect(asked).deep.equals([])
      await act(async () => {
        layOut()
      })
      await rest()
      expect(asked).deep.equals([296])
      expect(foot('low')).equals(500 - GAP)
      laying = true
      await run(700)
      expect(asked).length(1)
    })

    // U2
    it('scrolls nothing for a field clear by more than its space, and does for one short of it', async () => {
      await mount({ clear: { y: 380, h: 48 }, close: { y: 430, h: 48 } })
      await focus('clear')
      await show(500)
      expect(roomHeight()).equals(300)
      expect(asked).deep.equals([])
      // 478 of 500: clear itself, its 3 rem not.
      await focus('close')
      expect(asked).deep.equals([26])
      expect(foot('close')).equals(500 - GAP)
    })

    // U3
    it('scrolls a second field at once with the keyboard already up', async () => {
      await mount({ first: { y: 300, h: 48 }, second: { y: 700, h: 48 } })
      await focus('first')
      await show(500)
      forget()
      await focus('second')
      expect(asked).deep.equals([296])
      expect(heights).deep.equals([300])
    })

    // U4
    it('grows at once for a taller keyboard and reveals again', async () => {
      await mount({ low: { y: 700, h: 48 } })
      await focus('low')
      await show(500)
      forget()
      await show(400)
      expect(heights).deep.equals([300, 400])
      expect(asked).deep.equals([396])
    })

    it('brings a page past its new end down in motion for a shorter keyboard, scrolling nothing', async () => {
      content = 1000
      await mount({ low: { y: 900, h: 48 } })
      await focus('low')
      await show(400)
      expect(scroller().scrollTop).equals(596)
      forget()
      await show(600, 320)
      expect(strictlyBetween(heights, 400, 200)).length.greaterThan(1)
      expect(roomHeight()).equals(200)
      expect(strictlyBetween(offsets, 596, 400)).length.greaterThan(1)
      expect(scroller().scrollTop).equals(400)
      expect(asked).deep.equals([])
    })

    it('cuts the room at once for a shorter keyboard under a page not past its end', async () => {
      await mount({ low: { y: 700, h: 48 } })
      await focus('low')
      await show(400)
      forget()
      await show(600, 200)
      expect(heights).deep.equals([400, 200])
      expect(offsets).length(1)
      expect(asked).deep.equals([])
    })

    // U5
    it('closes from the part in view, in motion, with one render, and opens again for a focus on the way', async () => {
      content = 1000
      await mount({ low: { y: 900, h: 48 } })
      await focus('low')
      await show(500)
      // Its foot 3 rem over the keyboard, of an end at 500.
      expect(scroller().scrollTop).equals(496)
      forget()
      commits = 0
      await hide()
      // 496 + 800 - 1000 of the room's 300 is in view.
      expect(Math.max(...heights.slice(1))).lessThanOrEqual(296)
      expect(strictlyBetween(heights, 0, 296)).length.greaterThan(1)
      expect(roomHeight()).equals(0)
      expect(scroller().scrollTop).equals(200)
      // The phone puts the page at its end with each height, in motion.
      expect(clamps).greaterThan(1)
      expect(strictlyBetween(offsets, 200, 496)).length.greaterThan(1)
      expect(commits).equals(1)
      expect(
        (room() as unknown as { __reactLayoutHandler?: unknown })
          .__reactLayoutHandler
      ).equals(undefined)
      expect(asked).deep.equals([])

      await show(500)
      await hide(90)
      expect(strictlyBetween([roomHeight()], 0, 296)).length(1)
      await show(500)
      expect(roomHeight()).equals(300)
      await run(300)
      expect(roomHeight()).equals(300)
      expect(foot('low')).equals(500 - GAP)
    })

    it('opens again for a keyboard that comes back as the room closes, before a render', async () => {
      content = 1000
      await mount({ low: { y: 900, h: 48 } })
      await focus('low')
      await show(500)
      laying = false
      await hide()
      forget()
      await act(async () => {
        // The closing room's last layout, and the keyboard with it.
        layOut(0)
        keyboardTop = 500
        for (const listener of [...listeners.keyboardDidShow]) listener()
        await wait(40)
      })
      laying = true
      await rest(500)
      expect(roomHeight()).equals(300)
      expect(foot('low')).equals(500 - GAP)
    })

    // U6
    it('leaves the page for a field outside it, in a modal in it, or no longer focused', async () => {
      fields = {
        outside: { y: 700, h: 48 },
        dialog: { y: 700, h: 48 },
        page: { y: 700, h: 48 }
      }
      await draw(
        <View>
          <TextInput testID="outside" />
          <Screen>
            <View testID="modal">
              <TextInput testID="dialog" />
            </View>
            <TextInput testID="page" />
          </Screen>
        </View>
      )
      Object.defineProperty(byId('modal'), 'nodeName', {
        value: 'RN:ModalHostView'
      })
      await focus('outside')
      await show(500)
      await hide()
      await focus('dialog')
      await show(500)
      await hide()
      await focus('page')
      await act(async () => {
        byId('page').blur()
      })
      await show(500)
      expect(heights).deep.equals([0])
      expect(asked).deep.equals([])
    })

    // U7
    it('makes no room for a keyboard that covers none of the page', async () => {
      // Clear of the tab bar too, for which it would be scrolled.
      await mount({ low: { y: 600, h: 48 } })
      await focus('low')
      await show(VIEWPORT)
      await show(VIEWPORT + 40)
      expect(heights).deep.equals([0])
      expect(asked).deep.equals([])
    })

    // U8
    it('eases the whole room under a short centred card', async () => {
      column = 300
      content = VIEWPORT
      await mount({ code: { y: 400, h: 48 } }, { centreContent: true })
      await focus('code')
      await show(500, 120)
      const early = asked.length
      await run(250)
      expect(strictlyBetween(heights, 0, 300)).length.greaterThan(2)
      expect(roomHeight()).equals(300)
      // Revealed at the full height, not on the way.
      expect(early).equals(0)
      forget()
      // A taller keyboard and a shorter one both take their time.
      await show(420, 320)
      expect(strictlyBetween(heights, 300, 380)).length.greaterThan(1)
      forget()
      await show(560, 320)
      expect(strictlyBetween(heights, 380, 240)).length.greaterThan(1)
      expect(roomHeight()).equals(240)
    })

    it('eases only what moves a taller centred card, and the rest at once', async () => {
      // 128 of free space over and under it.
      column = VIEWPORT - HEADER - 128
      content = VIEWPORT
      await mount({ code: { y: 700, h: 48 } }, { centreContent: true })
      await focus('code')
      await show(500, 320)
      const eased = strictlyBetween(heights, 0, 128)
      expect(eased).length.greaterThan(2)
      expect(strictlyBetween(heights, 128, 300)).deep.equals([])
      expect(heights.at(-1)).equals(300)
      expect(asked).length(1)
    })

    it('makes the whole room at once under a centred card with no space to give', async () => {
      column = 900
      content = 972
      await mount({ code: { y: 700, h: 48 } }, { centreContent: true })
      await focus('code')
      await show(500)
      expect(heights).deep.equals([0, 300])
      expect(asked).length(1)
    })

    // U9
    it('adds nothing to a page on iOS or the web', async () => {
      for (const os of ['ios', 'web'] as const) {
        Platform.OS = os
        const ref = React.createRef<React.ComponentRef<typeof ScrollView>>()
        const before = Object.values(listeners).flat().length
        await mount({ low: { y: 700, h: 48 } }, { scrollRef: ref })
        expect(room(), os).equals(null)
        expect(ref.current, os).equals(scroller())
        for (const name of [
          'onFocus',
          'onTouchEnd',
          'needsOffscreenAlphaCompositing'
        ])
          expect(columnProp(name), `${os} ${name}`).equals(undefined)
        await focus('low')
        await show(500)
        expect(asked, os).deep.equals([])
        expect(Object.values(listeners).flat().length, os).equals(before)
        await act(async () => root?.unmount())
        root = undefined
        keyboardTop = undefined
      }
    })

    // U10
    it('sets and lets go of the caller’s own ref, with and without a paged list', async () => {
      for (const pagedList of [false, true]) {
        const ref = React.createRef<React.ComponentRef<typeof ScrollView>>()
        await mount({ low: { y: 700, h: 48 } }, { scrollRef: ref, pagedList })
        expect(ref.current).equals(scroller())
        await act(async () => root?.unmount())
        root = undefined
        expect(ref.current).equals(null)

        const seen: unknown[] = []
        await mount(
          { low: { y: 700, h: 48 } },
          {
            pagedList,
            scrollRef: node => {
              seen.push(node)
              return () => {
                seen.push('released')
              }
            }
          }
        )
        expect(seen).deep.equals([scroller()])
        await focus('low')
        await show(500)
        expect(asked).length(1)
        asked = []
        await act(async () => root?.unmount())
        root = undefined
        expect(seen.at(-1)).equals('released')
        keyboardTop = undefined
      }
    })

    it('hears a plain callback ref’s null, and lets go of a page sliding out', async () => {
      const seen: unknown[] = []
      const ref = (node: unknown): void => {
        seen.push(node)
      }
      const next = React.createRef<React.ComponentRef<typeof ScrollView>>()
      // A plain view: the web's scroll view does not hear a ref change hands.
      const Page = (props: {
        node: ScreenProps['scrollRef']
      }): React.ReactElement => {
        const { scrollRef } = usePageKeyboard(useActiveRef(props.node))
        return <View ref={scrollRef} />
      }
      const pages = (page: string, index: number): React.ReactElement => (
        <TabPages page={page} index={index} fill>
          <Page key={page} node={page === 'one' ? ref : next} />
        </TabPages>
      )
      await draw(pages('one', 0))
      expect(seen).length(1)
      expect(seen[0]).not.equals(null)
      await draw(pages('two', 1))
      // The arriving page is drawn first.
      for (let turn = 0; turn < 50 && seen.at(-1) != null; turn++) await run(20)
      expect(seen.at(-1)).equals(null)
      expect(next.current).not.equals(null)
    })

    // U11
    it('stops listening as it unmounts', async () => {
      await mount({ low: { y: 700, h: 48 } })
      expect(Object.values(listeners).flat()).length(2)
      await focus('low')
      await show(500)
      await act(async () => root?.unmount())
      root = undefined
      expect(Object.values(listeners).flat()).length(0)
    })

    // U12
    it('renders the room for a keyboard, and nothing of the page', async () => {
      await mount({ low: { y: 700, h: 48 } })
      const before = childRenders
      await focus('low')
      await show(500)
      await hide()
      expect(childRenders).equals(before)
    })

    // U13
    it('reveals a field again as it grows by a line, once for each', async () => {
      await mount({ note: { y: 600, h: 96 } }, {}, ['note'])
      await focus('note')
      await show(500)
      forget()
      for (let line = 1; line <= 3; line++) {
        await grow('note', LINE)
        expect(asked).length(line)
        expect(foot('note')).equals(500 - GAP)
      }
      // The page gets longer below the field: its own height is as it was.
      content += 100
      await run(60)
      expect(asked).length(3)
    })

    it('keeps a field in place as what is above it grows, but not on a page taken away from it', async () => {
      const push = async (by: number): Promise<void> => {
        fields.low = { ...fields.low, y: fields.low.y + by }
        content += by
        await rest()
      }
      await mount({ low: { y: 700, h: 48 } })
      await focus('low')
      await show(500)
      forget()
      await push(60)
      expect(asked).deep.equals([356])
      expect(foot('low')).equals(500 - GAP)
      await push(-60)
      // Clear still, higher up.
      expect(asked).deep.equals([356])
      await act(async () => {
        scrollTo(0)
      })
      forget()
      await push(60)
      expect(asked).deep.equals([])
      expect(scroller().scrollTop).equals(0)
    })

    /** What is above the field grows by `by` at each of `times` layouts. */
    const growAbove = async (by: number, times: number): Promise<void> => {
      for (let time = 0; time < times; time++) {
        fields.low = { ...fields.low, y: fields.low.y + by }
        content += by
        await run(16)
      }
    }

    it('keeps a field in place at each frame as what is above it eases taller', async () => {
      await mount({ low: { y: 700, h: 48 } })
      await focus('low')
      await show(500)
      // Each layout is followed by one step, however long a frame takes here:
      // an easing begun for each would pass places in between.
      for (let time = 0; time < 5; time++) {
        const from = scroller().scrollTop
        forget()
        await growAbove(10, 1)
        for (let turn = 0; turn < 400 && foot('low') !== 500 - GAP; turn++)
          await run(4)
        expect(foot('low')).equals(500 - GAP)
        expect(strictlyBetween(offsets, from, from + 10)).deep.equals([])
      }
      // And with a layout at each frame, whatever is on its way.
      forget()
      await growAbove(10, 20)
      await rest()
      expect(foot('low')).equals(500 - GAP)
      expect(offsets).deep.equals([...offsets].sort((a, b) => a - b))
      // By less than half a point at a time, as an easing ends: four in all, of
      // which the sums let one stand, and the last layout and a cut half each.
      await growAbove(0.4, 10)
      await rest()
      expect(foot('low')).lessThan(500 - GAP + 3)
      // Taken away from the field, the page is left there as it goes on.
      await act(async () => {
        ;(columnProp('onTouchStart') as () => void)()
      })
      for (const y of [300, 150, 0]) {
        await act(async () => {
          scrollTo(y)
        })
        await growAbove(10, 1)
      }
      await growAbove(10, 5)
      await rest()
      expect(scroller().scrollTop).equals(0)
    })

    it('takes a rise on its way on to where the field has been moved, without a jump', async () => {
      await mount({ low: { y: 1200, h: 48 } })
      await focus('low')
      keyboardTop = 500
      await tell('keyboardDidShow')
      for (let turn = 0; turn < 60 && scroller().scrollTop < 40; turn++)
        await run(4)
      forget()
      await growAbove(5, 2)
      await rest()
      expect(foot('low')).closeTo(500 - GAP, 1)
      expect(offsets).deep.equals([...offsets].sort((a, b) => a - b))
      expect(
        strictlyBetween(offsets, offsets[0], offsets.at(-1)!)
      ).length.greaterThan(3)
    })

    // U14
    it('reveals though the phone lays the room out half a point short', async () => {
      await mount({ low: { y: 700, h: 48 } })
      laying = false
      await focus('low')
      await show(500)
      await act(async () => {
        layOut(299.5)
      })
      await rest()
      expect(asked).length(1)
      // `onLayout` was there for every height the room was given.
      expect(unheard).equals(0)
    })

    it('reveals though no layout ever comes', async () => {
      await mount({ low: { y: 700, h: 48 } })
      laying = false
      await focus('low')
      await show(500, 300)
      expect(asked).deep.equals([])
      await run(400)
      expect(asked).length(1)
    })

    it('reveals at once after a hide and a show with no layout between, and for each focus after', async () => {
      await mount({
        low: { y: 700, h: 48 },
        next: { y: 900, h: 48 },
        last: { y: 1100, h: 48 }
      })
      await focus('low')
      await show(500)
      await act(async () => {
        scrollTo(0)
      })
      forget()
      await act(async () => {
        keyboardTop = undefined
        for (const listener of [...listeners.keyboardDidHide]) listener()
        keyboardTop = 500
        for (const listener of [...listeners.keyboardDidShow]) listener()
        await wait(40)
      })
      expect(roomHeight()).equals(300)
      await rest()
      expect(foot('low')).equals(500 - GAP)
      await focus('next')
      expect(foot('next')).equals(500 - GAP)
      // A layout that was on its way all the same, and the one after it.
      await act(async () => {
        scrollTo(0)
        layOut(0)
        layOut(300)
      })
      await rest()
      expect(foot('next')).equals(500 - GAP)
    })

    it('waits for a layout that never comes only once', async () => {
      await mount({ low: { y: 700, h: 48 }, next: { y: 900, h: 48 } })
      laying = false
      await focus('low')
      await show(500, 700)
      expect(foot('low')).equals(500 - GAP)
      await focus('next')
      expect(foot('next')).equals(500 - GAP)
    })

    // U18
    it('cuts a closing room from where the page is as the worklet runs', async () => {
      content = 1000
      await mount({ low: { y: 900, h: 48 } })
      await focus('low')
      await show(500)
      forget()
      keyboardTop = undefined
      await act(async () => {
        for (const listener of listeners.keyboardDidHide) listener()
        // The drag that dismissed the keyboard goes on.
        scrollTo(300)
      })
      await run(400)
      // 300 + 800 - 1000: a third of the room is in view.
      expect(Math.max(...heights.slice(1))).lessThanOrEqual(100)
      expect(roomHeight()).equals(0)
    })

    it('tells a pinned head of the room, and of its closing until it has settled', async () => {
      const shared = <T,>(value: T): { value: T } => ({ value })
      const leads: Array<number | undefined> = []
      const told = {
        held: shared(0),
        shrinking: shared(false),
        pinned: shared(60),
        lead: {
          get value() {
            return leads.at(-1)
          },
          set value(next: number | undefined) {
            leads.push(next)
          }
        }
      }
      content = 1000
      await mount(
        { low: { y: 900, h: 48 } },
        { keyboardRoom: told as unknown as KeyboardRoom }
      )
      await focus('low')
      await show(500)
      expect(told.held.value).equals(300)
      expect(told.shrinking.value).equals(false)
      // Each place of the rise, up to its last, and none once it is there.
      const rise = leads.filter(at => at != null)
      expect(rise).length.greaterThan(2)
      expect(rise).deep.equals([...rise].sort((a, b) => a - b))
      expect(rise.at(-1)).equals(496)
      for (const at of offsets.slice(1)) expect(rise).includes(at)
      expect(told.lead.value).equals(undefined)
      leads.length = 0
      forget()
      await hide(100)
      expect(told.shrinking.value).equals(true)
      expect(told.held.value).equals(300)
      await run(400)
      expect(told.shrinking.value).equals(false)
      expect(told.held.value).equals(0)
      // Each place on the way, and none once there: the page's end with the
      // room at the height it was drawn at, where the phone alone puts it.
      const places = leads.filter(at => at != null)
      expect(places).length.greaterThan(1)
      expect(places).deep.equals([...places].sort((a, b) => b - a))
      const drawn = heights.filter(height => height > 0 && height < 290)
      expect(drawn).length.greaterThan(1)
      for (const height of drawn) {
        const end = content + height - VIEWPORT
        expect(places.some(at => Math.abs(at - end) < 0.5)).equals(true)
      }
      expect(clamps).greaterThan(1)
      expect(told.lead.value).equals(undefined)
      // A room whose last layout never comes is let go all the same.
      await show(500)
      laying = false
      await hide(400)
      expect(told.shrinking.value).equals(true)
      await run(800)
      expect(told.shrinking.value).equals(false)
      expect(told.held.value).equals(0)
    })

    it('tells a head two pages share nothing of the one sliding out', async () => {
      const shared = <T,>(value: T): { value: T } => ({ value })
      const told = {
        held: shared(0),
        shrinking: shared(false),
        pinned: shared(60),
        lead: shared<number | undefined>(undefined)
      }
      content = 1000
      fields = { low: { y: 900, h: 48 } }
      const pages = (page: string, index: number): React.ReactElement => (
        <TabPages page={page} index={index} fill>
          <Screen key={page} keyboardRoom={told as unknown as KeyboardRoom}>
            {page === 'one' ? <TextInput testID="low" /> : <Child />}
          </Screen>
        </TabPages>
      )
      await draw(pages('one', 0))
      await focus('low')
      await show(500)
      expect(told.held.value).equals(300)
      // Its room is closing as the next page comes.
      await hide(40)
      expect(told.shrinking.value).equals(true)
      const seen = new Set<unknown>()
      await draw(pages('two', 1))
      for (let turn = 0; turn < 20; turn++) {
        seen.add(told.held.value)
        seen.add(told.shrinking.value)
        seen.add(told.lead.value)
        await run(8)
      }
      expect([...seen]).deep.equals([0, false, undefined])
    })

    it('tells it nothing of a move on its way on the one sliding out', async () => {
      const told = {
        held: { value: 0 },
        shrinking: { value: false },
        pinned: { value: 0 },
        lead: { value: undefined as number | undefined }
      }
      fields = { button: { y: 1500, h: 48 } }
      const pages = (page: string, index: number): React.ReactElement => (
        <TabPages page={page} index={index} fill>
          <Screen key={page} keyboardRoom={told as unknown as KeyboardRoom}>
            {page === 'one' ? <View testID="button" /> : <Child />}
          </Screen>
        </TabPages>
      )
      await draw(pages('one', 0))
      await act(async () => {
        ;(columnProp('onFocus') as (event: object) => void)({
          target: byId('button')
        })
      })
      for (let turn = 0; turn < 200 && told.lead.value == null; turn++)
        await run(4)
      expect(told.lead.value).not.equals(undefined)
      const seen = new Set<unknown>()
      await draw(pages('two', 1))
      for (let turn = 0; turn < 20; turn++) {
        seen.add(told.lead.value)
        await run(8)
      }
      expect([...seen]).deep.equals([undefined])
    })

    it('closes the room in whole pixels, as Android lays it out', async () => {
      // eslint-disable-next-line @typescript-eslint/unbound-method -- Restored below.
      const ratio = PixelRatio.get
      PixelRatio.get = () => 2.5
      try {
        content = 1000
        await mount({ low: { y: 900, h: 48 } })
        await focus('low')
        await show(500)
        forget()
        await hide()
        const drawn = heights.filter(height => height > 0 && height < 300)
        expect(drawn).length.greaterThan(1)
        for (const height of drawn)
          expect(Math.abs(height * 2.5 - Math.round(height * 2.5))).lessThan(
            0.01
          )
        expect(roomHeight()).equals(0)
      } finally {
        PixelRatio.get = ratio
      }
    })

    it('draws the page again with each scroll under a pinned head, and only with the room open', async () => {
      const shared = <T,>(value: T): { value: T } => ({ value })
      const told = {
        held: shared(0),
        shrinking: shared(false),
        pinned: shared(60),
        lead: shared(undefined)
      }
      const seen: string[] = []
      const colour = (): string => scroller().style.borderTopColor
      const scrolled = async (y: number): Promise<void> => {
        await act(async () => {
          scrollTo(y)
        })
        await run(40)
        if (seen.at(-1) !== colour()) seen.push(colour())
      }
      await mount(
        { low: { y: 600, h: 48 } },
        { keyboardRoom: told as unknown as KeyboardRoom }
      )
      seen.push(colour())
      await scrolled(20)
      // No room, so nothing moves the head but the finger.
      expect(seen).length(1)
      await focus('low')
      await show(500)
      seen.splice(0, seen.length, colour())
      // The room's height is not sent again with them: that is a layout each.
      // What the room was ever sent is kept on its node, by name.
      const node = room() as unknown as {
        previousStyle: { height?: number; borderTopColor?: string }
      }
      expect(node.previousStyle.height).equals(300)
      delete node.previousStyle.height
      await scrolled(300)
      await scrolled(320)
      await scrolled(340)
      expect(node.previousStyle).has.property('borderTopColor')
      expect(node.previousStyle).not.has.property('height')
      expect(seen).length(4)
      // Never a colour that shows.
      for (const one of seen) expect(one).matches(/, 0\)$/)
      await scrolled(340)
      expect(seen).length(4)
    })

    it('leaves a page without a pinned head as it is', async () => {
      await mount({ low: { y: 600, h: 48 } })
      await focus('low')
      await show(500)
      const before = scroller().style.borderTopColor
      await act(async () => {
        scrollTo(300)
      })
      await run(40)
      expect(scroller().style.borderTopColor).equals(before)
    })
  })

  describe('what Android’s own scroll to a focus did', function () {
    const follows = (): unknown =>
      (scroller().style as unknown as { scrollsChildToFocus?: boolean })
        .scrollsChildToFocus
    /** Below the bar with no keyboard: the page's foot less its bottom. */
    const barTop = (): number =>
      VIEWPORT - parseFloat(getComputedStyle(columnChild()).paddingBottom)
    const columnChild = (): HTMLElement =>
      columnNode().firstElementChild as HTMLElement
    const touch = async (): Promise<void> => {
      await act(async () => {
        ;(columnProp('onTouchStart') as () => void)()
      })
      await run(20)
    }

    // U21
    it('rises one way from where the page is, in motion, each place its own', async () => {
      await mount({ low: { y: 900, h: 48 } })
      await act(async () => {
        scrollTo(200)
      })
      await run(8)
      forget()
      await focus('low')
      await show(500)
      expect(offsets[0]).equals(200)
      expect(offsets.at(-1)).equals(496)
      expect(offsets).deep.equals([...offsets].sort((a, b) => a - b))
      expect(strictlyBetween(offsets, 200, 496)).length.greaterThan(2)
      // On a page with no head to send them.
      expect(sent).length.greaterThan(3)
      // Put back by hand and asked for the very same place, it goes again.
      await hide()
      await act(async () => {
        scrollTo(200)
      })
      await focus('low')
      await show(500)
      expect(scroller().scrollTop).equals(496)
    })

    /** What the scroll view was given for a drag's start. */
    const dragStart = (): (() => void) => {
      const node = scroller() as unknown as Record<string, any>
      const key = Object.keys(node).find(k => k.startsWith('__reactFiber$'))!
      let fiber = node[key]
      while (fiber.memoizedProps?.onScrollBeginDrag == null)
        fiber = fiber.return
      return fiber.memoizedProps.onScrollBeginDrag
    }
    for (const [where, start] of [
      ['on its way', () => columnProp('onTouchStart')],
      ['beside its column', dragStart]
    ] as const)
      it(`lets go of a page a finger takes ${where}`, async () => {
        await mount({ low: { y: 1200, h: 48 } })
        await focus('low')
        keyboardTop = 500
        await tell('keyboardDidShow')
        for (let turn = 0; turn < 60 && scroller().scrollTop < 40; turn++)
          await run(4)
        await act(async () => {
          ;(start() as () => void)()
        })
        await act(async () => {
          scrollTo(20)
        })
        await run(400)
        expect(scroller().scrollTop).equals(20)
      })

    it('goes on from where Android puts the page on its way', async () => {
      await mount({ low: { y: 1200, h: 48 } })
      await focus('low')
      keyboardTop = 500
      await tell('keyboardDidShow')
      for (let turn = 0; turn < 60 && scroller().scrollTop < 40; turn++)
        await run(4)
      // As it does for a cursor that a cleared field took out of the window.
      await act(async () => {
        scrollTo(20)
      })
      forget()
      await rest()
      expect(foot('low')).equals(500 - GAP)
      expect(strictlyBetween(offsets, 20, 796)).length.greaterThan(2)
    })

    it('ends Android’s own easing of the page to a cursor, and is seen on its way', async () => {
      await mount({ low: { y: 1200, h: 48 } })
      await focus('low')
      // Until a command ends it, each frame puts the page where it has got to.
      const page = scroller()
      const command = page.scrollTo.bind(page)
      const from = performance.now()
      let easing = true
      page.scrollTo = ((...to: Parameters<typeof command>) => {
        easing = false
        command(...to)
      }) as typeof page.scrollTo
      const ease = (): void => {
        const past = performance.now() - from
        if (!easing || past > 600) return
        scrollTo(20 + past / 30)
        requestAnimationFrame(ease)
      }
      requestAnimationFrame(ease)
      forget()
      await show(500)
      expect(easing).equals(false)
      expect(foot('low')).equals(500 - GAP)
      expect(strictlyBetween(offsets, 60, 796)).length.greaterThan(2)
    })

    it('looks at the field again when a shorter keyboard ends a rise', async () => {
      await mount({ low: { y: 1200, h: 48 } })
      await focus('low')
      keyboardTop = 400
      await tell('keyboardDidShow')
      for (let turn = 0; turn < 60 && scroller().scrollTop < 40; turn++)
        await run(4)
      // Shorter by little, so the rise is still short of its new end when it is
      // ended, though the machine stalls for 100 ms on its way.
      await show(420, 500)
      expect(foot('low')).equals(420 - GAP)
      expect(offsets).deep.equals([...offsets].sort((a, b) => a - b))
    })

    // U22
    it('reveals a field no keyboard comes for, below the bar or behind the header, and then leaves the cursor to Android', async () => {
      await mount({
        low: { y: 1000, h: 48 },
        high: { y: 100, h: 48 },
        clear: { y: 500, h: 48 }
      })
      expect(follows()).equals(undefined)
      await focus('low', 300)
      expect(asked).deep.equals([])
      await run(400)
      await rest(20)
      expect(foot('low')).closeTo(barTop(), 1)
      expect(strictlyBetween(offsets, 0, offsets.at(-1)!)).length.greaterThan(2)
      expect(follows()).equals(true)
      forget()
      await focus('high', 700)
      expect(fields.high.y - scroller().scrollTop).equals(HEADER)
      forget()
      await focus('clear', 700)
      expect(asked).deep.equals([])
      // A finger on the page ends it, before what it touches takes focus.
      await touch()
      expect(follows()).equals(false)
    })

    it('reveals it too under a keyboard that covers nothing, and from under the pinned pills', async () => {
      await mount(
        { high: { y: 500, h: 48 } },
        {
          keyboardRoom: {
            held: { value: 0 },
            shrinking: { value: false },
            pinned: { value: 60 },
            lead: { value: undefined }
          } as unknown as KeyboardRoom
        }
      )
      await act(async () => {
        scrollTo(400)
      })
      keyboardTop = VIEWPORT
      await focus('high')
      expect(fields.high.y - scroller().scrollTop).equals(HEADER + 60)
      expect(roomHeight()).equals(0)
    })

    it('reveals it for a keyboard that comes after the focus and covers nothing', async () => {
      await mount({ low: { y: 1000, h: 48 } })
      await focus('low')
      expect(asked).deep.equals([])
      await show(VIEWPORT)
      expect(foot('low')).closeTo(barTop(), 1)
      expect(roomHeight()).equals(0)
      expect(follows()).equals(true)
    })

    it('takes the page back from Android for a keyboard that comes late', async () => {
      await mount({ low: { y: 1000, h: 48 }, next: { y: 1200, h: 48 } })
      await focus('low', 800)
      expect(follows()).equals(true)
      await show(500)
      expect(foot('low')).equals(500 - GAP)
      expect(follows()).equals(false)
      // By the keyboard's own Next: no touch on the page.
      await focus('next')
      expect(foot('next')).equals(500 - GAP)
      expect(follows()).equals(false)
    })

    it('leaves a field to the keyboard that comes for it, and drops one left before', async () => {
      await mount({ low: { y: 700, h: 48 }, far: { y: 1500, h: 48 } })
      await focus('low')
      await show(500)
      await run(700)
      expect(asked).deep.equals([296])
      expect(follows()).not.equals(true)
      await hide()
      // Still in the field: a hardware keyboard may go on typing.
      expect(follows()).equals(true)
      forget()
      await focus('far')
      await act(async () => {
        byId('far').blur()
      })
      await run(700)
      expect(asked).deep.equals([])
    })

    // U23
    it('reveals a button a key takes the focus to, in the page only', async () => {
      fields = {
        button: { y: 1300, h: 48 },
        tall: { y: 1000, h: 900 },
        outside: { y: 1300, h: 48 }
      }
      await draw(
        <View>
          <View testID="outside" />
          <Screen>
            <View testID="button" />
            <View testID="tall" />
          </Screen>
        </View>
      )
      const take = async (target: unknown): Promise<void> => {
        await act(async () => {
          ;(columnProp('onFocus') as (event: object) => void)({ target })
        })
        await rest(60)
      }
      await take(byId('outside'))
      await take({})
      expect(asked).deep.equals([])
      await take(byId('button'))
      expect(foot('button')).closeTo(barTop(), 1)
      expect(follows()).equals(true)
      await act(async () => {
        scrollTo(0)
      })
      // One taller than the window: where it begins.
      await take(byId('tall'))
      expect(fields.tall.y - scroller().scrollTop).within(
        HEADER,
        barTop() - LINE
      )
    })

    /** A key takes the focus to the button `id`, from whatever has it. */
    const takeButton = async (id: string): Promise<void> => {
      await act(async () => {
        ;(document.activeElement as HTMLElement).blur()
        ;(columnProp('onFocus') as (event: object) => void)({
          target: byId(id)
        })
      })
      await rest(60)
    }

    /** A pill laid out at 300, in a band that pins at 228. */
    const inBand = (band: string): void => {
      fields = { pill: { y: 300, h: 40, band } }
    }
    /** The page is scrolled past the pin, and on with no render between. */
    const leavesPinned = async (band: string): Promise<void> => {
      await act(async () => {
        scrollTo(400)
      })
      await run(100)
      const rendered = commits
      await act(async () => {
        scrollTo(1100)
      })
      await run(100)
      expect(commits).equals(rendered)
      // The phone draws the pill under the header, and measures it far above.
      expect(300 + shift(band) - scroller().scrollTop).equals(HEADER)
      expect(byId('pill').getBoundingClientRect().top).lessThan(0)
      forget()
      await takeButton('pill')
      expect(asked).deep.equals([])
      expect(scroller().scrollTop).equals(1100)
      // Under the keyboard, and not yet pinned, it comes up as any other.
      await act(async () => {
        scrollTo(0)
      })
      await run(100)
      forget()
      keyboardTop = 320
      await takeButton('pill')
      expect(asked).deep.equals([20])
    }

    it('leaves the page for a pill the head keeps pinned, wherever the phone measures it', async () => {
      inBand('pill-band')
      let head!: PinnedHead
      function Headed(): React.ReactElement {
        head = usePinnedHead({
          headerHeight: HEADER,
          ready: true,
          tab: 'info',
          anchorOnRow: false,
          tail: 0,
          onScroll: () => undefined
        })
        return (
          <Screen {...head.screen}>
            <PillBand part={head.pillBand}>
              <View testID="pill" />
            </PillBand>
          </Screen>
        )
      }
      await draw(<Headed />)
      const layout = (y: number, height: number): LayoutChangeEvent =>
        ({
          nativeEvent: { layout: { x: 0, y, width: 400, height } }
        }) as unknown as LayoutChangeEvent
      await act(async () => {
        head.screen.onLayout!(layout(0, VIEWPORT))
        head.pillBand.handleLayout!(layout(300 - HEADER, 40))
        head.content.handleLayout!(layout(340 - HEADER, 1660))
      })
      // The first tab lands, through the anchor's own retries.
      await run(1200)
      await leavesPinned('pill-band')
    })

    it('leaves the page for a pill in a pinned section, wherever the phone measures it', async () => {
      const band = 'sticky-division-sections'
      inBand(band)
      await draw(
        <StickySectionLayout
          hero={<View />}
          sections={<View testID="pill" />}
          onScroll={() => undefined}
        >
          <Child />
        </StickySectionLayout>
      )
      standIn()
      await act(async () => {
        const sized = propOf(scroller(), 'onContentSizeChange')
        ;(sized as (width: number, height: number) => void)(400, content)
        const laidOut = propOf(byId(band), 'onLayout')
        ;(laidOut as (event: object) => void)({
          nativeEvent: {
            layout: { x: 0, y: 300 - HEADER, width: 400, height: 40 }
          }
        })
      })
      await run(100)
      await leavesPinned(band)
    })

    /** A scroller of its own in the page, `to` down, and what it holds. */
    const drawInner = async (
      to: number,
      children: React.ReactNode
    ): Promise<HTMLElement> => {
      await draw(
        <Screen>
          <View testID="inner">{children}</View>
        </Screen>
      )
      const inner = byId('inner')
      Object.defineProperties(inner, {
        scrollHeight: { configurable: true, value: 3000 },
        clientHeight: { configurable: true, value: 390 }
      })
      inner.scrollTop = to
      return inner
    }

    it('leaves the page for a button that shows in a scroller of its own', async () => {
      fields = { photo: { y: 1300, h: 48 } }
      const inner = await drawInner(900, <View testID="photo" />)
      await takeButton('photo')
      // A fraction of a point under the header's foot.
      inner.scrollTop = 1300 - HEADER + 0.4
      await takeButton('photo')
      expect(asked).deep.equals([])
      expect(scroller().scrollTop).equals(0)
    })

    /**
     * A page 900 down, its card held where a page at `collapse` has it. Tells
     * where the held button is drawn. While `deaf`, the head hears of no
     * scroll, and then of each in turn.
     */
    let deaf = false
    let told: KeyboardRoom
    const drawHeld = async (
      rows: Record<string, Field>,
      collapse = 0
    ): Promise<() => number> => {
      deaf = false
      fields = rows
      const shared = <T,>(value: T): { value: T } => ({ value })
      told = {
        held: shared(0),
        shrinking: shared(false),
        pinned: shared(0),
        lead: shared(undefined)
      } as unknown as KeyboardRoom
      const head = { y: makeMutable(900), collapse: makeMutable(collapse) }
      await draw(
        <Screen keyboardRoom={told}>
          <View
            ref={node => {
              if (node != null) markCard(node, head)
            }}
          >
            <View testID="held" />
          </View>
          <View testID="row" />
        </Screen>
      )
      await act(async () => {
        scrollTo(900)
      })
      await run(60)
      forget()
      let unheard: number[] = []
      scroller().addEventListener('scroll', () => {
        unheard.push(scroller().scrollTop)
        if (deaf) return
        for (const y of unheard) {
          const now = scrolled(
            { y: head.y.value, collapse: head.collapse.value },
            y
          )
          head.y.value = now.y
          head.collapse.value = now.collapse
        }
        unheard = []
      })
      return () => fields.held.y - head.collapse.value
    }
    const below = { y: 900 + VIEWPORT - 20, h: 48 }

    it('leaves the page for a button that a pinned head holds in sight', async () => {
      await drawHeld({ held: { y: 300, h: 48 }, row: below })
      await takeButton('held')
      expect(asked).deep.equals([])
      expect(scroller().scrollTop).equals(900)
    })

    it('goes on to a row for a held button focused on the way there', async () => {
      await drawHeld({ held: { y: 300, h: 48 }, row: below })
      const take = columnProp('onFocus') as (event: object) => void
      await act(async () => {
        take({ target: byId('row') })
      })
      await run(50)
      await act(async () => {
        take({ target: byId('held') })
      })
      await rest(300)
      expect(foot('row')).closeTo(barTop(), 1)
      expect(offsets).deep.equals([...offsets].sort((a, b) => a - b))
    })

    it('brings a held button clear of the bar though the page was on its way back', async () => {
      const top = await drawHeld(
        { held: { y: 600, h: 48 }, row: { y: 700 + HEADER, h: 48 } },
        300
      )
      // 50 under the bar, as the head holds it.
      fields.held.y = 350 + barTop() - 48
      const take = columnProp('onFocus') as (event: object) => void
      await act(async () => {
        take({ target: byId('row') })
      })
      await run(50)
      await act(async () => {
        take({ target: byId('held') })
      })
      await rest(300)
      expect(top() + 48).closeTo(barTop(), 1)
    })

    it('stops a page on its way on where a held button is clear of the header', async () => {
      const top = await drawHeld({
        held: { y: 200, h: 48 },
        row: { y: 900 + 250 + VIEWPORT, h: 48 }
      })
      const take = columnProp('onFocus') as (event: object) => void
      // A late frame could take the button behind the header before its focus:
      // here each is 4 ms of the move, however long it was in coming.
      const frame = globalThis.requestAnimationFrame
      let real = performance.now()
      let slow = real
      globalThis.requestAnimationFrame = callback =>
        frame(now => {
          if (now !== real) slow += 4
          real = now
          callback(slow)
        })
      try {
        await act(async () => {
          take({ target: byId('row') })
        })
        while (scroller().scrollTop < 901) await run(4)
        expect(top()).greaterThan(HEADER)
        await act(async () => {
          take({ target: byId('held') })
        })
        await rest(300)
      } finally {
        globalThis.requestAnimationFrame = frame
      }
      expect(top()).within(HEADER - 1, 200)
      expect(scroller().scrollTop).greaterThan(800)
    })

    it('goes by where the page was sent, and not by what the head has heard of it', async () => {
      const top = await drawHeld({
        held: { y: 200, h: 48 },
        row: { y: 900 + 250 + VIEWPORT, h: 48 }
      })
      const take = columnProp('onFocus') as (event: object) => void
      await act(async () => {
        take({ target: byId('row') })
      })
      while (scroller().scrollTop < 901) await run(4)
      deaf = true
      const heard = 200 - top()
      while (scroller().scrollTop < 900 + heard + 40) await run(4)
      // Behind the header by now, though not as far as the head knows.
      fields.held.y = HEADER + heard + 10
      await act(async () => {
        take({ target: byId('held') })
      })
      await run(60)
      deaf = false
      await rest(300)
      expect(top()).within(HEADER - 1, HEADER + 1)
    })

    it('judges a held button by where a closing room has sent the page', async () => {
      await drawHeld({ held: { y: 500, h: 48 }, row: below }, 200)
      // Its foot is 15 behind the bar as it is drawn.
      fields.held.y = barTop() + 15 - 48 + 200
      // Sent 30 back by the room, which the page has yet to hear of.
      told.lead.value = 870
      await takeButton('held')
      expect(asked).not.deep.equals([])
      expect(scroller().scrollTop).closeTo(870 + 15, 1)
    })

    it('takes a held card on by what its button lacks, and back to its place for one gone up', async () => {
      await drawHeld({ held: { y: VIEWPORT - 20, h: 48 }, row: below })
      await takeButton('held')
      // The card goes up with the page.
      expect(scroller().scrollTop).closeTo(900 + VIEWPORT + 28 - barTop(), 1)
      await act(async () => {
        root!.unmount()
      })
      root = undefined
      await drawHeld({ held: { y: 150, h: 48 }, row: below }, 100)
      await takeButton('held')
      expect(scroller().scrollTop).equals(150 - HEADER)
    })

    // U10
    for (const down of [0, 540, 1140])
      it(`brings a button partly behind the bar just clear of it, in a scroller ${down} down`, async () => {
        fields = { part: { y: 760 + down, h: 48 } }
        await drawInner(down, <View testID="part" />)
        await takeButton('part')
        const { top } = byId('part').getBoundingClientRect()
        expect(top + 48).closeTo(barTop(), 1)
        expect(scroller().scrollTop).closeTo(760 + 48 - barTop(), 1)
      })

    // U11
    it('brings a button behind the header to its foot, in a scroller of its own', async () => {
      fields = { part: { y: 1340, h: 48 } }
      await drawInner(1000, <View testID="part" />)
      await act(async () => {
        scrollTo(300)
      })
      await takeButton('part')
      expect(byId('part').getBoundingClientRect().top).equals(HEADER)
    })

    // U12
    it('counts what a scroller of its own has scrolled since its field took the focus', async () => {
      fields = { note: { y: 700, h: 48 } }
      const inner = await drawInner(0, <TextInput testID="note" />)
      await focus('note')
      await show(500)
      expect(asked).deep.equals([296])
      forget()
      inner.scrollTop = 100
      await grow('note', 24)
      expect(asked, 'clear still, 100 higher').deep.equals([])
      await grow('note', 100)
      expect(asked).deep.equals([320])
      expect(foot('note') - 100).equals(500 - GAP)
    })

    // U13
    for (const nearY of [560, 690])
      for (const gap of [10, 50, 90, 150, 250])
        it(`ends with a control at ${nearY} in view, focused ${gap} ms after one far below`, async () => {
          fields = { near: { y: nearY, h: 48 }, far: { y: 1300, h: 48 } }
          await draw(
            <Screen>
              <View testID="near" />
              <View testID="far" />
            </Screen>
          )
          const take = async (id: string): Promise<void> => {
            await act(async () => {
              ;(columnProp('onFocus') as (event: object) => void)({
                target: byId(id)
              })
            })
          }
          await take('far')
          await run(gap)
          await take('near')
          await rest(400)
          const top = fields.near.y - scroller().scrollTop
          expect(top).within(HEADER - 1, barTop() - 47)
        })

    // U14
    it('starts no second move for a control that will show where the page is going', async () => {
      fields = { near: { y: 1200, h: 48 }, far: { y: 1300, h: 48 } }
      await draw(
        <Screen>
          <View testID="near" />
          <View testID="far" />
        </Screen>
      )
      const take = columnProp('onFocus') as (event: object) => void
      await act(async () => {
        take({ target: byId('far') })
      })
      await run(50)
      await act(async () => {
        take({ target: byId('near') })
      })
      await rest(300)
      expect(foot('far')).closeTo(barTop(), 1)
      expect(offsets).deep.equals([...offsets].sort((a, b) => a - b))
    })

    // U8
    it('leaves the cursor to Android again after a tap in the field in focus', async () => {
      await mount({ clear: { y: 500, h: 48 }, other: { y: 300, h: 48 } })
      await focus('clear', 700)
      expect(follows()).equals(true)
      await touch()
      expect(follows()).equals(false)
      await tap('clear', 10)
      expect(follows()).equals(true)
      // A tap that ends elsewhere, and a touch that never ends, leave it off.
      await touch()
      await act(async () => {
        ;(columnProp('onTouchEnd') as (event: object) => void)({
          target: byId('other'),
          nativeEvent: { locationY: 10 }
        })
      })
      await run(20)
      expect(follows()).equals(false)
    })

    // U9
    it('goes by what the keyboard covers for a tap in the field in focus', async () => {
      await mount({ clear: { y: 200, h: 48 }, note: { y: 100, h: 700 } }, {}, [
        'note'
      ])
      await focus('clear')
      await show(VIEWPORT)
      await touch()
      await tap('clear', 10)
      expect(follows(), 'one that covers nothing').equals(true)
      await show(500)
      await touch()
      await tap('clear', 10)
      expect(follows(), 'a field that fits').equals(false)
      await focus('note')
      await touch()
      await tap('note', 200)
      expect(follows(), 'a field too tall').equals(true)
    })

    it('brings a button above the keyboard that is still up from a field', async () => {
      fields = { low: { y: 300, h: 48 }, button: { y: 600, h: 48 } }
      await draw(
        <Screen>
          <TextInput testID="low" />
          <View testID="button" />
        </Screen>
      )
      await focus('low')
      await show(500)
      expect(asked).deep.equals([])
      await takeButton('button')
      expect(foot('button')).equals(500)
    })

    it('tells the page’s own height, without the room', async () => {
      const sizes: number[] = []
      await mount(
        { low: { y: 700, h: 48 } },
        {
          onContentSizeChange: (_width, height) => {
            sizes.push(height)
          }
        }
      )
      await act(async () => {
        ;(columnProp('onLayout') as (event: object) => void)({
          nativeEvent: { layout: { x: 0, y: 72, width: 400, height: 1928 } }
        })
      })
      await focus('low')
      await show(500)
      expect(sizes).deep.equals([2000])
    })
  })

  describe('a field taller than the space', function () {
    /** The space between the header and the keyboard is 428, 380 less 3 rem. */
    const TOP = 500
    const mountLong = async (
      field: Field,
      props: Partial<ScreenProps> = {}
    ): Promise<void> => {
      content = 3000
      await mount({ note: field }, props, ['note'])
    }
    /** Pills a head keeps pinned under the header, 60 tall. */
    const pills = (): Partial<ScreenProps> => ({
      keyboardRoom: {
        held: { value: 0 },
        shrinking: { value: false },
        pinned: { value: 60 },
        lead: { value: undefined }
      } as unknown as KeyboardRoom
    })

    // U16
    it('leaves a tapped line that is clear, and brings one behind the keyboard above it', async () => {
      await mountLong({ y: 100, h: 700 })
      await tap('note', 200)
      await show(TOP)
      expect(asked).deep.equals([])
      // A line 100 below the keyboard's top.
      await tap('note', 500)
      await act(async () => {
        byId('note').blur()
      })
      await tap('note', 500)
      expect(asked).length(1)
      expect(fields.note.y + 500 + LINE - scroller().scrollTop).equals(
        TOP - GAP
      )
      expect(foot('note')).greaterThan(TOP)
      forget()
      await show(TOP - 100)
      expect(asked).length(1)
      expect(fields.note.y + 500 + LINE - scroller().scrollTop).equals(
        TOP - 100 - GAP
      )
    })

    it('counts the pinned pills in the space, and holds the foot of one focused without a tap', async () => {
      // 360 and its 3 rem fit in 428, and not in 368.
      await mountLong({ y: 300, h: 360 }, pills())
      await tap('note', 100)
      await show(TOP)
      expect(asked).deep.equals([])
      await act(async () => root?.unmount())
      root = undefined
      keyboardTop = undefined
      await mountLong({ y: 300, h: 360 })
      await tap('note', 100)
      await show(TOP)
      expect(foot('note')).equals(TOP - GAP)
      await act(async () => root?.unmount())
      root = undefined
      keyboardTop = undefined
      await mountLong({ y: 100, h: 700 })
      await focus('note')
      await show(TOP)
      expect(foot('note')).equals(TOP - GAP)
    })

    // U24
    it('leaves the page for a clear line of a field taller than the window, and brings a hidden one back', async () => {
      await mountLong({ y: 100, h: 1100 })
      await act(async () => {
        scrollTo(200)
      })
      forget()
      // Its line's top is 6 under the header's foot.
      await tap('note', 12 + LINE * 7 + 20)
      await show(TOP)
      expect(asked).deep.equals([])
      expect(scroller().scrollTop).equals(200)
      await act(async () => {
        byId('note').blur()
      })
      // Behind the header, though its field's foot is far under the keyboard.
      await tap('note', 12 + LINE * 5 + 2)
      expect(asked).length(1)
      const top = fields.note.y + 12 + LINE * 5 - scroller().scrollTop
      expect(top).within(HEADER, TOP - GAP - LINE)
      await act(async () => root?.unmount())
      root = undefined
      keyboardTop = undefined
      // Under the pills, and clear of the header alone.
      await mountLong({ y: 100, h: 1100 }, pills())
      await act(async () => {
        scrollTo(200)
      })
      forget()
      await tap('note', 12 + LINE * 8 + 2)
      await show(TOP)
      expect(asked).length(1)
    })

    it('has Android follow the cursor in it, until the page is touched', async () => {
      const follows = (): unknown =>
        (scroller().style as unknown as { scrollsChildToFocus?: boolean })
          .scrollsChildToFocus
      await mountLong({ y: 100, h: 700 })
      await tap('note', 200)
      await show(TOP)
      expect(follows()).equals(true)
      await act(async () => {
        ;(columnProp('onTouchStart') as () => void)()
      })
      await run(20)
      expect(follows()).equals(false)
    })

    // U25
    it('goes by a line as the phone lays it out at its text size', async () => {
      const tallLine = 36
      const sample = (height: number): void => {
        ;(
          byId('page-keyboard-line') as unknown as {
            __reactLayoutHandler: (event: object) => void
          }
        ).__reactLayoutHandler({
          nativeEvent: { layout: { x: 0, y: 0, width: 10, height } }
        })
      }
      const size = Dimensions.get('window')
      const get = Dimensions.get.bind(Dimensions)
      Dimensions.get = () => ({ ...size, fontScale: 2 })
      try {
        await mountLong({ y: 600, h: 1200 })
        await act(async () => {
          sample(0)
        })
        expect(byId('page-keyboard-line')).not.equals(null)
        await act(async () => {
          sample(2 * tallLine)
        })
        // Measured once, for every page.
        expect(byId('page-keyboard-line')).equals(null)
        await focus('note')
        await show(TOP)
        expect(foot('note')).equals(TOP - GAP)
        forget()
        let deleted = 0
        while (asked.length === 0 && deleted < 20) {
          const top = foot('note') - tallLine - 12
          expect(top, 'the last line shows').greaterThanOrEqual(HEADER - 1)
          await grow('note', -tallLine)
          deleted++
        }
        expect(asked).length(1)
        expect(foot('note')).equals(TOP - GAP)
      } finally {
        Dimensions.get = get
      }
    })

    // U17
    it('moves the held line with each line added, and scrolls only once it reaches the space', async () => {
      await mountLong({ y: 100, h: 700 })
      await tap('note', 280)
      await show(TOP)
      // Its foot at 404 of 452: two lines are clear, the third is not.
      for (const scrolls of [0, 0, 1, 2]) {
        await grow('note', LINE)
        expect(asked, `${fields.note.h} tall`).length(scrolls)
      }
      expect(scroller().scrollTop).equals(2 * LINE)
    })

    it('goes on holding a line tapped while the field still fitted', async () => {
      await mountLong({ y: 100, h: 330 })
      await tap('note', 30)
      await show(TOP)
      expect(asked).deep.equals([])
      for (let line = 0; line < 5; line++) await grow('note', LINE)
      // It outgrew the space with the line it was tapped on in view.
      expect(asked.at(-1) ?? 0).lessThan(60)
      expect(foot('note')).greaterThan(TOP - GAP)
    })

    it('holds the foot of a field first tapped while empty, or cleared and typed full again', async () => {
      await mountLong({ y: 100, h: 96 })
      await tap('note', 5)
      await show(TOP)
      while (fields.note.h < 600) await grow('note', LINE)
      expect(foot('note')).equals(TOP - GAP)
      forget()
      await grow('note', LINE)
      expect(asked).length(1)
      expect(foot('note')).equals(TOP - GAP)

      // Tapped on its second line, cleared, and typed full with no new tap.
      await tap('note', 40)
      await grow('note', 96 - fields.note.h)
      while (fields.note.h < 600) await grow('note', LINE)
      expect(foot('note')).equals(TOP - GAP)
    })

    it('keeps the height it goes by the one a multiline field is drawn at', async () => {
      await draw(
        <Screen>
          <TextField
            label="Notes"
            testID="notes"
            multiline
            value=""
            onChangeText={() => undefined}
          />
        </Screen>
      )
      expect(getComputedStyle(byId('notes')).minHeight).equals(
        `${MULTILINE_MIN_REM * 16}px`
      )
    })

    it('holds a line tapped later, and not a touch outside the field', async () => {
      await mountLong({ y: 100, h: 700 })
      await tap('note', 200)
      await show(TOP)
      await tap('note', 300)
      // 424 + 24 is clear; one more is not.
      await grow('note', LINE)
      expect(asked).deep.equals([])
      await grow('note', LINE)
      expect(asked).length(1)
      forget()
      await act(async () => {
        ;(columnProp('onTouchEnd') as (event: object) => void)({
          target: columnNode(),
          nativeEvent: { locationY: 10 }
        })
      })
      await grow('note', LINE)
      expect(asked).length(1)
    })

    it('holds the line tapped in the field it last had, whose focus is told after the touch', async () => {
      await mountLong({ y: 100, h: 700 })
      await focus('note')
      await show(TOP)
      expect(foot('note')).equals(TOP - GAP)
      await act(async () => {
        byId('note').blur()
      })
      await hide()
      await act(async () => {
        scrollTo(0)
      })
      await run(40)
      forget()
      // A press focuses the field as the touch ends, and the page hears of
      // the focus only after both.
      const late = (event: Event): void => {
        event.stopImmediatePropagation()
      }
      window.addEventListener('focusin', late, true)
      window.addEventListener('focus', late, true)
      try {
        await act(async () => {
          TextInput.State.focusTextInput(byId('note') as never)
        })
      } finally {
        window.removeEventListener('focusin', late, true)
        window.removeEventListener('focus', late, true)
      }
      await tap('note', 40)
      await act(async () => {
        ;(columnProp('onFocus') as () => void)()
      })
      await run(40)
      await show(TOP)
      expect(asked).deep.equals([])
      expect(foot('note')).greaterThan(TOP)
    })

    // U20 (a)
    it('brings a cleared field back under the header, and never to a negative place', async () => {
      for (const props of [{}, pills()]) {
        await mountLong({ y: 600, h: 700 }, props)
        await focus('note')
        await show(TOP)
        expect(foot('note')).equals(TOP - GAP)
        forget()
        await grow('note', 96 - 700)
        expect(asked).length(1)
        expect(foot('note')).equals(TOP - GAP)
        await act(async () => root?.unmount())
        root = undefined
        keyboardTop = undefined
      }
      await mountLong({ y: 100, h: 700 })
      await focus('note')
      await show(TOP)
      forget()
      await grow('note', 96 - 700)
      expect(asked).deep.equals([0])
      expect(scroller().scrollTop).equals(0)
    })

    // U20 (b)
    it('scrolls back once as lines are deleted from the end, by the fit or the line behind the header', async () => {
      for (const tall of [700, 1200]) {
        for (const under of [HEADER, HEADER + 60]) {
          await mountLong({ y: 600, h: tall }, under === HEADER ? {} : pills())
          await focus('note')
          await show(TOP)
          forget()
          let deleted = 0
          while (asked.length === 0 && deleted < 40) {
            await grow('note', -LINE)
            deleted++
          }
          const space = TOP - under - GAP
          const fit = Math.ceil((tall - space) / LINE)
          // Its last line has just gone behind the header, or the pills.
          const behind = Math.ceil((452 - 36 - under + 1) / LINE)
          expect(deleted).equals(Math.min(fit, behind))
          expect(fit < behind).equals(tall === 700 && under === HEADER)
          expect(foot('note')).equals(TOP - GAP)
          await grow('note', -LINE)
          expect(asked).length(1)
          await act(async () => root?.unmount())
          root = undefined
          keyboardTop = undefined
        }
      }
    })

    // U20 (c)
    it('holds the joined line under a field that stays too tall, never leaving the field', async () => {
      await mountLong({ y: 100, h: 900 })
      await focus('note')
      await show(TOP)
      const at = scroller().scrollTop
      // A line whose top is just under the header.
      const line = at + HEADER - fields.note.y + LINE + 4
      await tap('note', line)
      forget()
      await grow('note', -LINE)
      expect(asked).length(1)
      expect(fields.note.y + line - LINE + LINE - scroller().scrollTop).equals(
        TOP - GAP
      )
      expect(foot('note')).greaterThan(TOP)
      forget()
      // More lines than there are above it: the field's first line.
      await tap('note', 100)
      await act(async () => {
        scrollTo(300)
      })
      await grow('note', -300)
      expect(asked).length(1)
      expect(asked[0]).equals(0)
    })

    it('scrolls nothing for a deletion that leaves the top in the space, nor for a drag', async () => {
      await mountLong({ y: 100, h: 900 })
      await tap('note', 200)
      await show(TOP)
      await grow('note', -LINE)
      expect(asked).deep.equals([])
      await act(async () => {
        scrollTo(400)
      })
      await run(60)
      expect(asked).deep.equals([])
      await grow('note', -LINE)
      expect(asked).length(1)
    })
  })

  describe('under a week’s field, a refused time’s message', function () {
    const START = 'week-start-mon'
    const END = 'week-end-mon'
    /** A message on two lines at the phone's largest text size. */
    const TALL = 88
    /** How often the week asked for a scroll of its own. */
    let own: number

    /** A page with a week on it, whose message is `high`. */
    async function week(
      given: Record<string, Field>,
      high: number,
      props: Partial<ScreenProps> = {}
    ): Promise<void> {
      own = 0
      fields = { ...given, message: { y: 0, h: high } }
      await draw(
        <Screen {...props}>
          <WeekScheduleBlocks
            value={[{ weekday: 1, start: '09:00', end: '17:00' }]}
            onChange={() => undefined}
            scrollToKeyboard={() => {
              own++
            }}
          />
        </Screen>
      )
    }
    /** Has the message drawn a gap under `id`. */
    const under = (id: string): void => {
      fields.message = { ...fields.message, y: fields[id].y + fields[id].h + 4 }
    }
    async function type(id: string, text: string): Promise<void> {
      const node = byId(id) as HTMLInputElement
      await act(async () => {
        Object.getOwnPropertyDescriptor(
          window.HTMLInputElement.prototype,
          'value'
        )!.set!.call(node, text)
        node.dispatchEvent(new window.Event('input', { bubbles: true }))
      })
    }
    /** Types a time the week refuses, and presses the return key. */
    async function refuse(id: string, text: string, ms = 0): Promise<void> {
      under(id)
      await type(id, text)
      await act(async () => {
        ;(propOf(byId(id), 'onSubmitEditing') as () => void)()
      })
      expect(byId('week-error')).not.equals(null)
      await rest(ms)
    }

    it('shows in the room its field already has, moving nothing, when it is one line', async () => {
      await week({ [END]: { y: 700, h: 48 } }, 28)
      await focus(END)
      await show(500)
      expect(foot(END)).equals(500 - GAP)
      await refuse(END, '25')
      expect(foot(END)).equals(500 - GAP)
      expect(foot('message')).equals(500 - KEYBOARD_GAP)
      expect(asked).length(1)
      expect(own).equals(0)
    })

    // U12
    for (const down of [900, 0])
      it(`is brought there with its field, and kept there, ${down === 0 ? 'reading no scroll where nothing scrolls around it' : 'in a scroller 900 down'}`, async () => {
        fields = { [END]: { y: 700 + down, h: 48 }, message: { y: 0, h: TALL } }
        await draw(
          <Screen>
            <View testID="inner">
              <WeekScheduleBlocks
                value={[{ weekday: 1, start: '09:00', end: '17:00' }]}
                onChange={() => undefined}
                scrollToKeyboard={() => undefined}
              />
            </View>
          </Screen>
        )
        let reads = 0
        Object.defineProperties(byId('inner'), {
          scrollHeight: { configurable: true, value: down === 0 ? 390 : 3000 },
          clientHeight: { configurable: true, value: 390 },
          scrollTop: {
            configurable: true,
            get: () => {
              reads++
              return down
            }
          }
        })
        await focus(END)
        await show(500)
        expect(foot(END) - down).equals(500 - GAP)
        await refuse(END, '25')
        expect(foot('message') - down).equals(500 - KEYBOARD_GAP)
        // What is above it eases taller: one look for each layout.
        for (let time = 0; time < 5; time++) {
          reads = 0
          fields[END] = { ...fields[END], y: fields[END].y + 10 }
          under(END)
          content += 10
          await rest()
          expect(reads).equals(down === 0 ? 0 : 1)
          expect(foot('message') - down).equals(500 - KEYBOARD_GAP)
        }
      })

    it('is brought above the keyboard with its field each time, and no more once it goes', async () => {
      await week({ [END]: { y: 700, h: 48 } }, TALL)
      await focus(END)
      await show(500)
      await refuse(END, '25')
      expect(foot('message')).equals(500 - KEYBOARD_GAP)
      expect(asked).length(2)
      // The same again, with the page taken away from it.
      await act(async () => {
        scrollTo(900)
      })
      await run(100)
      await refuse(END, '25')
      expect(foot('message')).equals(500 - KEYBOARD_GAP)
      // A taller keyboard, with it and then without.
      await show(450)
      expect(foot('message')).equals(450 - KEYBOARD_GAP)
      await type(END, '5pm')
      await show(300)
      expect(foot(END)).equals(300 - GAP)
      expect(own).equals(0)
    })

    it('comes up with its field when it stands before the keyboard does', async () => {
      await week({ [END]: { y: 700, h: 48 } }, TALL)
      await focus(END)
      await refuse(END, '25')
      expect(asked).deep.equals([])
      await show(500)
      expect(foot('message')).equals(500 - KEYBOARD_GAP)
      expect(asked).length(1)
    })

    it('brings its field out from under the header and the pinned pills', async () => {
      await week({ [START]: { y: 500, h: 48 } }, TALL, {
        keyboardRoom: {
          held: { value: 0 },
          shrinking: { value: false },
          pinned: { value: 60 },
          lead: { value: undefined }
        } as unknown as KeyboardRoom
      })
      await focus(START)
      await show(500)
      await act(async () => {
        // Its top 10 points behind the pills, below the header.
        scrollTo(500 - HEADER - 50)
      })
      await run(100)
      await refuse(START, '25')
      expect(foot('message')).equals(500 - KEYBOARD_GAP)
      expect(foot(START) - 48).greaterThan(HEADER + 60)
    })

    it('goes with the focus to a field of the other row, in one move for both', async () => {
      await week({ [START]: { y: 300, h: 48 }, [END]: { y: 700, h: 48 } }, TALL)
      await focus(START)
      await show(500)
      await refuse(START, '6pm')
      expect(asked).deep.equals([])
      under(END)
      await focus(END)
      expect(foot('message')).equals(500 - KEYBOARD_GAP)
      expect(asked).length(1)
    })

    it('comes up in a fade with Reduce Motion on, by no place between', async () => {
      reduced = true
      await week({ [END]: { y: 700, h: 48 } }, TALL)
      await focus(END)
      await show(500, 700)
      expect(foot(END)).equals(500 - GAP)
      forget()
      await refuse(END, '25', 800)
      expect(foot('message')).equals(500 - KEYBOARD_GAP)
      expect(offsets).length(2)
      expect(Math.min(...fades)).equals(0)
      expect(fades.at(-1)).equals(1)
    })
  })

  // U15
  describe('with Reduce Motion', function () {
    /** The column went out and came back, the room changing once between. */
    const crossFaded = (
      from: number,
      to: number,
      unseen: number[] = []
    ): void => {
      expect(strictlyBetween(heights, from, to)).deep.equals(unseen)
      expect(roomHeight()).equals(to)
      expect(Math.min(...fades)).equals(0)
      expect(fades.at(-1)).equals(1)
    }

    it('fades the page out and in around each move', async () => {
      reduced = true
      content = 1000
      await mount({ low: { y: 900, h: 48 } })
      await focus('low')
      await show(400, 600)
      // As one picture, so nothing shows through what covers it.
      expect(columnProp('needsOffscreenAlphaCompositing')).equals(true)
      // The room opened unseen; the scroll is what faded.
      crossFaded(0, 400)
      expect(asked).length(1)
      expect(offsets).deep.equals([0, 596])
      forget()
      await show(600, 700)
      // What was below the screen went first.
      crossFaded(400, 200, [396])
      forget()
      await hide(900)
      crossFaded(200, 0)
    })

    it('fades a centred page, though turned on only once it is mounted', async () => {
      column = 300
      content = VIEWPORT
      await mount({ code: { y: 400, h: 48 } }, { centreContent: true })
      await act(async () => {
        motion?.(true)
      })
      await focus('code')
      await show(500, 800)
      crossFaded(0, 300)
    })

    it('leaves the page whole for a change that moves nothing, and for a line typed', async () => {
      reduced = true
      await mount({ clear: { y: 300, h: 48 }, note: { y: 100, h: 700 } }, {}, [
        'note'
      ])
      await focus('clear')
      await show(500, 400)
      expect(fades).deep.equals([1])
      expect(roomHeight()).equals(300)
      await focus('note', 600)
      forget()
      await grow('note', LINE, 400)
      expect(asked).length(1)
      expect(fades).deep.equals([1])
      // There at once, by no place between.
      expect(offsets).length(2)
      expect(offsets[1] - offsets[0]).equals(LINE)
      // Moved by a row above it, the same.
      forget()
      fields.note = { ...fields.note, y: fields.note.y + 60 }
      content += 60
      await rest(400)
      expect(offsets).length(2)
      expect(offsets[1] - offsets[0]).equals(60)
      expect(fades).deep.equals([1])
      // Cleared, the page scrolls back in a fade.
      forget()
      await grow('note', 96 - fields.note.h, 700)
      expect(asked).length(1)
      expect(Math.min(...fades)).equals(0)
      expect(fades.at(-1)).equals(1)
    })

    it('takes the page to the place it was last given, wherever it has gone since', async () => {
      reduced = true
      await mount({ low: { y: 900, h: 48 } })
      // By a finger, and by none: what else the page is told between differs.
      for (const touched of [false, true, false, true]) {
        await focus('low')
        await show(500, 600)
        expect(foot('low')).equals(500 - GAP)
        await hide(600)
        if (touched)
          await act(async () => {
            ;(columnProp('onTouchStart') as () => void)()
          })
        await act(async () => {
          scrollTo(200)
        })
        await run(20)
      }
      expect(asked).deep.equals([496, 496, 496, 496])
    })

    it('takes it there again after any number of scrolls between', async () => {
      reduced = true
      const shared = <T,>(value: T): { value: T } => ({ value })
      await mount(
        { low: { y: 900, h: 48 } },
        {
          keyboardRoom: {
            held: shared(0),
            shrinking: shared(false),
            pinned: shared(0),
            lead: shared(undefined)
          } as unknown as KeyboardRoom
        }
      )
      await focus('low')
      await show(500, 600)
      expect(foot('low')).equals(500 - GAP)
      /** How many sendings there have been: each has a colour of its own. */
      const sendings = (): number =>
        Number(/\((\d+)/.exec(room()!.style.borderTopColor)![1])
      const before = sendings()
      // With the next move, 64: what the places' own count goes round by.
      for (let y = 200; sendings() !== (before + 63) % 256; y ^= 1) {
        await act(async () => {
          scrollTo(y)
        })
        await run(8)
      }
      await act(async () => {
        byId('low').blur()
      })
      await focus('low', 600)
      expect(foot('low')).equals(500 - GAP)
    })

    it('ends Android’s own easing of the page to a cursor before its one move', async () => {
      reduced = true
      await mount({ low: { y: 1200, h: 48 } })
      await focus('low')
      // All but done: each frame puts the page back where it stands.
      const page = scroller()
      const command = page.scrollTo.bind(page)
      let easing = true
      page.scrollTo = ((...to: Parameters<typeof command>) => {
        easing = false
        command(...to)
      }) as typeof page.scrollTo
      const ease = (): void => {
        if (!easing) return
        scrollTo(20)
        requestAnimationFrame(ease)
      }
      ease()
      await run(20)
      await show(500, 700)
      const held = easing
      easing = false
      expect(held).equals(false)
      expect(foot('low')).equals(500 - GAP)
      expect(fades.at(-1)).equals(1)
    })

    it('makes a second move while the page is still out', async () => {
      reduced = true
      content = 1000
      await mount({ low: { y: 900, h: 48 }, lower: { y: 940, h: 48 } })
      await focus('low')
      const next = async (id: string, ms: number): Promise<void> => {
        await act(async () => {
          byId(id).focus()
        })
        await run(ms)
      }
      keyboardTop = 400
      await tell('keyboardDidShow')
      await run(60)
      // Leaving: this one joins it.
      await next('lower', 90)
      await next('low', 700)
      expect(fades.filter(one => one === 0)).length(1)
      expect(fades.at(-1)).equals(1)
      expect(foot('low')).lessThanOrEqual(400 - GAP)
    })

    it('goes by where the field stands once the page is out', async () => {
      reduced = true
      await mount({ low: { y: 700, h: 48 } })
      await focus('low')
      keyboardTop = 500
      await tell('keyboardDidShow')
      for (let turn = 0; turn < 200 && opacity() === 1; turn++) await run(4)
      // The page is on its way out as what is above the field grows.
      fields.low = { ...fields.low, y: 760 }
      content += 60
      await rest(600)
      expect(foot('low')).equals(500 - GAP)
      expect(fades.at(-1)).equals(1)
    })

    it('makes no move for a keyboard that has gone by the time the page is out', async () => {
      reduced = true
      fields = { low: { y: 700, h: 48 } }
      const fadeRef: React.RefObject<FadeWith | undefined> = {
        current: undefined
      }
      const Page = (): React.ReactElement => {
        const { scrollRef, frame, room } = usePageKeyboard<
          React.ComponentRef<typeof ScrollView>
        >(undefined, {}, fadeRef)
        return (
          <ScrollView ref={scrollRef}>
            {frame(
              <View>
                <TextInput testID="low" />
              </View>
            )}
            {room}
          </ScrollView>
        )
      }
      await draw(<Page />)
      standIn()
      await focus('low')
      let gone = false
      // The content's own move is made in the same fade, before the reveal's.
      fadeRef.current!(() => {
        gone = true
        keyboardTop = undefined
        for (const listener of listeners.keyboardDidHide) listener()
      })
      await show(500, 900)
      expect(gone).equals(true)
      expect(asked).deep.equals([])
      expect(scroller().scrollTop).equals(0)
      expect(roomHeight()).equals(0)
      expect(fades.at(-1)).equals(1)
    })

    it('makes a move of the content’s own in the reveal’s fade, or in one by itself', async () => {
      reduced = true
      fields = { low: { y: 700, h: 48 }, clear: { y: 500, h: 48 } }
      const fadeRef: React.RefObject<FadeWith | undefined> = {
        current: undefined
      }
      const Page = (): React.ReactElement => {
        const { scrollRef, frame, room } = usePageKeyboard<
          React.ComponentRef<typeof ScrollView>
        >(undefined, {}, fadeRef)
        return (
          <ScrollView ref={scrollRef}>
            {frame(
              <View>
                <TextInput testID="low" />
                <TextInput testID="clear" />
                <View testID="button" />
              </View>
            )}
            {room}
          </ScrollView>
        )
      }
      await draw(<Page />)
      standIn()
      /** The page's opacity at each move. */
      const moved: number[] = []
      const move = (): void => {
        moved.push(opacity())
      }
      /** How often the page went out. */
      const outs = (): number => fades.filter(one => one === 0).length
      await focus('low')
      fadeRef.current!(move)
      await run(60)
      expect(moved).deep.equals([])
      await show(500, 700)
      expect(moved).deep.equals([0])
      expect(asked).length(1)
      expect(outs()).equals(1)
      expect(fades.at(-1)).equals(1)

      // The next field is clear: nothing else to fade for.
      await focus('clear')
      forget()
      fadeRef.current!(move)
      await run(1100)
      expect(moved).deep.equals([0, 0])
      expect(asked).length(0)
      expect(outs()).equals(1)
      expect(fades.at(-1)).equals(1)

      // A button a key takes the focus to waits for no keyboard.
      await act(async () => {
        byId('clear').blur()
      })
      await hide(900)
      forget()
      fields.button = { y: 1300, h: 48 }
      await act(async () => {
        fadeRef.current!(move)
        ;(columnProp('onFocus') as (event: object) => void)({
          target: byId('button')
        })
      })
      await run(400)
      expect(moved).deep.equals([0, 0, 0])
      expect(asked).length(1)
      await run(700)
      expect(asked).length(1)
      expect(outs()).equals(1)
      expect(fades.at(-1)).equals(1)

      const last = fadeRef.current!
      await act(async () => root?.unmount())
      root = undefined
      let after = 0
      last(() => {
        after++
      })
      expect(after).equals(1)
    })
  })

  // U19
  describe('under a header whose glass a pinned band carries', function () {
    const band = {}
    const header = (): HTMLElement =>
      host.querySelector<HTMLElement>('[data-testid="app-header"]')!
    const line = (): HTMLElement =>
      host.querySelector<HTMLElement>('[data-testid="app-header-line"]')!
    /** Whether the header draws its own fill and line now. */
    const own = (): boolean =>
      header().style.backgroundColor !== '' &&
      getComputedStyle(line()).opacity === '1'
    let bare: number[]
    let headerCommits: number

    async function page(): Promise<void> {
      reduced = true
      content = 1000
      fields = { low: { y: 900, h: 48 } }
      await draw(
        <View>
          <React.Profiler
            id="header"
            onRender={() => {
              headerCommits++
            }}
          >
            <AppHeader title="Demo" glassHandover />
          </React.Profiler>
          <Screen>
            <TextInput testID="low" />
          </Screen>
        </View>
      )
    }
    /** `run`, noting the opacity of every moment the header was bare. */
    async function watch(ms: number): Promise<void> {
      const until = performance.now() + ms
      while (performance.now() < until) {
        await run(4)
        if (!own()) bare.push(opacity())
      }
    }
    beforeEach(() => {
      bare = []
      headerCommits = 0
    })
    afterEach(async () => {
      await act(async () => {
        markPinned(band, false)
      })
    })

    it('has its own fill for the whole of a fade, and gives it back after', async () => {
      await page()
      await act(async () => {
        markPinned(band, true)
      })
      expect(own()).equals(false)
      await focus('low')
      keyboardTop = 400
      await tell('keyboardDidShow')
      await watch(800)
      expect(Math.min(...fades)).equals(0)
      // Bare only with the page whole, before the fade and after it.
      expect(bare.every(at => at === 1)).equals(true)
      expect(own()).equals(false)
      expect(transitionOf(line())).equals('200ms')
      // The closing lets the band go in the middle: the header keeps its own.
      bare = []
      keyboardTop = undefined
      await tell('keyboardDidHide')
      await watch(200)
      await act(async () => {
        markPinned(band, false)
      })
      await watch(800)
      expect(bare.every(at => at === 1)).equals(true)
      expect(own()).equals(true)
    })

    it('takes its fill before a reveal that pins the band itself', async () => {
      await page()
      await focus('low')
      const before = headerCommits
      keyboardTop = 400
      await tell('keyboardDidShow')
      while (asked.length === 0) await watch(8)
      // Nothing was pinned: the hold rendered nothing in the header.
      expect(headerCommits).equals(before)
      await act(async () => {
        markPinned(band, true)
      })
      await watch(20)
      expect(own()).equals(true)
      await watch(700)
      expect(bare.every(at => at === 1)).equals(true)
      expect(own()).equals(false)
    })

    it('leaves no hold behind a second fade, or an unmount in the middle of one', async () => {
      await page()
      await act(async () => {
        markPinned(band, true)
      })
      await focus('low')
      await show(400, 150)
      await show(300, 60)
      await run(900)
      expect(own()).equals(false)
      await show(600, 80)
      expect(own()).equals(true)
      await draw(<AppHeader title="Demo" glassHandover />)
      expect(own()).equals(false)
    })

    it('takes no hold for a page that goes before the UI thread’s answer comes', async () => {
      await page()
      await act(async () => {
        markPinned(band, true)
      })
      await focus('low')
      await show(400, 900)
      expect(own()).equals(false)
      // The answer comes as a microtask: held until the page has gone.
      const held: Array<() => void> = []
      const queue = globalThis.queueMicrotask
      keyboardTop = undefined
      for (const listener of [...listeners.keyboardDidHide]) listener()
      await Promise.resolve()
      globalThis.queueMicrotask = task => {
        held.push(task)
      }
      try {
        await wait(50)
      } finally {
        globalThis.queueMicrotask = queue
      }
      expect(held).length.greaterThan(0)
      await draw(<AppHeader title="Demo" glassHandover />)
      await act(async () => {
        for (const task of held) task()
      })
      await run(400)
      expect(own()).equals(false)
    })
  })
})
