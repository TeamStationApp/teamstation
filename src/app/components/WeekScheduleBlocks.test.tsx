import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act, Profiler, useEffect, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AccessibilityInfo, Keyboard, Platform, StyleSheet } from 'react-native'

import type { WeekdayHours } from '../../common/weeklyHours'
import { installFrameClock } from '../../test/frameClock'
import { getTheme, ThemeProvider } from '../theme/ThemeContext'
import { KEYBOARD_GAP } from './keyboardGap'
import {
  WeekScheduleBlocks,
  type WeekScheduleBlocksProps
} from './WeekScheduleBlocks'
import { WEEK_COLUMNS } from './weekScheduleDays'

const MONDAY: WeekdayHours = { weekday: 1, start: '09:00', end: '17:00' }
const WEDNESDAY: WeekdayHours = { weekday: 3, start: '16:00', end: '18:00' }
const KEYS = WEEK_COLUMNS.map(day => day.key)

/** A `#RRGGBB` colour as the page's computed styles give it. */
function cssColor(hex: string): string {
  const probe = document.createElement('div')
  probe.style.color = hex
  return probe.style.color
}

interface Fiber {
  type: unknown
  memoizedProps?: Record<string, unknown>
}

/* eslint-disable @typescript-eslint/unbound-method -- Kept only to be put back, never called unbound. */
const reduceQuery = AccessibilityInfo.isReduceMotionEnabled
const reduceListen = AccessibilityInfo.addEventListener
/* eslint-enable @typescript-eslint/unbound-method */

