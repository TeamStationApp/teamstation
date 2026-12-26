import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act, Profiler, useEffect, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AccessibilityInfo, Keyboard, Platform, StyleSheet } from 'react-native'

import type { WeekdayHours } from '../../common/weeklyHours'
import {
  borderInkOf,
  cssColor,
  eachFrame,
  expectEased,
  inkOf
} from '../../test/easedColors'
import { installFrameClock } from '../../test/frameClock'
import { steadily } from '../../test/steadyClock'
import { changeTheme, getTheme, ThemeProvider } from '../theme/ThemeContext'
import { tsBallpark } from '../theme/tsBallpark'
import { tsDark } from '../theme/tsDark'
import { CardThemeScope } from './ActionRow'
import { KEYBOARD_GAP } from './keyboardGap'
import { ShowWithField } from './usePageKeyboard'
import {
  WeekScheduleBlocks,
  type WeekScheduleBlocksProps
} from './WeekScheduleBlocks'
import { WEEK_COLUMNS } from './weekScheduleDays'

const MONDAY: WeekdayHours = { weekday: 1, start: '09:00', end: '17:00' }
const WEDNESDAY: WeekdayHours = { weekday: 3, start: '16:00', end: '18:00' }
const KEYS = WEEK_COLUMNS.map(day => day.key)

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
    await layWidth(1200)
  }
  async function layWidth(width: number): Promise<void> {
    const frame = document.querySelector<
      Element & {
        __reactLayoutHandler?: (event: {
          nativeEvent: { layout: { width: number; height: number } }
        }) => void
      }
    >('[data-testid="week-frame"]')
    await act(async () => {
      frame?.__reactLayoutHandler?.({
        nativeEvent: { layout: { width, height: 0 } }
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
  /** The opacity a field's wrapper draws it at now. */
  function dimmed(input: HTMLInputElement): number {
    return Number(getComputedStyle(input.parentElement!).opacity)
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
  /** The message on show; one that is leaving is hidden as it fades. */
  function alert(): HTMLElement | null {
    return (
      [
        ...document.querySelectorAll<HTMLElement>('[data-testid="week-error"]')
      ].find(node => node.closest('[aria-hidden="true"]') == null) ?? null
    )
  }
  /** The view that places a message over the week: around its own box. */
  function placed(line: HTMLElement): CSSStyleDeclaration {
    return getComputedStyle(line.parentElement!.parentElement!)
  }
  /** The messages fading out, which the browser draws until they have. */
  function leavingMessages(): HTMLElement[] {
    return [
      ...document.querySelectorAll<HTMLElement>(
        '[aria-hidden="true"] [data-testid="week-error"]'
      )
    ]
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

  it(
    'eases its day buttons dim as it turns read-only, and back',
    steadily(async () => {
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
  )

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
    await wait(260)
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
    expect(dimmed(start)).equals(1)
    expect(calls.at(-1)).deep.equals([MONDAY, WEDNESDAY])
  })

  it('dims a day’s fields as it turns off and brightens them as it turns on, and draws one already off dimmed', async () => {
    const clock = installFrameClock(performance.now())
    try {
      await mount()
      const off = field('start', 'thu')
      expect(dimmed(off)).equals(0.5)
      expect(await eachFrame(clock, 20, () => dimmed(off))).deep.equals(
        Array(20).fill(0.5)
      )
      const pair = [field('start', 'mon'), field('end', 'mon')]
      const shades = (): number[] => pair.map(dimmed)
      for (const [from, to] of [
        [1, 0.5],
        [0.5, 1]
      ]) {
        await press(el('week-day-mon'))
        // Not in the frame that turned it.
        expect(shades()).deep.equals([from, from])
        const seen = await eachFrame(clock, 20, shades)
        for (const index of [0, 1]) {
          const path = seen.map(both => both[index])
          expect(
            path.filter(shade => shade > 0.5 && shade < 1).length,
            path.join(' ')
          ).greaterThan(2)
          const sorted = [...path].sort((a, b) => (a - b) * (to - from))
          expect(path, 'never turning back').deep.equals(sorted)
          expect(path.at(-1)).equals(to)
        }
      }
    } finally {
      clock.restore()
    }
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
    await wait(260)
    expect(borderInkOf(start)).equals(
      cssColor(getTheme().inputFocusBorderColor)
    )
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

  /** Under the fields of each row, in a week laid out at its usual heights. */
  const UNDER = { start: '92px', end: '532px' }

  it('draws a refused time’s message under its field’s row, over the week, on the card', async () => {
    await mount()
    for (const role of ['end', 'start'] as const) {
      await typeInto(role, 'mon', 'x')
      await key(field(role, 'mon'), 'Enter')
      const line = alert()!
      expect(line.textContent).equals('Type a time such as 4:30 PM')
      expect(placed(line).position).equals('absolute')
      expect(placed(line).top).equals(UNDER[role])
      const card = getTheme()
      expect(styleOf(line)).deep.include({
        color: card.cardDangerColor,
        fontSize: card.rem(0.9375),
        lineHeight: card.rem(1.25)
      })
      expect(styleOf(line.parentElement!)).deep.include({
        backgroundColor: card.cardBackgroundColor,
        borderRadius: card.rem(card.radiusRem),
        padding: card.rem(card.spaceXsRem)
      })
      // In the frame's own layer: out of the sideways scroll, and taking no
      // touch from the tracks under it.
      const layer = el('week-message')
      expect(layer.contains(line)).equals(true)
      expect(el('week-frame').contains(layer)).equals(true)
      expect(styleOf(layer).pointerEvents).equals('none')
      await key(field(role, 'mon'), 'Escape')
      expect(alert()).equals(null)
    }
  })

  it('draws nothing after the week’s frame, with a message or without, in a host’s card or its own', async () => {
    for (const inCard of [false, true]) {
      await mount({ inCard })
      const parts = week().children.length
      expect(parts).equals(1)
      expect(week().lastElementChild!.contains(el('week-axis'))).equals(true)
      await typeInto('start', 'mon', 'x')
      await key(field('start', 'mon'), 'Enter')
      expect(alert()).not.equals(null)
      expect(week().children.length).equals(parts)
      await unmount()
    }
  })

  it(
    'moves an order message with the focus to the other row, the last one keeping its place as it fades',
    steadily(async () => {
      await mount()
      for (const [from, to, text] of [
        ['start', 'end', '6pm'],
        ['end', 'start', '8am']
      ] as const) {
        await typeInto(from, 'mon', text)
        await key(field(from, 'mon'), 'Enter')
        expect(placed(alert()!).top).equals(UNDER[from])
        // Seen, before it leaves.
        await wait(200)
        await focus(field(to, 'mon'))
        expect(focusedId()).equals(`week-${to}-mon`)
        expect(alert()!.textContent).equals('The end must be after the start')
        expect(placed(alert()!).top).equals(UNDER[to])
        expect(leavingMessages().map(line => placed(line).top)).to.include(
          UNDER[from]
        )
        // One over the other: in a column, the new one would stand a week's
        // height too low until the last had gone.
        const faces = [...el('week-message').children]
        expect(faces.length).greaterThan(1)
        for (const face of faces) {
          const { position, top } = getComputedStyle(face)
          expect([position, top]).deep.equals(['absolute', '0px'])
        }
        await fill(field(to, 'mon'), '')
        await key(field(to, 'mon'), 'Escape')
        expect(alert()).equals(null)
      }
    })
  )

  it('keeps the message by the field that takes the focus back, its text not a time', async () => {
    await mount()
    await typeInto('end', 'mon', 'abc')
    await focus(field('start', 'wed'))
    expect(focusedId()).equals('week-end-mon')
    expect(alert()!.textContent).equals('Type a time such as 4:30 PM')
    expect(placed(alert()!).top).equals(UNDER.end)
    expect(placed(alert()!).left).equals('4px')
  })

  for (const os of ['web', 'ios'] as const)
    it(`on ${os === 'web' ? 'the web' : 'a phone'}, eases a message’s fade to a stop as it comes and goes, its text whole and hidden from a screen reader at once as it goes`, async () => {
      const was = Platform.OS
      await mount()
      const clock = installFrameClock(performance.now())
      /** The message's opacity as it is seen, a frame at a time; none once it is gone. */
      const watch = async (): Promise<number[]> => {
        const seen: number[] = []
        for (let frame = 0; frame < 24; frame++) {
          await act(async () => {
            clock.advance(16)
          })
          const line = document.querySelector<HTMLElement>(
            '[data-testid="week-error"]'
          )
          if (line == null) break
          expect(line.textContent).equals('Type a time such as 4:30 PM')
          let least = 1
          for (let node = line; node !== week(); node = node.parentElement!) {
            const { opacity } = getComputedStyle(node)
            if (opacity !== '') least = Math.min(least, Number(opacity))
          }
          seen.push(least)
        }
        return seen
      }
      /** Each frame's step is no longer than the last, down to a small one. */
      const easesToStop = (seen: number[]): void => {
        const steps = seen
          .slice(1)
          .map((one, index) => Math.abs(one - seen[index]))
          .filter(step => step > 0)
        const most = steps.indexOf(Math.max(...steps))
        const slowing = steps.slice(most)
        expect(slowing.length).greaterThan(2)
        for (let at = 1; at < slowing.length; at++)
          expect(slowing[at]).at.most(slowing[at - 1] + 0.001)
        expect(slowing[slowing.length - 1]).lessThan(steps[most] / 4)
      }
      try {
        Platform.OS = os
        await typeInto('end', 'mon', 'x')
        await key(field('end', 'mon'), 'Enter')
        const comes = await watch()
        expect(comes[comes.length - 1]).equals(1)
        expect([...comes].sort((one, two) => one - two)).deep.equals(comes)
        easesToStop(comes)
        await fill(field('end', 'mon'), '5pm')
        expect(alert()).equals(null)
        const [line] = leavingMessages()
        expect(placed(line).top).equals(UNDER.end)
        const goes = await watch()
        expect([...goes].sort((one, two) => two - one)).deep.equals(goes)
        easesToStop(goes)
        await wait()
        expect(document.querySelector('[data-testid="week-error"]')).equals(
          null
        )
      } finally {
        clock.restore()
        Platform.OS = was
      }
    })

  it(
    'on a phone, shows a refused time’s message whole each time, Reduce Motion turned on or off while the week is open',
    steadily(async () => {
      const was = Platform.OS
      let change: ((reduced: boolean) => void) | undefined
      AccessibilityInfo.isReduceMotionEnabled = async () => false
      AccessibilityInfo.addEventListener = ((
        _name: string,
        heard: (reduced: boolean) => void
      ) => {
        change = heard
        return { remove: () => undefined }
      }) as typeof AccessibilityInfo.addEventListener
      await mount()
      try {
        Platform.OS = 'ios'
        for (const reduced of [false, true, true, false]) {
          await act(async () => {
            change!(reduced)
          })
          for (const role of ['end', 'start'] as const) {
            await typeInto(role, 'mon', 'abc')
            await key(field(role, 'mon'), 'Enter')
            await wait(300)
            const line = alert()!
            expect(line.textContent).equals('Type a time such as 4:30 PM')
            // What each view is drawn with, under any fade that plays over it.
            for (let node = line; node !== week(); node = node.parentElement!) {
              const { opacity } = getComputedStyle(node)
              expect(opacity === '' ? 1 : Number(opacity)).equals(1)
            }
            // Typing takes it away: a phone's keyboard has no Escape.
            await fill(field(role, 'mon'), role === 'end' ? '5pm' : '9am')
            expect(alert()).equals(null)
            await wait(300)
          }
        }
      } finally {
        Platform.OS = was
      }
    })
  )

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

  it(
    'fades a day’s pill between solid and greyed as it is turned off and on, moving nothing',
    steadily(async () => {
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
  )

  it('reads only: no toggle, no edit, and the locked look', async () => {
    await mount({ readOnly: true })
    const theme = getTheme()
    const monday = el('week-day-mon')
    expect(monday.getAttribute('aria-disabled')).equals('true')
    expect(monday.getAttribute('aria-checked')).equals('true')
    await press(monday)
    expect(await key(monday, ' ')).equals(true)
    expect(monday.getAttribute('aria-checked')).equals('true')
    const style = styleOf(el('week-pill-mon'))
    expect(style).deep.include({
      backgroundColor: theme.scoreActionColor,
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
      borderStyle: 'dashed',
      borderWidth: 1
    })
    expect(inkOf(start)).equals(cssColor(theme.secondaryTextColor))
    expect(dimmed(start)).equals(1)
    expect(dimmed(field('start', 'tue'))).equals(0.5)
    expect(track('mon')).deep.include({ readOnly: true, off: false })
    expect(track('tue')).deep.include({ readOnly: true, off: true })
    expect(tabbables().filter(id => id.startsWith('week-'))).deep.equals([])
    await wait(1600)
    expect(calls).deep.equals([])
  })

  /** The fields of the days that are on. */
  function onFields(): HTMLInputElement[] {
    return ['mon', 'wed'].flatMap(day => [
      field('start', day),
      field('end', day)
    ])
  }
  const [open, shut] = [
    tsBallpark.inputTextColor,
    tsBallpark.secondaryTextColor
  ].map(cssColor)

  for (const reduced of [false, true])
    it(`draws its fields dashed as it turns read-only and names them solid again after, their text colour eased${reduced ? ', with Reduce Motion on' : ''}`, async () => {
      prefer(reduced)
      await mount()
      const nodes = onFields()
      const borders = (): unknown[] =>
        onFields().map(node => styleOf(node).borderStyle)
      expect(borders()).deep.equals(Array(4).fill('solid'))
      expect(nodes.map(inkOf)).deep.equals(Array(4).fill(open))
      const clock = installFrameClock(performance.now())
      try {
        for (const [readOnly, border, from, to] of [
          [true, 'dashed', open, shut],
          [false, 'solid', shut, open]
        ] as const) {
          await act(async () => {
            set({ readOnly })
          })
          expect(borders()).deep.equals(Array(4).fill(border))
          // Not in the frame that turned it.
          expect(nodes.map(inkOf)).deep.equals(Array(4).fill(from))
          const seen = await eachFrame(clock, 20, () => nodes.map(inkOf))
          nodes.forEach((_, index) => {
            expectEased(
              seen.map(frame => frame[index]),
              from,
              to
            )
          })
        }
        expect(onFields()).deep.equals(nodes)
      } finally {
        clock.restore()
      }
    })

  it('on Android, waits four frames before its fields’ text colour eases', async () => {
    const was = Platform.OS
    try {
      Platform.OS = 'android'
      await mount()
      const start = field('start', 'mon')
      const clock = installFrameClock(performance.now())
      try {
        await act(async () => {
          set({ readOnly: true })
        })
        expect(styleOf(start).borderStyle).equals('dashed')
        expect(await eachFrame(clock, 4, () => inkOf(start))).deep.equals(
          Array(4).fill(open)
        )
        expectEased(await eachFrame(clock, 30, () => inkOf(start)), open, shut)
      } finally {
        clock.restore()
      }
    } finally {
      Platform.OS = was
    }
  })

  it('turns its fields’ text colour back from where it was when unlocked part way', async () => {
    await mount()
    const start = field('start', 'mon')
    const clock = installFrameClock(performance.now())
    try {
      await act(async () => {
        set({ readOnly: true })
      })
      const going = await eachFrame(clock, 4, () => inkOf(start))
      const reached = going.at(-1)!
      expect(reached).not.equals(open)
      expect(reached).not.equals(shut)
      await act(async () => {
        set({ readOnly: false })
      })
      expect(inkOf(start)).equals(reached)
      const back = await eachFrame(clock, 20, () => inkOf(start))
      expectEased(back, reached, open)
      expect(styleOf(start).borderStyle).equals('solid')
    } finally {
      clock.restore()
    }
  })

  for (const inCard of [true, false])
    it(`in the dark theme, eases a week in ${inCard ? 'its host’s' : 'its own'} card between the card’s colours`, async () => {
      changeTheme(tsDark)
      try {
        const week = <Host value={[MONDAY, WEDNESDAY]} inCard={inCard} />
        await render(inCard ? <CardThemeScope>{week}</CardThemeScope> : week)
        const start = field('start', 'mon')
        const [text, detail] = [
          tsDark.inputTextColor,
          tsDark.cardDetailColor
        ].map(cssColor)
        expect(inkOf(start)).equals(text)
        const clock = installFrameClock(performance.now())
        try {
          await act(async () => {
            set({ readOnly: true })
          })
          expectEased(
            await eachFrame(clock, 20, () => inkOf(start)),
            text,
            detail
          )
        } finally {
          clock.restore()
        }
      } finally {
        await unmount()
        changeTheme(tsBallpark)
      }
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

  it('eases the borders of the two fields the focus moves between, and draws no other', async () => {
    await mount()
    const theme = getTheme()
    const [plain, lit] = [
      theme.inputBorderColor,
      theme.inputFocusBorderColor
    ].map(cssColor)
    const fields = KEYS.flatMap(day => [field('start', day), field('end', day)])
    const [start, end, ...others] = fields
    /** The props React last committed to a field. */
    const committed = (node: Element): unknown =>
      (node as unknown as Record<string, unknown>)[
        Object.keys(node).find(name => name.startsWith('__reactProps'))!
      ]
    await focus(start)
    await wait(260)
    expect(fields.map(borderInkOf)).deep.equals([
      lit,
      ...Array(fields.length - 1).fill(plain)
    ])
    const [startWas, endWas, ...othersWere] = fields.map(committed)
    const clock = installFrameClock(performance.now())
    try {
      await focus(end)
      expect(document.activeElement).equals(end)
      // Not in the frame that moved it.
      expect([start, end].map(borderInkOf)).deep.equals([lit, plain])
      const seen = await eachFrame(clock, 20, () => fields.map(borderInkOf))
      expectEased(
        seen.map(colors => colors[0]),
        lit,
        plain
      )
      expectEased(
        seen.map(colors => colors[1]),
        plain,
        lit
      )
      for (const colors of seen)
        expect(colors.slice(2)).deep.equals(Array(others.length).fill(plain))
    } finally {
      clock.restore()
    }
    expect(getComputedStyle(end).borderTopWidth).equals('1px')
    expect(committed(start)).not.equals(startWas)
    expect(committed(end)).not.equals(endWas)
    others.forEach((node, index) => {
      expect(committed(node), node.dataset.testid).equals(othersWere[index])
    })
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

  describe('on an iPhone, with its keyboard', () => {
    type Listener = () => void
    const was = Platform.OS
    const real = Object.getOwnPropertyDescriptors(Keyboard)
    const elements = window.Element.prototype
    const rect = Object.getOwnPropertyDescriptor(
      elements,
      'getBoundingClientRect'
    )!
    let listeners: Listener[]
    let visible: boolean
    let scrolled: Array<[unknown, number]>
    /** How far down the window each row's fields sit, 48 points tall. */
    let tops: { start: number; end: number }
    /** How tall the message is: one line, at the standard text size. */
    let messageHeight: number
    beforeEach(() => {
      Platform.OS = 'ios'
      listeners = []
      visible = false
      scrolled = []
      tops = { start: 700, end: 700 }
      messageHeight = 28
      Object.defineProperty(elements, 'getBoundingClientRect', {
        configurable: true,
        value(this: HTMLElement): Partial<DOMRect> {
          const role = /^week-(start|end)-/.exec(this.dataset.testid ?? '')?.[1]
          if (role != null)
            return {
              top: tops[role as 'start' | 'end'],
              left: 0,
              width: 80,
              height: 48
            }
          const line = this.firstElementChild as HTMLElement | null
          if (line?.dataset?.testid !== 'week-error')
            return { top: 0, left: 0, width: 0, height: 0 }
          // A gap under the fields of the row it is placed in.
          const row = placed(line).top === UNDER.start ? 'start' : 'end'
          return {
            top: tops[row] + 48 + 4,
            left: 0,
            width: 200,
            height: messageHeight
          }
        }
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
      Object.defineProperty(elements, 'getBoundingClientRect', rect)
    })
    async function mountScrolling(): Promise<void> {
      await mount({
        scrollToKeyboard: (input, gap) => {
          scrolled.push([input, gap])
        }
      })
    }
    /** Until the message, its field and the reveal have each been measured. */
    async function measures(): Promise<void> {
      for (let turn = 0; turn < 4; turn++) await wait()
    }
    async function keyboardUp(): Promise<void> {
      visible = true
      await act(async () => {
        for (const listener of listeners) listener()
      })
      await measures()
    }
    /** The return key in a field. */
    async function submit(
      role: 'start' | 'end',
      dayKey: string
    ): Promise<void> {
      await act(async () => {
        ;(
          propsWith(field(role, dayKey), 'submitBehavior')
            .onSubmitEditing as () => void
        )()
      })
      await measures()
    }

    it('scrolls a focused field the keyboard covers up above it', async () => {
      await mount({
        scrollToKeyboard: (input, gap) => {
          scrolled.push([input, gap])
        }
      })
      await focus(field('end', 'mon'))
      expect(scrolled).deep.equals([])
      await keyboardUp()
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
      await fill(field('end', 'mon'), '25')
      await submit('end', 'mon')
      expect(alert()).not.equals(null)
      expect(scrolled).deep.equals([])
    })

    // The field's bottom to a one-line message's: a gap, and its 28 points.
    const BELOW = 4 + 28

    it('scrolls a refused time’s field once, by as much more as its message hangs under it, in each row', async () => {
      visible = true
      await mountScrolling()
      for (const role of ['end', 'start'] as const) {
        await focus(field(role, 'mon'))
        await fill(field(role, 'mon'), '25')
        scrolled = []
        await submit(role, 'mon')
        expect(alert()).not.equals(null)
        expect(scrolled).deep.equals([
          [field(role, 'mon'), KEYBOARD_GAP + BELOW]
        ])
        await fill(field(role, 'mon'), role === 'end' ? '5pm' : '9am')
      }
    })

    it('brings up a message already standing when the keyboard comes', async () => {
      await mountScrolling()
      await typeInto('end', 'mon', '25')
      await submit('end', 'mon')
      expect(scrolled).deep.equals([])
      await keyboardUp()
      expect(scrolled).deep.equals([
        [field('end', 'mon'), KEYBOARD_GAP + BELOW]
      ])
    })

    for (const [scale, height, gap] of [
      [1.3, 60, 80],
      [2, 88, 108]
    ])
      it(`asks for the whole of a two-line message at ${scale} times the text size`, async () => {
        messageHeight = height
        await mountScrolling()
        await typeInto('end', 'mon', '25')
        await submit('end', 'mon')
        await keyboardUp()
        expect(scrolled).deep.equals([[field('end', 'mon'), gap]])
        // Again with the keyboard up as the message comes.
        await fill(field('end', 'mon'), '2')
        await wait()
        scrolled = []
        await fill(field('end', 'mon'), '25')
        await submit('end', 'mon')
        expect(scrolled).deep.equals([[field('end', 'mon'), gap]])
      })

    it('leaves a message and field between the header and the keyboard, and brings them out from under the header', async () => {
      visible = true
      await mountScrolling()
      // The message's bottom on the keyboard's top, at 600.
      tops.start = 600 - 48 - BELOW
      await typeInto('start', 'mon', '25')
      await submit('start', 'mon')
      expect(scrolled).deep.equals([])
      // The field's top on the header's foot, 48 points down, then above it.
      tops.start = 48
      await submit('start', 'mon')
      expect(scrolled).deep.equals([])
      tops.start = 20
      await submit('start', 'mon')
      expect(scrolled).deep.equals([
        [field('start', 'mon'), KEYBOARD_GAP + BELOW]
      ])
    })

    it('brings the same refused text back into view each time it is refused', async () => {
      visible = true
      await mountScrolling()
      await typeInto('end', 'mon', '25')
      scrolled = []
      await submit('end', 'mon')
      await submit('end', 'mon')
      expect(scrolled.length).equals(2)
    })

    it('reveals once as the focus takes an order message to another row, measuring the new one', async () => {
      visible = true
      await mountScrolling()
      tops.start = 300
      await typeInto('start', 'mon', '6pm')
      await submit('start', 'mon')
      expect(scrolled).deep.equals([])
      await focus(field('end', 'mon'))
      await measures()
      expect(alert()!.textContent).equals('The end must be after the start')
      expect(scrolled).deep.equals([
        [field('end', 'mon'), KEYBOARD_GAP + BELOW]
      ])
    })

    it(
      'measures the message on show, one that came back before it had faded out',
      steadily(async () => {
        await mountScrolling()
        await typeInto('start', 'mon', '6pm')
        await submit('start', 'mon')
        // Seen, before it leaves.
        await wait(400)
        const first = alert()!
        await focus(field('end', 'mon'))
        await typeInto('start', 'mon', '6pm')
        await submit('start', 'mon')
        expect(alert()).equals(first)
        expect(leavingMessages().length).equals(1)
        await wait(600)
        expect(leavingMessages()).deep.equals([])
        await keyboardUp()
        expect(scrolled).deep.equals([
          [field('start', 'mon'), KEYBOARD_GAP + BELOW]
        ])
      })
    )

    for (const width of [359, 1200])
      it(
        `still measures a message after the week’s width comes to ${width}, which draws it in another place`,
        steadily(async () => {
          await mountScrolling()
          await layWidth(width === 359 ? 1200 : 359)
          await typeInto('end', 'mon', '25')
          await submit('end', 'mon')
          // Seen, before the week's width changes.
          await wait(400)
          await layWidth(width)
          expect(leavingMessages().length).equals(1)
          await wait(600)
          expect(leavingMessages()).deep.equals([])
          await keyboardUp()
          expect(scrolled).deep.equals([
            [field('end', 'mon'), KEYBOARD_GAP + BELOW]
          ])
        })
      )

    it('leaves a refused time’s place to the browser on the web', async () => {
      Platform.OS = 'web'
      visible = true
      await mountScrolling()
      await typeInto('end', 'mon', '25')
      await key(field('end', 'mon'), 'Enter')
      expect(alert()).not.equals(null)
      expect(listeners).deep.equals([])
      expect(scrolled).deep.equals([])
    })

    it('leaves the keyboard to the page on Android', async () => {
      Platform.OS = 'android'
      visible = true
      await mount({
        scrollToKeyboard: (input, gap) => {
          scrolled.push([input, gap])
        }
      })
      await focus(field('end', 'mon'))
      expect(listeners).deep.equals([])
      expect(scrolled).deep.equals([])
    })

    it('tells an Android page of a refused time’s message, each time and for as long as it stands', async () => {
      Platform.OS = 'android'
      visible = true
      interface Told {
        field: unknown
        message: () => unknown
      }
      /** What the page has been told of and not to forget, and how often. */
      let told: Told[] = []
      let times = 0
      await render(
        <ShowWithField.Provider
          value={(input, message) => {
            const one = { field: input, message }
            told.push(one)
            times++
            return () => {
              told = told.filter(other => other !== one)
            }
          }}
        >
          <Host
            value={[MONDAY, WEDNESDAY]}
            scrollToKeyboard={(input, gap) => {
              scrolled.push([input, gap])
            }}
          />
        </ShowWithField.Provider>
      )
      /** It has been told of one: `role`’s, with the message on show. */
      const tells = (role: 'start' | 'end'): void => {
        expect(told).length(1)
        expect(told[0].field).equals(field(role, 'mon'))
        expect(told[0].message()).equals(alert()!.parentElement)
      }
      await typeInto('start', 'mon', '25')
      expect(times).equals(0)
      await submit('start', 'mon')
      tells('start')
      await submit('start', 'mon')
      tells('start')
      expect(times).equals(2)
      // Drawn in another place at a new width, by another view.
      await wait(400)
      const first = alert()
      await layWidth(359)
      await wait(600)
      expect(leavingMessages()).deep.equals([])
      expect(alert()).not.equals(first)
      tells('start')
      // Other words, and then with the focus to the other row.
      await fill(field('start', 'mon'), '6pm')
      expect(told).deep.equals([])
      await submit('start', 'mon')
      tells('start')
      await focus(field('end', 'mon'))
      tells('end')
      await fill(field('end', 'mon'), '5pm')
      expect(told).deep.equals([])
      expect(listeners).deep.equals([])
      expect(scrolled).deep.equals([])
    })
  })
})