describe('the week of schedule blocks', () => {
  let root: Root | undefined
  let container: HTMLElement | undefined
  let calls: WeekdayHours[][]
  let set: (props: Partial<WeekScheduleBlocksProps>) => void
  /** A host that takes each save as its new value, as the screens do. */
  let follow: boolean

  function Host(
    props: Omit<WeekScheduleBlocksProps, 'onChange'>
  ): React.ReactElement {
    const [over, setOver] = useState<Partial<WeekScheduleBlocksProps>>({})
    set = next => {
      setOver(was => ({ ...was, ...next }))
    }
    return (
      <WeekScheduleBlocks
        {...props}
        onChange={hours => {
          calls.push(hours)
          if (follow) set({ value: hours })
        }}
        {...over}
      />
    )
  }

  async function render(element: React.ReactElement): Promise<void> {
    document.body.replaceChildren()
    const host = document.createElement('div')
    document.body.append(host)
    container = host
    root = createRoot(host)
    await act(async () => {
      root!.render(<ThemeProvider>{element}</ThemeProvider>)
    })
    // A desk's width, as the browser would measure it, so each column is
    // wide enough for the full times; jsdom lays nothing out.
    const frame = document.querySelector<
      Element & {
        __reactLayoutHandler?: (event: {
          nativeEvent: { layout: { width: number; height: number } }
        }) => void
      }
    >('[data-testid="week-frame"]')
    await act(async () => {
      frame?.__reactLayoutHandler?.({
        nativeEvent: { layout: { width: 1200, height: 0 } }
      })
    })
  }
  async function mount(
    props: Partial<Omit<WeekScheduleBlocksProps, 'onChange'>> = {}
  ): Promise<void> {
    await render(<Host value={[MONDAY, WEDNESDAY]} {...props} />)
  }
  async function unmount(): Promise<void> {
    await act(async () => root?.unmount())
    root = undefined
  }
  /** What the device answers when the week asks for Reduce Motion. */
  function prefer(reduced: boolean): void {
    AccessibilityInfo.isReduceMotionEnabled = async () => reduced
    AccessibilityInfo.addEventListener = () => ({ remove: () => undefined })
  }
  beforeEach(() => {
    calls = []
    follow = false
    // The test page otherwise prefers reduced motion.
    prefer(false)
  })
  afterEach(async () => {
    await unmount()
    AccessibilityInfo.isReduceMotionEnabled = reduceQuery
    AccessibilityInfo.addEventListener = reduceListen
    document.body.replaceChildren()
  })

  async function wait(milliseconds = 10): Promise<void> {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, milliseconds))
    })
  }
  function el(testID: string): HTMLElement {
    const found = document.querySelector<HTMLElement>(
      `[data-testid="${testID}"]`
    )
    if (found == null) throw new Error(`no ${testID}`)
    return found
  }
  /** How solid a day's pill is drawn: inline once it moves, else by a sheet. */
  function pillOpacity(key: string): number {
    const pill = el(`week-pill-${key}`)
    const drawn = [pill.style.opacity, getComputedStyle(pill).opacity]
    return Number(drawn.find(opacity => opacity !== '') ?? 1)
  }
  function field(role: 'start' | 'end', key: string): HTMLInputElement {
    return el(`week-${role}-${key}`) as HTMLInputElement
  }
  function week(): HTMLElement {
    return el('week-schedule-blocks')
  }
  function busy(): string | null {
    return week().getAttribute('aria-busy')
  }
  /**
   * The fibers from `node`'s up to the root, in the tree React has committed:
   * a node's own fiber pointer can be a render behind.
   */
  function pathTo(node: Element): Fiber[] {
    const key = Object.keys(container!).find(k =>
      k.startsWith('__reactContainer')
    )!
    const top = (container as unknown as Record<string, Fiber>)[
      key
    ] as Fiber & {
      stateNode: { current: Fiber }
    }
    const stack: Array<[Fiber, Fiber[]]> = [[top.stateNode.current, []]]
    while (stack.length > 0) {
      const [fiber, above] = stack.pop()!
      const path = [fiber, ...above]
      if ((fiber as { stateNode?: unknown }).stateNode === node) return path
      let child = (fiber as { child?: Fiber | null }).child
      while (child != null) {
        stack.push([child, path])
        child = (child as { sibling?: Fiber | null }).sibling
      }
    }
    throw new Error('not rendered')
  }
  /** The props of the nearest component above `node` that has `prop`. */
  function propsWith(node: Element, prop: string): Record<string, unknown> {
    const found = pathTo(node).find(
      fiber => fiber.memoizedProps?.[prop] !== undefined
    )
    if (found == null) throw new Error(`no ${prop}`)
    return found.memoizedProps!
  }
  /** A part's own style, flattened, as its component was given it. */
  function styleOf(node: Element): Record<string, unknown> {
    const found = pathTo(node).find(
      fiber =>
        typeof fiber.type !== 'string' &&
        fiber.memoizedProps?.style != null &&
        typeof fiber.memoizedProps.style !== 'function'
    )
    if (found == null) throw new Error('no style')
    return StyleSheet.flatten(found.memoizedProps!.style as object) as Record<
      string,
      unknown
    >
  }
  /** The opacity an ancestor of `node` (or `node` itself) draws it at. */
  function dimmed(node: Element): number {
    return pathTo(node)
      .filter(fiber => typeof fiber.type !== 'string')
      .map(fiber => {
        const style = fiber.memoizedProps?.style
        if (style == null || typeof style === 'function') return 1
        const flat = StyleSheet.flatten(style) as { opacity?: number }
        return flat?.opacity ?? 1
      })
      .reduce((a, b) => a * b, 1)
  }
  function track(key: string): {
    start: string
    end: string
    off: boolean
    readOnly: boolean
    minuteStep: number
    label: string
    onDragStart: () => void
    onDragMove: (start: string, end: string) => void
    onDragEnd: (start: string, end: string) => void
    onAdjust: (start: string, end: string) => void
  } {
    return propsWith(el(`week-track-${key}`), 'onDragEnd') as never
  }
  function frame(): {
    renderDayButton: (
      index: number,
      size: { widthRem: number; compact: boolean }
    ) => React.ReactElement<Record<string, unknown>>
    renderColumn: (
      index: number,
      size: { widthRem: number; compact: boolean },
      span?: { x: number; width: number }
    ) => { start: React.ReactElement<{ text: string }> }
  } {
    const { renderDayButton, renderColumn } = propsWith(
      el('week-axis'),
      'renderColumn'
    ) as unknown as ReturnType<typeof frame>
    return {
      renderDayButton,
      // A column's place along the table, as the frame gives it.
      renderColumn: (index, size, span = { x: 0, width: 80 }) =>
        renderColumn(index, size, span)
    }
  }
  async function press(node: HTMLElement): Promise<void> {
    await act(async () => {
      node.click()
    })
  }
  async function focus(node: HTMLInputElement): Promise<void> {
    await act(async () => {
      node.focus()
    })
    await wait()
  }
  async function blur(node: HTMLInputElement): Promise<void> {
    await act(async () => {
      node.blur()
    })
    await wait()
  }
  async function fill(node: HTMLInputElement, text: string): Promise<void> {
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        'value'
      )!.set!.call(node, text)
      node.dispatchEvent(new window.Event('input', { bubbles: true }))
    })
  }
  /** Dispatches a key; true when its default was prevented. */
  async function key(
    node: HTMLElement,
    name: string,
    extra: KeyboardEventInit = {},
    type = 'keydown'
  ): Promise<boolean> {
    let prevented = false
    await act(async () => {
      prevented = !node.dispatchEvent(
        new window.KeyboardEvent(type, {
          key: name,
          bubbles: true,
          cancelable: true,
          ...extra
        })
      )
    })
    await wait()
    return prevented
  }
  async function typeInto(
    role: 'start' | 'end',
    dayKey: string,
    text: string
  ): Promise<void> {
    await focus(field(role, dayKey))
    await fill(field(role, dayKey), text)
  }
  /** The refused time's message as drawn, going ones too. */
  function messageLine(): HTMLElement | null {
    return document.querySelector('[data-testid="week-error"]')
  }
  /** That message while it is read out: none once it goes. */
  function alert(): HTMLElement | null {
    const line = messageLine()
    return line?.closest('[aria-hidden="true"]') == null ? line : null
  }
  function focusedId(): string | undefined {
    return (document.activeElement as HTMLElement | null)?.dataset.testid
  }
  /** What Tab visits, in document order. */
  function tabbables(): string[] {
    return [...document.querySelectorAll<HTMLElement>('input, [tabindex]')]
      .filter(
        node =>
          node.getAttribute('tabindex') !== '-1' &&
          !(node as HTMLInputElement).disabled
      )
      .map(node => node.dataset.testid ?? '')
  }

  it('lays out Monday to Sunday, each column its day button, start, track and end', async () => {
    await mount()
    expect(week().contains(el('week-axis'))).equals(true)
    const days = [
      ...document.querySelectorAll<HTMLElement>('[data-testid^="week-day-"]')
    ].map(node => node.dataset.testid)
    expect(days).deep.equals(KEYS.map(k => `week-day-${k}`))
    for (const k of KEYS) {
      const parts = [
        `week-day-${k}`,
        `week-start-${k}`,
        `week-track-${k}`,
        `week-end-${k}`
      ].map(el)
      for (let i = 1; i < parts.length; i++)
        expect(
          parts[i - 1].compareDocumentPosition(parts[i]) &
            Node.DOCUMENT_POSITION_FOLLOWING
        ).not.equals(0)
      expect(el(`week-track-${k}`).contains(el(`week-block-${k}`))).equals(true)
    }
    // Monday's column sits left of Sunday's: before it in the document.
    expect(
      el('week-start-mon').compareDocumentPosition(el('week-start-sun')) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).not.equals(0)
  })

  it('makes each day button a switch named for its day, checked when on', async () => {
    await mount({ label: 'Field hours' })
    const monday = el('week-day-mon')
    expect(monday.getAttribute('role')).equals('switch')
    expect(monday.getAttribute('aria-label')).equals('Field hours: Monday')
    expect(monday.getAttribute('aria-checked')).equals('true')
    expect(monday.textContent).equals('Mon')
    expect(el('week-day-tue').getAttribute('aria-checked')).equals('false')
    expect(el('week-day-sun').getAttribute('aria-label')).equals(
      'Field hours: Sunday'
    )
    expect(field('start', 'mon').getAttribute('aria-label')).equals(
      'Field hours: Monday starts'
    )
    expect(field('end', 'sat').getAttribute('aria-label')).equals(
      'Field hours: Saturday ends'
    )
    expect(propsWith(monday, 'hitSlop').hitSlop).deep.equals({
      top: 6,
      bottom: 6
    })
  })

  it('eases a day button between its on and off colours', async () => {
    await mount()
    const theme = getTheme()
    const [fill, label] = [...el('week-day-mon').children]
    const colors = (): string[] => [
      getComputedStyle(fill).backgroundColor,
      getComputedStyle(label).color
    ]
    const settle = async (): Promise<void> => {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 260))
      })
    }
    const on = [theme.inputBackgroundColor, theme.scoreActionColor].map(
      cssColor
    )
    const off = [theme.tertiaryTextColor, theme.dayOffTextColor].map(cssColor)
    expect(colors()).deep.equals(on)
    await press(el('week-day-mon'))
    // Not in the frame that turned it off.
    expect(colors()).not.deep.equals(off)
    await settle()
    expect(colors()).deep.equals(off)
    await press(el('week-day-mon'))
    await settle()
    expect(colors()).deep.equals(on)
  })

  it('eases its day buttons dim as it turns read-only, and back', async () => {
    await mount()
    const shade = (): number =>
      Number(getComputedStyle(el('week-day-mon').parentElement!).opacity)
    expect(shade()).equals(1)
    for (const [readOnly, to] of [
      [true, 0.5],
      [false, 1]
    ] as const) {
      await act(async () => {
        set({ readOnly })
      })
      // Not in the frame that turned it.
      expect(shade()).not.equals(to)
      await wait(260)
      expect(shade()).equals(to)
    }
  })

  it('on a phone, waits four frames before a change eases, for its commit to be drawn', async () => {
    const was = Platform.OS
    const { requestAnimationFrame: ask, cancelAnimationFrame: cancel } =
      globalThis
    let queued = new Map<number, FrameRequestCallback>()
    let id = 0
    const shade = (): number =>
      Number(getComputedStyle(el('week-day-mon').parentElement!).opacity)
    const round = async (): Promise<number> => {
      // Long enough that an ease begun by now would show.
      await wait(40)
      const due = queued
      queued = new Map()
      await act(async () => {
        for (const run of due.values()) run(performance.now())
      })
      return shade()
    }
    try {
      Platform.OS = 'ios'
      await mount()
      globalThis.requestAnimationFrame = run => {
        queued.set(++id, run)
        return id
      }
      globalThis.cancelAnimationFrame = handle => {
        if (handle != null) queued.delete(handle)
      }
      await act(async () => {
        set({ readOnly: true })
      })
      for (let frame = 0; frame < 4; frame++) expect(await round()).equals(1)
      await round()
      expect(await round()).lessThan(1)
      for (let frame = 0; frame < 12; frame++) await round()
      expect(shade()).equals(0.5)
    } finally {
      Platform.OS = was
      globalThis.requestAnimationFrame = ask
      globalThis.cancelAnimationFrame = cancel
    }
  })

  it('on Android, draws a day button’s one fill on the view that dims, which eases from the old colour alone', async () => {
    const was = Platform.OS
    const pill = (): HTMLElement => el('week-day-mon').parentElement!
    const color = (): string => getComputedStyle(pill()).backgroundColor
    const theme = getTheme()
    const [on, off] = [theme.inputBackgroundColor, theme.tertiaryTextColor].map(
      cssColor
    )
    try {
      Platform.OS = 'android'
      await mount()
      // The button on it has no fill of its own, only the label.
      expect(el('week-day-mon').children.length).equals(1)
      expect(styleOf(el('week-day-mon')).backgroundColor).equals(undefined)
      expect(color()).equals(on)
      await act(async () => {
        set({ readOnly: true })
      })
      await wait(700)
      expect(getComputedStyle(pill()).opacity).equals('0.5')
      expect(color()).equals(on)
      // Its day turns off elsewhere while the week only reads.
      await act(async () => {
        set({ value: [WEDNESDAY] })
      })
      expect(color()).equals(on)
      const seen: string[] = []
      for (let look = 0; look < 40; look++) {
        await wait(20)
        seen.push(color())
      }
      expect(seen.at(-1)).equals(off)
      const between = seen.filter(shade => shade !== on && shade !== off)
      expect(between.length).greaterThan(2)
      expect(seen.lastIndexOf(on)).lessThan(seen.indexOf(between[0]))
      expect(seen.indexOf(off)).greaterThan(seen.indexOf(between.at(-1)!))
    } finally {
      Platform.OS = was
    }
  })

  it('on Android, lowers a day button’s pill while it is pressed', async () => {
    const was = Platform.OS
    try {
      Platform.OS = 'android'
      await mount()
      const pill = el('week-day-mon').parentElement!
      const lift = getComputedStyle(pill).boxShadow
      const props = propsWith(el('week-day-mon'), 'onPressIn') as {
        onPressIn: () => void
        onPressOut: () => void
      }
      await act(async () => {
        props.onPressIn()
      })
      expect(getComputedStyle(pill).boxShadow).not.equals(lift)
      await act(async () => {
        props.onPressOut()
      })
      expect(getComputedStyle(pill).boxShadow).equals(lift)
    } finally {
      Platform.OS = was
    }
  })

  it('draws on and off day buttons as lifted pills with no border', async () => {
    await mount()
    const theme = getTheme()
    const on = styleOf(el('week-pill-mon'))
    const off = styleOf(el('week-pill-tue'))
    for (const style of [on, off]) {
      expect(style).deep.include({
        height: 36,
        borderRadius: 18,
        paddingHorizontal: 18,
        shadowColor: theme.buttonShadowColor,
        shadowOpacity: 1
      })
      expect(style.borderWidth).equals(undefined)
      expect(style.backgroundColor).equals(theme.scoreActionColor)
    }
<<<<<<< origin/develop
    expect(on.backgroundColor).equals(theme.inputBackgroundColor)
    expect(off.backgroundColor).equals(theme.tertiaryTextColor)
    const label = (key: string): HTMLElement =>
      el(`week-day-${key}`).lastElementChild as HTMLElement
    expect(getComputedStyle(label('mon')).color).equals(
      cssColor(theme.scoreActionColor)
    )
    expect(styleOf(label('mon'))).deep.include({
      fontFamily: theme.semiBoldTextFont,
      fontSize: theme.rem(0.875)
    })
    expect(getComputedStyle(label('tue')).color).equals(
      cssColor(theme.dayOffTextColor)
=======
    // Solid on; off, greyed as the day's column is.
    expect(pillOpacity('mon')).equals(1)
    expect(pillOpacity('tue')).equals(0.5)
    const onLabel = styleOf(el('week-pill-mon').querySelector('div')!)
    expect(onLabel).deep.include({
      color: theme.dayTextColor,
      fontFamily: theme.semiBoldTextFont,
      fontSize: theme.rem(0.875)
    })
    expect(styleOf(el('week-pill-tue').querySelector('div')!).color).equals(
      theme.dayTextColor
>>>>>>> paul/schedulingImprovements
    )
    // The label above is the kit pill's 0.875 rem at every column width: a
    // phone's narrowest, 4.5 rem, included, so the button takes no size.
    const narrowest = frame().renderDayButton(0, {
      widthRem: 4.5,
      compact: true
    }).props
    const wide = frame().renderDayButton(0, {
      widthRem: 8,
      compact: false
    }).props
    expect(Object.keys(narrowest)).deep.equals(Object.keys(wide))
    expect(narrowest).not.to.have.property('narrow')
  })

  it('turns a day on all day and saves it after the idle', async () => {
    follow = true
    await mount()
    expect(busy()).equals('false')
    await press(el('week-day-tue'))
    expect(el('week-day-tue').getAttribute('aria-checked')).equals('true')
    expect(field('start', 'tue').value).equals('12:00 AM')
    expect(field('end', 'tue').value).equals('12:00 AM')
    expect(track('tue')).deep.include({
      start: '00:00',
      end: '24:00',
      off: false
    })
    expect(busy()).equals('true')
    expect(calls).deep.equals([])
    await wait(1600)
    expect(calls).deep.equals([
      [MONDAY, { weekday: 2, start: '00:00', end: '24:00' }, WEDNESDAY]
    ])
    expect(busy()).equals('false')
  })

  it('greys and locks a day turned off, keeps its times and restores them', async () => {
    follow = true
    await mount()
    await press(el('week-day-mon'))
    expect(el('week-day-mon').getAttribute('aria-checked')).equals('false')
    const start = field('start', 'mon')
    expect(start.readOnly).equals(true)
    expect(start.getAttribute('tabindex')).equals('-1')
    expect(start.value).equals('9:00 AM')
    expect(dimmed(start)).equals(0.5)
    expect(styleOf(start).opacity).equals(undefined)
    expect(track('mon')).deep.include({
      start: '09:00',
      end: '17:00',
      off: true
    })
    await wait(1600)
    expect(calls).deep.equals([[WEDNESDAY]])
    await press(el('week-day-mon'))
    expect(field('start', 'mon').readOnly).equals(false)
    expect(field('end', 'mon').value).equals('5:00 PM')
    await wait(1600)
    expect(calls.at(-1)).deep.equals([MONDAY, WEDNESDAY])
  })

  it('shows a day that is off at 12:00 AM to 12:00 AM, greyed, on a fresh mount', async () => {
    await mount()
    expect(field('start', 'thu').value).equals('12:00 AM')
    expect(field('end', 'thu').value).equals('12:00 AM')
    expect(field('end', 'thu').readOnly).equals(true)
    expect(dimmed(field('end', 'thu'))).equals(0.5)
    expect(track('thu')).deep.include({
      start: '00:00',
      end: '24:00',
      off: true
    })
  })

  it('saves nothing for a day turned off and on again within a burst', async () => {
    await mount()
    await press(el('week-day-mon'))
    expect(busy()).equals('true')
    await press(el('week-day-mon'))
    expect(busy()).equals('false')
    await wait(1600)
    expect(calls).deep.equals([])
  })

  it('reads a typed 4 as 4:00 AM on leaving, moves the block, and saves once', async () => {
    await mount()
    const start = field('start', 'mon')
    await focus(start)
    // The full form, selected a tick after focus lands.
    expect(start.value).equals('9:00 AM')
    expect([start.selectionStart, start.selectionEnd]).deep.equals([0, 7])
    expect(styleOf(start).borderColor).equals(getTheme().inputFocusBorderColor)
    await fill(start, '4')
    expect(start.value).equals('4')
    expect(calls).deep.equals([])
    await blur(start)
    expect(start.value).equals('4:00 AM')
    expect(track('mon').start).equals('04:00')
    expect(calls).deep.equals([
      [{ weekday: 1, start: '04:00', end: '17:00' }, WEDNESDAY]
    ])
    const props = propsWith(start, 'submitBehavior')
    expect(props).deep.include({ autoCorrect: false, selectTextOnFocus: true })
  })

  it('refuses an end not after its start, a start not before its end, and what is not a time', async () => {
    await mount()
    await typeInto('end', 'mon', '8am')
    expect(await key(field('end', 'mon'), 'Tab')).equals(true)
    expect(alert()!.textContent).equals('The end must be after the start')
    expect(alert()!.getAttribute('role')).equals('alert')
    expect(focusedId()).equals('week-end-mon')
    expect(track('mon').end).equals('17:00')
    // Typing clears the message until the next leave.
    await fill(field('end', 'mon'), '8a')
    expect(alert()).equals(null)
    await fill(field('end', 'mon'), 'abc')
    expect(await key(field('end', 'mon'), 'Enter')).equals(true)
    expect(alert()!.textContent).equals('Type a time such as 4:30 PM')
    expect(focusedId()).equals('week-end-mon')
    // Leaving keeps the text in the field, and saves nothing.
    await blur(field('end', 'mon'))
    expect(field('end', 'mon').value).equals('abc')
    expect(alert()!.textContent).equals('Type a time such as 4:30 PM')
    // Another field of the week, clicked or tapped, gives the focus back to
    // the refused one, its text and message kept.
    await focus(field('start', 'wed'))
    expect(focusedId()).equals('week-end-mon')
    expect(field('end', 'mon').value).equals('abc')
    expect(alert()!.textContent).equals('Type a time such as 4:30 PM')
    // Escape puts its time back, and the week moves on.
    await key(field('end', 'mon'), 'Escape')
    expect(field('end', 'mon').value).equals('5:00 PM')
    await typeInto('start', 'wed', '6pm')
    await blur(field('start', 'wed'))
    expect(alert()!.textContent).equals('The end must be after the start')
    expect(track('wed').start).equals('16:00')
    expect(calls).deep.equals([])
  })

  for (const reduced of [true, false])
    it(`${reduced ? 'with' : 'without'} Reduce Motion, fades a refused time’s message out where it stands before its space goes`, async () => {
      // With motion on, its box waits here for a layout that never comes: it
      // is looked at only inside that box.
      const isEnd = (node: HTMLElement): boolean =>
        (reduced ? node : node.parentElement) === week()
      /** The message's opacity as it is seen. */
      const shade = (line: HTMLElement): number => {
        let least = 1
        let node: HTMLElement | null = line
        while (node != null && !isEnd(node)) {
          const { opacity } = getComputedStyle(node)
          if (opacity !== '') least = Math.min(least, Number(opacity))
          node = node.parentElement
        }
        return least
      }
      prefer(reduced)
      await mount()
      await typeInto('end', 'mon', 'abc')
      await key(field('end', 'mon'), 'Enter')
      await wait(200)
      const line = alert()!
      expect(line.textContent).equals('Type a time such as 4:30 PM')
      expect(shade(line)).equals(1)
      // Frames that pass only as told, however busy the machine is.
      const clock = installFrameClock(performance.now())
      try {
        await key(field('end', 'mon'), 'Escape')
        // Its text and its space stay while it fades.
        await act(async () => {
          clock.advance(48)
        })
        expect(messageLine()).equals(line)
        expect(line.textContent).equals('Type a time such as 4:30 PM')
        expect(shade(line)).lessThan(1)
        expect(shade(line)).greaterThan(0)
        // It is read out no more.
        expect(alert()).equals(null)
        // Its space goes once it can be seen no more, with its fade (120 ms)
        // not yet at its end.
        await act(async () => {
          clock.advance(48)
        })
        await wait(20)
        expect(messageLine()).equals(null)
      } finally {
        clock.restore()
      }
      // One refused again as the last one fades comes back whole.
      await typeInto('end', 'mon', 'abc')
      await key(field('end', 'mon'), 'Enter')
      await wait(200)
      await fill(field('end', 'mon'), '8am')
      await wait(40)
      await key(field('end', 'mon'), 'Enter')
      await wait(300)
      expect(alert()!.textContent).equals('The end must be after the start')
      expect(shade(alert()!)).equals(1)
    })

  it('on a phone with Reduce Motion, has nothing inside the message’s box fade as it comes, each time', async () => {
    const was = Platform.OS
    prefer(true)
    await mount({ inCard: true })
    try {
      Platform.OS = 'android'
      for (let time = 0; time < 2; time++) {
        await typeInto('start', 'mon', 'x')
        await key(field('start', 'mon'), 'Enter')
        const box = week().lastElementChild!
        for (const ms of [0, 40, 80, 300]) {
          await wait(ms)
          const line = alert()!
          expect(box.contains(line)).equals(true)
          for (let node = line; node !== box; node = node.parentElement!) {
            const { opacity } = getComputedStyle(node)
            expect(opacity === '' ? 1 : Number(opacity)).equals(1)
          }
        }
        // Put right, its own view fades to nothing before the next.
        await key(field('start', 'mon'), 'Escape')
        await wait(500)
      }
    } finally {
      Platform.OS = was
    }
  })

  it('on a phone, takes no room over the time fields for the message, which a card would cut as it goes', async () => {
    const was = Platform.OS
    await mount({ inCard: true })
    try {
      Platform.OS = 'ios'
      await typeInto('start', 'mon', 'x')
      await key(field('start', 'mon'), 'Enter')
      const line = alert()!
      expect(line.textContent).equals('Type a time such as 4:30 PM')
      // Its box closes to nothing: any margin left would draw over the week.
      const box = week().lastElementChild!
      expect(box.contains(line)).equals(true)
      const { marginTop, marginBottom } = getComputedStyle(box)
      expect([marginTop, marginBottom].map(parseFloat)).deep.equals([0, 0])
    } finally {
      Platform.OS = was
    }
  })

  it('draws the alert line under the week, in the screen’s danger colour', async () => {
    await mount()
    await typeInto('start', 'mon', 'x')
    await key(field('start', 'mon'), 'Enter')
    const line = alert()!
    expect(week().lastElementChild!.contains(line)).equals(true)
    expect(week().firstElementChild!.contains(line)).equals(false)
    expect(styleOf(line)).deep.include({
      color: getTheme().dangerColor,
      fontSize: getTheme().rem(0.9375)
    })
  })

  it('insets the alert line on every side in a host’s card, which pads nothing', async () => {
    await mount({ inCard: true })
    await typeInto('start', 'mon', 'x')
    await key(field('start', 'mon'), 'Enter')
    const line = alert()!
    // The line's own view (a `Reveal`) holds the padding, which goes with it.
    const content =
      week().lastElementChild!.firstElementChild!.firstElementChild!
    expect(content.contains(line)).equals(true)
    expect(styleOf(content).padding).equals(
      getTheme().rem(getTheme().cardContentInsetRem)
    )
    expect(styleOf(line).color).equals(getTheme().dangerColor)
    // With nothing to say, nothing follows the week's frame.
    await key(field('start', 'mon'), 'Escape')
    await wait(500)
    expect(week().lastElementChild).equals(el('week-frame'))
  })

  it('puts back the last time on Escape', async () => {
    await mount()
    await typeInto('start', 'mon', 'abc')
    await key(field('start', 'mon'), 'Enter')
    expect(alert()).not.equals(null)
    expect(await key(field('start', 'mon'), 'Escape')).equals(true)
    expect(field('start', 'mon').value).equals('9:00 AM')
    expect(alert()).equals(null)
    expect(focusedId()).equals('week-start-mon')
    // Other keys, and keys while composing, are the field's own.
    expect(await key(field('start', 'mon'), 'ArrowLeft')).equals(false)
    expect(
      await key(field('start', 'mon'), 'Enter', { isComposing: true })
    ).equals(false)
    expect(await key(field('start', 'mon'), 'Tab', { keyCode: 229 })).equals(
      false
    )
    expect(focusedId()).equals('week-start-mon')
    await blur(field('start', 'mon'))
    expect(calls).deep.equals([])
  })

  it('tabs through the day buttons, then each day’s start and end, skipping days that are off', async () => {
    await mount({
      value: [MONDAY, WEDNESDAY, { weekday: 0, start: '10:00', end: '12:00' }]
    })
    expect(tabbables()).deep.equals([
      ...KEYS.map(k => `week-day-${k}`),
      'week-start-mon',
      'week-end-mon',
      'week-start-wed',
      'week-end-wed',
      'week-start-sun',
      'week-end-sun'
    ])
    await focus(field('start', 'mon'))
    const order: Array<string | undefined> = []
    for (let i = 0; i < 5; i++) {
      expect(await key(document.activeElement as HTMLElement, 'Tab')).equals(
        true
      )
      order.push(focusedId())
    }
    expect(order).deep.equals([
      'week-end-mon',
      'week-start-wed',
      'week-end-wed',
      'week-start-sun',
      'week-end-sun'
    ])
    // Past the last field the browser takes the focus out of the week.
    expect(await key(field('end', 'sun'), 'Tab')).equals(false)
    const back: Array<string | undefined> = []
    for (let i = 0; i < 5; i++) {
      await key(document.activeElement as HTMLElement, 'Tab', {
        shiftKey: true
      })
      back.push(focusedId())
    }
    expect(back).deep.equals([
      'week-start-sun',
      'week-end-wed',
      'week-start-wed',
      'week-end-mon',
      'week-start-mon'
    ])
    // Shift+Tab from the first field reaches the last day button.
    expect(await key(field('start', 'mon'), 'Tab', { shiftKey: true })).equals(
      true
    )
    expect(focusedId()).equals('week-day-sun')
    // The blocks are not in the Tab sequence.
    expect(tabbables().some(id => id.startsWith('week-block'))).equals(false)
  })

  it('keeps the focus on the field quick Tabs reach, its text selected', async () => {
    await mount()
    // A browser's select() focuses its input, as Chrome's does; jsdom's
    // does not. Once here: in Chrome each field it took the focus back to
    // selects itself a tick later, and the focus goes round them for good.
    const proto = window.HTMLInputElement.prototype
    const select = Object.getOwnPropertyDescriptor(proto, 'select')!
    const stolen: Array<string | undefined> = []
    Object.defineProperty(proto, 'select', {
      ...select,
      value(this: HTMLInputElement) {
        if (document.activeElement !== this) {
          stolen.push(this.dataset.testid)
          if (stolen.length === 1) this.focus()
        }
        ;(select.value as (this: HTMLInputElement) => void).call(this)
      }
    })
    const moved: Array<string | undefined> = []
    const record = (event: FocusEvent): void => {
      moved.push((event.target as HTMLElement).dataset.testid)
    }
    try {
      // Real keys outrun the tick each focus selects its field on: the
      // focus is on Wednesday's start before Monday's fields' ticks run.
      let reached: string | undefined
      await act(async () => {
        field('start', 'mon').focus()
        for (const role of ['start', 'end'] as const)
          field(role, 'mon').dispatchEvent(
            new window.KeyboardEvent('keydown', {
              key: 'Tab',
              bubbles: true,
              cancelable: true
            })
          )
        reached = focusedId()
        document.addEventListener('focusin', record)
      })
      await wait(50)
      expect(reached).equals('week-start-wed')
      expect(stolen).deep.equals([])
      expect(moved).deep.equals([])
      expect(focusedId()).equals('week-start-wed')
      const start = field('start', 'wed')
      expect([start.selectionStart, start.selectionEnd]).deep.equals([
        0,
        start.value.length
      ])
    } finally {
      document.removeEventListener('focusin', record)
      Object.defineProperty(proto, 'select', select)
    }
  })

  it('toggles a day once with Space, its default prevented, and once with Enter', async () => {
    await mount()
    const tuesday = el('week-day-tue')
    expect(await key(tuesday, ' ')).equals(true)
    expect(tuesday.getAttribute('aria-checked')).equals('true')
    await key(tuesday, ' ', {}, 'keyup')
    expect(tuesday.getAttribute('aria-checked')).equals('true')
    expect(await key(tuesday, 'a')).equals(false)
    await key(tuesday, 'Enter')
    await key(tuesday, 'Enter', {}, 'keyup')
    expect(tuesday.getAttribute('aria-checked')).equals('false')
  })

  it('keeps typed times in the draft on Enter, and saves once focus leaves the week', async () => {
    await mount()
    await typeInto('start', 'mon', '8am')
    expect(await key(field('start', 'mon'), 'Enter')).equals(true)
    expect(focusedId()).equals('week-end-mon')
    expect(field('start', 'mon').value).equals('8:00 AM')
    await fill(field('end', 'mon'), '6pm')
    await key(field('end', 'mon'), 'Enter')
    expect(focusedId()).equals('week-start-wed')
    expect(busy()).equals('true')
    expect(calls).deep.equals([])
    // Enter on the last field leaves the week.
    await focus(field('end', 'wed'))
    expect(await key(field('end', 'wed'), 'Enter')).equals(true)
    await wait()
    expect(focusedId()).not.equals('week-end-wed')
    expect(calls).deep.equals([
      [{ weekday: 1, start: '08:00', end: '18:00' }, WEDNESDAY]
    ])
  })

  it('saves Monday’s start and end typed in turn once, when focus leaves the week', async () => {
    await mount()
    await typeInto('start', 'mon', '730')
    await key(field('start', 'mon'), 'Tab')
    await fill(field('end', 'mon'), '1630')
    await blur(field('end', 'mon'))
    expect(calls).deep.equals([
      [{ weekday: 1, start: '07:30', end: '16:30' }, WEDNESDAY]
    ])
  })

  it('does not count a time typed back as it was as a change', async () => {
    await mount()
    await typeInto('start', 'mon', '9am')
    await key(field('start', 'mon'), 'Enter')
    expect(busy()).equals('false')
    await blur(field('end', 'mon'))
    expect(calls).deep.equals([])
  })

  it('moves on with the return key on a phone, Done on the last field', async () => {
    const was = Platform.OS
    try {
      Platform.OS = 'ios'
      await mount()
      await typeInto('start', 'mon', '7')
      const props = propsWith(field('start', 'mon'), 'submitBehavior')
      expect(props).deep.include({
        returnKeyType: 'next',
        submitBehavior: 'submit'
      })
      expect(props.onKeyPress).equals(undefined)
      await act(async () => {
        ;(props.onSubmitEditing as () => void)()
      })
      await wait()
      expect(focusedId()).equals('week-end-mon')
      expect(field('start', 'mon').value).equals('7:00 AM')
      expect(calls).deep.equals([])
      // A refused time stays.
      await fill(field('end', 'mon'), '6am')
      await act(async () => {
        ;(
          propsWith(field('end', 'mon'), 'submitBehavior')
            .onSubmitEditing as () => void
        )()
      })
      expect(focusedId()).equals('week-end-mon')
      expect(propsWith(field('end', 'wed'), 'submitBehavior')).deep.include({
        returnKeyType: 'done',
        submitBehavior: 'blurAndSubmit'
      })
    } finally {
      Platform.OS = was
    }
  })

  it('keeps the burst open while a phone moves the focus on, whichever event lands first', async () => {
    const was = Platform.OS
    try {
      Platform.OS = 'android'
      await mount()
      await typeInto('start', 'mon', '7')
      // The end field's native focus lands a moment after the start's blur.
      const end = field('end', 'mon')
      const focusEnd = end.focus.bind(end)
      end.focus = () => undefined
      await act(async () => {
        ;(
          propsWith(field('start', 'mon'), 'submitBehavior')
            .onSubmitEditing as () => void
        )()
      })
      await blur(field('start', 'mon'))
      await wait(20)
      expect(calls).deep.equals([])
      await act(async () => {
        focusEnd()
      })
      await blur(end)
      expect(calls).deep.equals([
        [{ weekday: 1, start: '07:00', end: '17:00' }, WEDNESDAY]
      ])
    } finally {
      Platform.OS = was
    }
  })

  it('scrolls the week sideways to the whole column the return key moves the focus into, on a phone', async () => {
    const was = Platform.OS
    try {
      Platform.OS = 'android'
      await mount({
        value: WEEK_COLUMNS.map(day => ({
          weekday: day.weekday,
          start: '09:00',
          end: '17:00'
        }))
      })
      type Laid = HTMLElement & {
        __reactLayoutHandler?: (event: {
          nativeEvent: {
            layout: { x: number; y: number; width: number; height: number }
          }
        }) => void
      }
      const lay = async (node: Laid, width: number): Promise<void> => {
        await act(async () => {
          node.__reactLayoutHandler!({
            nativeEvent: { layout: { x: 0, y: 0, width, height: 0 } }
          })
        })
      }
      // A phone's card: four columns in view, the table 300 points wide.
      await lay(el('week-frame'), 370)
      const table = [...document.querySelectorAll<Laid>('div')].find(
        node => 'scrollResponderScrollNativeHandleToKeyboard' in node
      )!
      // The test DOM's element.scroll moves nothing; scroll as a phone does.
      Object.defineProperty(table, 'scroll', {
        configurable: true,
        value: (options: ScrollToOptions) => {
          table.scrollLeft = options.left ?? 0
        }
      })
      await lay(table, 300)
      /** Where column `index`'s right edge meets the table's. */
      const showing = (index: number): number => {
        const column = field('start', KEYS[index]).parentElement!.parentElement!
          .parentElement!
        const width = parseFloat(getComputedStyle(column).width)
        const gap = parseFloat(getComputedStyle(column).marginLeft)
        return Math.max(0, gap + index * (width + gap) + width - 300)
      }
      expect(showing(4)).greaterThan(showing(3))
      await focus(field('end', 'thu'))
      expect(table.scrollLeft).equals(showing(3))
      // Next from Thursday's end: Friday's start, off the right edge, comes
      // into view whole.
      await act(async () => {
        ;(
          propsWith(field('end', 'thu'), 'submitBehavior')
            .onSubmitEditing as () => void
        )()
      })
      await wait()
      expect(focusedId()).equals('week-start-fri')
      expect(table.scrollLeft).equals(showing(4))
    } finally {
      Platform.OS = was
    }
  })

  it('drops the text of a field whose day is turned off while it has focus', async () => {
    await mount()
    await typeInto('start', 'mon', 'abc')
    await key(field('start', 'mon'), 'Enter')
    expect(alert()).not.equals(null)
    // A phone's tap on the day button leaves the field focused.
    await press(el('week-day-mon'))
    expect(alert()).equals(null)
    expect(field('start', 'mon').value).equals('9:00 AM')
    expect(field('start', 'mon').readOnly).equals(true)
  })

  it('ignores the submit on the web, where Enter moves on', async () => {
    await mount()
    await typeInto('start', 'mon', '7')
    await act(async () => {
      ;(
        propsWith(field('start', 'mon'), 'submitBehavior')
          .onSubmitEditing as () => void
      )()
    })
    expect(focusedId()).equals('week-start-mon')
    expect(field('start', 'mon').value).equals('7')
  })

  it('shows the compact form on a compact column, and the full form when focused', async () => {
    await mount()
    const compact = { widthRem: 5, compact: true }
    expect(frame().renderColumn(0, compact).start.props.text).equals('9a')
    expect(frame().renderColumn(2, compact).start.props.text).equals('4p')
    expect(
      frame().renderColumn(0, { widthRem: 7, compact: false }).start.props.text
    ).equals('9:00 AM')
    await focus(field('start', 'mon'))
    expect(frame().renderColumn(0, compact).start.props.text).equals('9:00 AM')
  })

  it('rounds typed times to 30 minutes on practice hours', async () => {
    await mount({ minuteStep: 30 })
    expect(track('mon').minuteStep).equals(30)
    await typeInto('start', 'mon', '4:20')
    await blur(field('start', 'mon'))
    expect(field('start', 'mon').value).equals('4:30 AM')
    expect(calls).deep.equals([
      [{ weekday: 1, start: '04:30', end: '17:00' }, WEDNESDAY]
    ])
  })

  it('fades a day’s pill between solid and greyed as it is turned off and on, moving nothing', async () => {
    await mount()
    await press(el('week-day-mon'))
    await wait(40)
    expect(pillOpacity('mon')).greaterThan(0.5).and.lessThan(1)
    await wait(250)
    expect(pillOpacity('mon')).equals(0.5)
    await press(el('week-day-mon'))
    await wait(40)
    expect(pillOpacity('mon')).greaterThan(0.5).and.lessThan(1)
    await wait(250)
    expect(pillOpacity('mon')).equals(1)
  })

  it('reads only: no toggle, no edit, and the locked look', async () => {
    await mount({ readOnly: true })
    const theme = getTheme()
    const monday = el('week-day-mon')
    expect(monday.getAttribute('aria-disabled')).equals('true')
    expect(monday.getAttribute('aria-checked')).equals('true')
    await press(monday)
    expect(await key(monday, ' ')).equals(true)
    expect(monday.getAttribute('aria-checked')).equals('true')
    expect(styleOf(monday).opacity).equals(0.5)
    const style = styleOf(el('week-pill-mon'))
    expect(style).deep.include({
<<<<<<< origin/develop
      backgroundColor: theme.inputBackgroundColor,
=======
      backgroundColor: theme.scoreActionColor,
>>>>>>> paul/schedulingImprovements
      shadowColor: theme.buttonShadowColor
    })
    expect(getComputedStyle(monday.parentElement!).opacity).equals('0.5')
    expect(style.borderWidth).equals(undefined)
    // An off day still reads as off.
    expect(pillOpacity('mon')).equals(1)
    expect(pillOpacity('tue')).equals(0.5)
    const start = field('start', 'mon')
    expect(start.readOnly).equals(true)
    expect(start.getAttribute('tabindex')).equals('-1')
    expect(styleOf(start)).deep.include({
      color: theme.secondaryTextColor,
      borderStyle: 'dashed',
      borderWidth: 1
    })
    expect(dimmed(start)).equals(1)
    expect(dimmed(field('start', 'tue'))).equals(0.5)
    expect(track('mon')).deep.include({ readOnly: true, off: false })
    expect(track('tue')).deep.include({ readOnly: true, off: true })
    expect(tabbables().filter(id => id.startsWith('week-'))).deep.equals([])
    await wait(1600)
    expect(calls).deep.equals([])
  })

  it('mounts a read-only week in one render', async () => {
    let commits = 0
    document.body.replaceChildren()
    const host = document.createElement('div')
    document.body.append(host)
    container = host
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <Profiler
            id="week"
            onRender={() => {
              commits++
            }}
          >
            <WeekScheduleBlocks
              value={[MONDAY, WEDNESDAY]}
              readOnly
              onChange={hours => calls.push(hours)}
            />
          </Profiler>
        </ThemeProvider>
      )
    })
    expect(commits).equals(1)
    expect(el('week-day-mon').getAttribute('aria-checked')).equals('true')
  })

  it('draws a burst’s save once, not again for the host’s echo of it', async () => {
    let commits = 0
    function Following(): React.ReactElement {
      const [value, setValue] = useState([MONDAY, WEDNESDAY])
      return (
        <Profiler
          id="week"
          onRender={() => {
            commits++
          }}
        >
          <WeekScheduleBlocks
            value={value}
            onChange={hours => {
              calls.push(hours)
              setValue(hours)
            }}
          />
        </Profiler>
      )
    }
    await render(<Following />)
    await press(el('week-day-fri'))
    const before = commits
    await wait(1600)
    expect(calls).deep.equals([
      [MONDAY, WEDNESDAY, { weekday: 5, start: '00:00', end: '24:00' }]
    ])
    // The send and the host's new value land in one commit.
    expect(commits - before).equals(1)
    expect(busy()).equals('false')
  })

  it('draws only the column that changed: a snap, a keystroke or a toggle', async () => {
    await mount()
    /** The props React last committed to a node. */
    const committed = (node: Element): unknown =>
      (node as unknown as Record<string, unknown>)[
        Object.keys(node).find(name => name.startsWith('__reactProps'))!
      ]
    /** A column's track, fields and day button, as last committed. */
    const column = (dayKey: string): unknown[] =>
      [
        `week-track-${dayKey}`,
        `week-block-${dayKey}`,
        `week-start-${dayKey}`,
        `week-end-${dayKey}`,
        `week-day-${dayKey}`
      ].map(id => committed(el(id)))
    const others = KEYS.filter(dayKey => dayKey !== 'mon')
    const before = others.map(column)
    const monday = column('mon')
    const unchanged = (): void => {
      others.forEach((dayKey, index) => {
        column(dayKey).forEach((props, part) =>
          expect(props, `${dayKey} ${part}`).equals(before[index][part])
        )
      })
    }
    // A drag's snap on Monday.
    await act(async () => {
      track('mon').onDragStart()
    })
    await act(async () => {
      track('mon').onDragMove('09:00', '17:15')
    })
    expect(field('end', 'mon').value).equals('5:15 PM')
    expect(committed(el('week-block-mon'))).not.equals(monday[1])
    unchanged()
    await act(async () => {
      track('mon').onDragEnd('09:00', '17:15')
    })
    // A keystroke in Monday's start, and Monday turned off.
    await typeInto('start', 'mon', '8')
    unchanged()
    await blur(field('start', 'mon'))
    await press(el('week-day-mon'))
    expect(el('week-day-mon').getAttribute('aria-checked')).equals('false')
    unchanged()
  })

  it('passes the track its day, label, times and step', async () => {
    await mount({ label: 'League hours' })
    expect(track('wed')).deep.include({
      label: 'League hours',
      start: '16:00',
      end: '18:00',
      off: false,
      readOnly: false,
      minuteStep: 5
    })
  })

  it('follows a drag in the fields, ends no burst while it holds, and saves after the idle', async () => {
    await mount()
    await act(async () => {
      track('mon').onDragStart()
    })
    await act(async () => {
      track('mon').onDragMove('09:00', '18:00')
    })
    expect(field('end', 'mon').value).equals('6:00 PM')
    expect(busy()).equals('true')
    // Focus leaving the week while the drag holds the block saves nothing.
    await focus(field('start', 'wed'))
    await blur(field('start', 'wed'))
    expect(calls).deep.equals([])
    await act(async () => {
      track('mon').onDragEnd('09:00', '18:30')
    })
    await wait(1600)
    expect(calls).deep.equals([
      [{ weekday: 1, start: '09:00', end: '18:30' }, WEDNESDAY]
    ])
  })

  it('follows a mouse drag through the track on the web, and saves its times once after the idle', async () => {
    await mount()
    /** A mouse's pointer event, at `clientY` points down the track. */
    async function pointer(
      type: 'pointerdown' | 'pointermove' | 'pointerup',
      clientY: number
    ): Promise<void> {
      const event = new window.MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX: 10,
        clientY,
        button: 0
      })
      Object.defineProperty(event, 'pointerType', { value: 'mouse' })
      await act(async () => {
        ;(type === 'pointerdown' ? el('week-track-mon') : window).dispatchEvent(
          event
        )
      })
    }
    // 16 points an hour: Monday's block ends at 5:00 PM, 272 points down.
    await pointer('pointerdown', 272 + 4)
    await pointer('pointermove', 272 + 4 + 8)
    expect(field('end', 'mon').value).equals('5:30 PM')
    expect(busy()).equals('true')
    await pointer('pointermove', 272 + 4 + 16)
    await pointer('pointerup', 272 + 4 + 16)
    expect(field('end', 'mon').value).equals('6:00 PM')
    expect(calls).deep.equals([])
    await wait(1600)
    expect(calls).deep.equals([
      [{ weekday: 1, start: '09:00', end: '18:00' }, WEDNESDAY]
    ])
  })

  it('lets another field take the focus from a time refused for its order, and keeps the message', async () => {
    await mount({ value: [{ weekday: 1, start: '17:00', end: '21:00' }] })
    // 10 PM is after Monday's end: the tap on the end, to fix it there,
    // takes the focus, and the start goes back to its time.
    await typeInto('start', 'mon', '10pm')
    await focus(field('end', 'mon'))
    expect(focusedId()).equals('week-end-mon')
    expect(field('start', 'mon').value).equals('5:00 PM')
    expect(alert()!.textContent).equals('The end must be after the start')
    await fill(field('end', 'mon'), '11pm')
    expect(alert()).equals(null)
    await focus(field('start', 'mon'))
    await fill(field('start', 'mon'), '10pm')
    await blur(field('start', 'mon'))
    expect(calls).deep.equals([[{ weekday: 1, start: '22:00', end: '23:00' }]])
  })

  it('drops refused text whose day the host’s hours turn off, and lets the week go on', async () => {
    await mount()
    await typeInto('start', 'mon', 'abc')
    await blur(field('start', 'mon'))
    expect(alert()!.textContent).equals('Type a time such as 4:30 PM')
    // The host's hours turn Monday off, as a failed save's answer can.
    await act(async () => {
      set({ value: [WEDNESDAY] })
    })
    expect(alert()).equals(null)
    // An off day the host's hours leave out shows all day.
    expect(field('start', 'mon').value).equals('12:00 AM')
    expect(field('start', 'mon').readOnly).equals(true)
    await typeInto('start', 'wed', '5pm')
    expect(focusedId()).equals('week-start-wed')
    expect(field('start', 'wed').value).equals('5pm')
    await blur(field('start', 'wed'))
    expect(calls).deep.equals([[{ weekday: 3, start: '17:00', end: '18:00' }]])
  })

  it('keeps a typed time through a mouse press on its day’s block that does not move it', async () => {
    await mount()
    await typeInto('start', 'mon', '4pm')
    // A mouse press on Monday's block, 200 points down, let go where it
    // went down: the field keeps the focus and its typed time.
    for (const type of ['pointerdown', 'pointerup'] as const) {
      const event = new window.MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX: 10,
        clientY: 200,
        button: 0
      })
      Object.defineProperty(event, 'pointerType', { value: 'mouse' })
      await act(async () => {
        ;(type === 'pointerdown' ? el('week-track-mon') : window).dispatchEvent(
          event
        )
      })
    }
    expect(focusedId()).equals('week-start-mon')
    expect(field('start', 'mon').value).equals('4pm')
    await blur(field('start', 'mon'))
    expect(calls).deep.equals([
      [{ weekday: 1, start: '16:00', end: '17:00' }, WEDNESDAY]
    ])
  })

  it('keeps a time typed and kept while a still press holds its day’s block', async () => {
    await mount()
    await typeInto('start', 'mon', '4pm')
    const mouse = async (
      type: 'pointerdown' | 'pointerup',
      target: EventTarget
    ): Promise<void> => {
      const event = new window.MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX: 10,
        clientY: 200,
        button: 0
      })
      Object.defineProperty(event, 'pointerType', { value: 'mouse' })
      await act(async () => {
        target.dispatchEvent(event)
      })
    }
    // The mouse holds Monday's block; Tab keeps 4 PM and moves on.
    await mouse('pointerdown', el('week-track-mon'))
    expect(await key(field('start', 'mon'), 'Tab')).equals(true)
    expect(focusedId()).equals('week-end-mon')
    expect(field('start', 'mon').value).equals('4:00 PM')
    // Let go where it went down: the block moved nothing, and the day keeps
    // the typed start.
    await mouse('pointerup', window)
    expect(field('start', 'mon').value).equals('4:00 PM')
    await blur(field('end', 'mon'))
    expect(calls).deep.equals([
      [{ weekday: 1, start: '16:00', end: '17:00' }, WEDNESDAY]
    ])
  })

  it('sets aside a focused field’s typed time when its day’s block is dragged or stepped, and follows the block', async () => {
    await mount()
    // A phone's field keeps the focus through a long-press drag.
    await typeInto('start', 'mon', '8am')
    await act(async () => {
      track('mon').onDragStart()
    })
    await act(async () => {
      track('mon').onDragMove('10:00', '18:00')
    })
    expect(field('start', 'mon').value).equals('10:00 AM')
    expect(field('end', 'mon').value).equals('6:00 PM')
    await act(async () => {
      track('mon').onDragEnd('10:00', '18:00')
    })
    expect(focusedId()).equals('week-start-mon')
    expect(field('start', 'mon').value).equals('10:00 AM')
    // Leaving the field keeps the dragged times; no typed 8am over them.
    await blur(field('start', 'mon'))
    expect(calls).deep.equals([
      [{ weekday: 1, start: '10:00', end: '18:00' }, WEDNESDAY]
    ])
    // A step of the adjustable block does the same, and typing goes on from
    // the block's times.
    await typeInto('end', 'mon', '7pm')
    await act(async () => {
      track('mon').onAdjust('10:15', '18:15')
    })
    expect(field('end', 'mon').value).equals('6:15 PM')
    await fill(field('end', 'mon'), '9pm')
    await blur(field('end', 'mon'))
    expect(calls.at(-1)).deep.equals([
      { weekday: 1, start: '10:15', end: '21:00' },
      WEDNESDAY
    ])
  })

  it('keeps a day turned off under a held block off, and saves no refused change again', async () => {
    /** A mouse's pointer event, at `clientY` points down a track. */
    async function pointer(
      type: 'pointerdown' | 'pointermove' | 'pointerup',
      clientY: number,
      dayKey = 'mon'
    ): Promise<void> {
      const event = new window.MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX: 10,
        clientY,
        button: 0
      })
      Object.defineProperty(event, 'pointerType', { value: 'mouse' })
      await act(async () => {
        ;(type === 'pointerdown'
          ? el(`week-track-${dayKey}`)
          : window
        ).dispatchEvent(event)
      })
    }
    await mount()
    // Monday's block held and moved, then its day turned off under it.
    await pointer('pointerdown', 272 + 4)
    await pointer('pointermove', 272 + 4 + 16)
    expect(field('end', 'mon').value).equals('6:00 PM')
    await press(el('week-day-mon'))
    await pointer('pointerup', 272 + 4 + 16)
    expect(el('week-day-mon').getAttribute('aria-checked')).equals('false')
    await wait(1600)
    expect(calls).deep.equals([[WEDNESDAY]])
    // The host takes Wednesday away under a held block that has not moved,
    // as a refused save's revert does: it stays off, and nothing is saved.
    await pointer('pointerdown', 256 + 4, 'wed')
    await act(async () => {
      set({ value: [] })
    })
    await pointer('pointerup', 256 + 4)
    expect(el('week-day-wed').getAttribute('aria-checked')).equals('false')
    await wait(1600)
    expect(calls).deep.equals([[WEDNESDAY]])
    expect(busy()).equals('false')
  })

  it('saves an adjustable step after the idle, and waits while a field has focus', async () => {
    await mount()
    await act(async () => {
      track('wed').onAdjust('16:05', '18:05')
    })
    await focus(field('start', 'mon'))
    await wait(1600)
    expect(calls).deep.equals([])
    await blur(field('start', 'mon'))
    expect(calls).deep.equals([
      [MONDAY, { weekday: 3, start: '16:05', end: '18:05' }]
    ])
  })

  describe('on unmount', () => {
    it('saves a pending burst before the host’s own cleanups', async () => {
      let gone = false
      const seen: boolean[] = []
      function Parent(): React.ReactElement {
        useEffect(
          () => () => {
            gone = true
          },
          []
        )
        return (
          <WeekScheduleBlocks
            value={[MONDAY]}
            onChange={hours => {
              calls.push(hours)
              seen.push(gone)
            }}
          />
        )
      }
      await render(<Parent />)
      await press(el('week-day-tue'))
      await unmount()
      expect(calls).deep.equals([
        [MONDAY, { weekday: 2, start: '00:00', end: '24:00' }]
      ])
      expect(seen).deep.equals([false])
    })

    it('saves a time still being typed', async () => {
      await mount()
      await typeInto('end', 'mon', '4pm')
      await unmount()
      expect(calls).deep.equals([
        [{ weekday: 1, start: '09:00', end: '16:00' }, WEDNESDAY]
      ])
    })

    it('drops text that is not a time, saving nothing else', async () => {
      await mount()
      await typeInto('end', 'mon', '25')
      await unmount()
      expect(calls).deep.equals([])
    })

    it('saves nothing with no burst pending', async () => {
      await mount()
      await focus(field('end', 'mon'))
      await unmount()
      expect(calls).deep.equals([])
    })
  })

  it('takes a new value only with no burst pending', async () => {
    await mount()
    await act(async () => {
      set({ value: [WEDNESDAY] })
    })
    expect(el('week-day-mon').getAttribute('aria-checked')).equals('false')
    await press(el('week-day-fri'))
    await act(async () => {
      set({ value: [MONDAY] })
    })
    // The draft stays: Friday on, Wednesday kept, Monday off.
    expect(el('week-day-fri').getAttribute('aria-checked')).equals('true')
    expect(el('week-day-wed').getAttribute('aria-checked')).equals('true')
    expect(el('week-day-mon').getAttribute('aria-checked')).equals('false')
    await wait(1600)
    expect(calls).deep.equals([
      [WEDNESDAY, { weekday: 5, start: '00:00', end: '24:00' }]
    ])
  })

  it('drops a pending burst when the week turns read-only', async () => {
    await mount()
    await press(el('week-day-fri'))
    await typeInto('start', 'mon', '5')
    expect(busy()).equals('true')
    await act(async () => {
      set({ readOnly: true })
    })
    expect(busy()).equals('false')
    expect(el('week-day-fri').getAttribute('aria-checked')).equals('false')
    await blur(field('start', 'mon'))
    await wait(1600)
    await unmount()
    expect(calls).deep.equals([])
  })

  it('reads busy from a burst’s first change until the host’s save answers', async () => {
    follow = true
    await mount()
    expect(busy()).equals('false')
    await act(async () => {
      set({ saving: true })
    })
    expect(busy()).equals('true')
    await act(async () => {
      set({ saving: false })
    })
    expect(busy()).equals('false')
    await typeInto('start', 'mon', '6')
    await key(field('start', 'mon'), 'Enter')
    expect(busy()).equals('true')
    // The host's save is in flight once the burst is sent.
    await act(async () => {
      set({ saving: true })
    })
    await blur(field('end', 'mon'))
    expect(calls.length).equals(1)
    expect(busy()).equals('true')
    await act(async () => {
      set({ saving: false })
    })
    expect(busy()).equals('false')
  })

  describe('on a phone, with its keyboard', () => {
    type Listener = () => void
    const was = Platform.OS
    const real = Object.getOwnPropertyDescriptors(Keyboard)
    const inputs = window.HTMLInputElement.prototype
    const rect = Object.getOwnPropertyDescriptor(
      inputs,
      'getBoundingClientRect'
    )
    let listeners: Listener[]
    let visible: boolean
    let scrolled: Array<[unknown, number]>
    beforeEach(() => {
      Platform.OS = 'android'
      listeners = []
      visible = false
      scrolled = []
      Object.defineProperty(inputs, 'getBoundingClientRect', {
        configurable: true,
        value: (): Partial<DOMRect> => ({
          top: 700,
          left: 0,
          width: 80,
          height: 48
        })
      })
      Object.assign(Keyboard, {
        metrics: () =>
          visible
            ? { screenX: 0, screenY: 600, width: 400, height: 300 }
            : undefined,
        isVisible: () => visible,
        addListener: (event: string, listener: Listener) => {
          if (event === 'keyboardDidShow') listeners.push(listener)
          return {
            remove: () => {
              listeners = listeners.filter(item => item !== listener)
            }
          }
        }
      })
    })
    afterEach(() => {
      Platform.OS = was
      delete (Keyboard as { metrics?: unknown }).metrics
      Object.defineProperties(Keyboard, real)
      if (rect == null)
        delete (inputs as { getBoundingClientRect?: unknown })
          .getBoundingClientRect
      else Object.defineProperty(inputs, 'getBoundingClientRect', rect)
    })

    it('scrolls a focused field the keyboard covers up above it', async () => {
      await mount({
        scrollToKeyboard: (input, gap) => {
          scrolled.push([input, gap])
        }
      })
      await focus(field('end', 'mon'))
      expect(scrolled).deep.equals([])
      visible = true
      await act(async () => {
        for (const listener of listeners) listener()
      })
      await wait()
      expect(scrolled).deep.equals([[field('end', 'mon'), KEYBOARD_GAP]])
      // With the keyboard already up, the next field scrolls at once.
      await focus(field('start', 'wed'))
      expect(scrolled.length).equals(2)
      await blur(field('start', 'wed'))
      expect(listeners.length).equals(0)
    })

    it('asks nothing of a host that gives no scroll', async () => {
      visible = true
      await mount()
      await focus(field('end', 'mon'))
      expect(scrolled).deep.equals([])
    })
  })
})
