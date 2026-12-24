/* eslint-disable @typescript-eslint/unbound-method -- Retain accessibility functions for restoration. */
import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
  AccessibilityInfo,
  Platform,
  Pressable,
  Text,
  TextInput,
  View
} from 'react-native'
import Animated, {
  type AnimationObject,
  type BaseAnimationBuilder,
  FadeIn,
  FadingTransition,
  LinearTransition,
  ReduceMotion,
  withTiming
} from 'react-native-reanimated'

import { copyOf } from '../../test/fadingCopy'
import { motionAbove } from '../../test/fiberProps'
import {
  FRAME_MS,
  type FrameClock,
  installFrameClock,
  runFrames
} from '../../test/frameClock'
import { onSteadyClock, steadily } from '../../test/steadyClock'
import { LeavingCards } from '../scoring/RosterLists'
import { ContentEase, type EaseContent } from './contentEase'
import { FieldRowsCard } from './FieldRowsCard'
import { InPlaceFade } from './InPlaceFade'
import { Moved, MoveScope } from './Moved'
import {
  afterDrawn,
  EASE_OUT,
  FADE_IN,
  fromFirstFrame,
  settleFades,
  useMovedTransition,
  useMovedTransitions,
  useReorderedRows,
  withGentleTiming,
  withPacedTiming
} from './presenceMotion'
import {
  type LeavingEntry,
  Reveal,
  RevealAtRest,
  type RevealProps,
  useLeaving
} from './Reveal'
import { Swapped } from './Swapped'
import { SharedMotionPreference } from './useMotionPreference'

const query = AccessibilityInfo.isReduceMotionEnabled
const subscribe = AccessibilityInfo.addEventListener
let root: Root | undefined
let host: HTMLDivElement

const leaf = (words: string): Element =>
  [...host.querySelectorAll('[dir="auto"]')].find(
    node => node.textContent === words
  )!

async function wait(ms: number): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}

/**
 * Time that passes only as a test says (`pass`), the frames and the date
 * alike: however long a machine takes over a line, an ease is where the test
 * left it.
 */
let frames: FrameClock | undefined
function holdTime(): void {
  frames = installFrameClock(performance.now())
  mock.timers.enable({ apis: ['Date'], now: Date.now() })
}
async function pass(ms: number): Promise<void> {
  await act(async () => {
    frames!.advance(ms)
    mock.timers.tick(ms)
  })
}
/** Passes `ms` with no frame drawn, as a render that holds the page up does. */
function holdUp(ms: number): void {
  frames!.stall(ms)
  mock.timers.tick(ms)
}
/** Draws `count` frames, each before the next. */
async function passFrames(count: number): Promise<void> {
  for (let n = 0; n < count; n++) await pass(FRAME_MS)
}

/** Answers Reduce Motion as asked, and lets every view hear it. */
async function prefer(reduced: boolean): Promise<void> {
  AccessibilityInfo.isReduceMotionEnabled = async () => reduced
  AccessibilityInfo.addEventListener = () => ({ remove: () => undefined })
  // The last answer is remembered: a view drawn after this starts from it.
  await render(<Reveal key="settling">{null}</Reveal>)
  await wait(0)
}

async function render(view: React.ReactElement): Promise<void> {
  if (root == null) {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  }
  await act(async () => {
    root!.render(view)
  })
}

/** The view that eases, around its children's own. */
function outer(testID = 'r'): HTMLElement | null {
  return host.querySelector(`[data-testid="${testID}"]`)
}

/** Tells the children's own view how tall they laid out. */
async function layOut(height: number, testID = 'r'): Promise<void> {
  const inner = outer(testID)!.firstElementChild as HTMLElement & {
    __reactLayoutHandler?: (event: unknown) => void
  }
  await act(async () => {
    inner.__reactLayoutHandler?.({
      nativeEvent: { layout: { x: 0, y: 0, width: 300, height } }
    })
  })
}

/**
 * Has the page lay out the children of each view named (by its test id, or
 * its first child's where it has none) at the height given, in the commit
 * that draws them, as a browser does, and as React Native does on the phones;
 * jsdom lays out nothing. Change a height before a render to lay them out
 * anew. The function returned puts jsdom's own back.
 */
function laidOutAsDrawn(
  heights: Record<string, number | (() => number)>
): () => void {
  const proto = window.HTMLElement.prototype
  const parent = Object.getOwnPropertyDescriptor(proto, 'offsetParent')!
  const height = Object.getOwnPropertyDescriptor(proto, 'offsetHeight')!
  const box = Object.getOwnPropertyDescriptor(
    window.Element.prototype,
    'getBoundingClientRect'
  )!
  const sizeOf = (node: HTMLElement): number | undefined => {
    const first = node.firstElementChild as HTMLElement | null
    const given =
      heights[node.parentElement?.dataset.testid ?? first?.dataset.testid ?? '']
    if (given == null) return undefined
    const size = typeof given === 'number' ? given : given()
    if (Platform.OS === 'web') return size
    // On the phones a text in a box of a set height, however far around it,
    // is laid out no taller than the box, unless the box scrolls (Yoga's own
    // rule).
    for (let box = node.parentElement; box != null; box = box.parentElement) {
      const most = parseFloat(box.style.height)
      if (Number.isNaN(most)) continue
      return box.style.overflowY === 'scroll' ? size : Math.min(size, most)
    }
    return size
  }
  // The view named, and its children's own view, are laid out.
  Object.defineProperty(proto, 'offsetParent', {
    configurable: true,
    get(this: HTMLElement) {
      return sizeOf(this) == null && heights[this.dataset.testid ?? ''] == null
        ? null
        : document.body
    }
  })
  Object.defineProperty(proto, 'offsetHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return sizeOf(this) ?? 0
    }
  })
  Object.defineProperty(proto, 'getBoundingClientRect', {
    configurable: true,
    value(this: HTMLElement) {
      const size = sizeOf(this) ?? heights[this.dataset.testid ?? '']
      if (size == null) return (box.value as () => DOMRect).call(this)
      return { x: 0, y: 0, top: 0, left: 0, width: 300, height: size }
    }
  })
  return () => {
    Object.defineProperty(proto, 'offsetParent', parent)
    Object.defineProperty(proto, 'offsetHeight', height)
    Reflect.deleteProperty(proto, 'getBoundingClientRect')
  }
}

/**
 * A child of the view named `r` that reads that view's height and opacity as
 * its commit draws them, before the view's own layout effect sets any: what a
 * phone draws first.
 */
function AsDrawn({
  read
}: {
  read: (height: string, opacity: number) => void
}): React.ReactElement {
  useLayoutEffect(() => {
    read(heightOf(), opacityOf())
  }, [read])
  return <Text>40 games scheduled.</Text>
}

/** Has Reveal run as on a phone; the function returned puts the web back. */
function onPhone(phone: 'ios' | 'android' = 'ios'): () => void {
  const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!
  Object.defineProperty(Platform, 'OS', { ...os, value: phone })
  return () => {
    Object.defineProperty(Platform, 'OS', os)
  }
}

const heightOf = (testID = 'r'): string => outer(testID)!.style.height
function opacityOf(testID = 'r'): number {
  const value = outer(testID)!.style.opacity
  return value === '' ? 1 : Number(value)
}

afterEach(async () => {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  frames?.restore()
  frames = undefined
  mock.timers.reset()
  AccessibilityInfo.isReduceMotionEnabled = query
  AccessibilityInfo.addEventListener = subscribe
})

describe('Reveal, moving', function () {
  onSteadyClock()
  it('grows from nothing as it fades in, then stands at its children’s height', async () => {
    await prefer(false)
    const view = (shown: boolean): React.ReactElement => (
      <Reveal testID="r" shown={shown} gapBefore={12}>
        <Text>Field 1</Text>
      </Reveal>
    )
    await render(view(false))
    expect(outer()).equals(null)
    await render(view(true))
    expect(heightOf()).equals('0px')
    expect(opacityOf()).equals(0)
    // The parent's gap comes with it: nothing before it until it grows.
    expect(outer()!.style.marginTop).equals('-12px')
    expect((outer()!.firstElementChild as HTMLElement).style.paddingTop).equals(
      '12px'
    )
    await layOut(52)
    await wait(80)
    const midway = parseFloat(heightOf())
    expect(midway).greaterThan(0)
    expect(midway).lessThan(52)
    expect(opacityOf()).within(0.01, 0.99)
    await wait(300)
    expect(heightOf()).equals('auto')
    expect(opacityOf()).equals(1)
    expect(outer()!.getAttribute('aria-hidden')).equals(null)
  })

  it('grows from nothing on the web when motion comes back after it was first drawn with Reduce Motion on', async () => {
    let reduced = true
    const heard: Array<(reduced: boolean) => void> = []
    AccessibilityInfo.isReduceMotionEnabled = async () => reduced
    AccessibilityInfo.addEventListener = ((
      _event: string,
      hear: (reduced: boolean) => void
    ) => {
      heard.push(hear)
      return { remove: () => undefined }
    }) as unknown as typeof AccessibilityInfo.addEventListener
    await render(<Reveal key="settling">{null}</Reveal>)
    await wait(0)
    const view = (shown: boolean): React.ReactElement => (
      <Reveal testID="r" shown={shown}>
        <Text>Field 1</Text>
      </Reveal>
    )
    await render(view(false))
    reduced = false
    await act(async () => {
      for (const hear of heard) hear(false)
    })
    await wait(0)
    await render(view(true))
    expect(heightOf()).equals('0px')
    expect(opacityOf()).equals(0)
    await layOut(52)
    await wait(80)
    const midway = parseFloat(heightOf())
    expect(midway).greaterThan(0)
    expect(midway).lessThan(52)
    await wait(300)
    expect(heightOf()).equals('auto')
    expect(opacityOf()).equals(1)
  })

  it('shrinks to nothing as it fades out, drawn as it last was, and then is gone', async () => {
    await prefer(false)
    let gone = 0
    const view = (shown: boolean, label: string): React.ReactElement => (
      <Reveal
        testID="r"
        shown={shown}
        onGone={() => {
          gone++
        }}
      >
        <Text>{label}</Text>
      </Reveal>
    )
    await render(view(true, 'Before'))
    expect(heightOf()).equals('auto')
    await layOut(40)
    // Its children as they stand need no easing.
    expect(heightOf()).equals('auto')
    await render(view(false, 'After'))
    expect(host.textContent).equals('Before')
    expect(outer()!.getAttribute('aria-hidden')).equals('true')
    expect(outer()!.style.pointerEvents).equals('none')
    await wait(80)
    const midway = parseFloat(heightOf())
    expect(midway).greaterThan(0)
    expect(midway).lessThan(40)
    expect(opacityOf()).within(0.01, 0.99)
    expect(gone).equals(0)
    await wait(300)
    expect(outer()).equals(null)
    expect(gone).equals(1)
  })

  it('hears its children’s height from one observer shared by every view, and not at all where it only fades', async () => {
    const real = globalThis.ResizeObserver
    const observers: Watching[] = []
    /** As a browser's: told of each view it watches, all in one call. */
    class Watching {
      readonly nodes = new Set<Element>()
      constructor(readonly report: (entries: unknown[]) => void) {
        observers.push(this)
      }

      observe(node: Element): void {
        this.nodes.add(node)
      }

      unobserve(node: Element): void {
        this.nodes.delete(node)
      }

      disconnect(): void {
        this.nodes.clear()
      }
    }
    globalThis.ResizeObserver = Watching as unknown as typeof ResizeObserver
    try {
      await prefer(false)
      observers.length = 0
      const list = (count: number): React.ReactElement => (
        <>
          {Array.from({ length: count }, (_, at) => (
            <Reveal key={at} testID={`r${at}`} appear>
              <Text>{at}</Text>
            </Reveal>
          ))}
          <Reveal still testID="still">
            <Text>still</Text>
          </Reveal>
          <Reveal shown={false}>
            <Text>none</Text>
          </Reveal>
        </>
      )
      await render(list(3))
      const [shared] = observers.slice(-1)
      const inner = (id: string): Element => outer(id)!.firstElementChild!
      expect(shared.nodes).deep.equals(
        new Set(['r0', 'r1', 'r2'].map(id => inner(id)))
      )
      // Each grows to its own height, once the page has laid it out.
      await act(async () => {
        shared.report(
          [40, 80].map((height, at) => ({
            target: inner(`r${at}`),
            contentRect: { height }
          }))
        )
      })
      await wait(100)
      expect(parseFloat(heightOf('r0')))
        .greaterThan(0)
        .and.lessThan(40)
      expect(parseFloat(heightOf('r1'))).greaterThan(parseFloat(heightOf('r0')))
      expect(heightOf('r2')).equals('0px')
      const last = inner('r2')
      await render(list(2))
      expect(shared.nodes.has(last)).equals(false)
      expect(shared.nodes.size).equals(2)
      await act(async () => {
        root!.unmount()
      })
      root = undefined
      expect(shared.nodes.size).equals(0)
      expect(observers).length(1)
    } finally {
      globalThis.ResizeObserver = real
    }
  })

  it('goes back to its height when it is on again while going', async () => {
    await prefer(false)
    const view = (shown: boolean): React.ReactElement => (
      <Reveal testID="r" shown={shown}>
        <Text>Field 1</Text>
      </Reveal>
    )
    await render(view(true))
    await layOut(40)
    await render(view(false))
    await wait(60)
    expect(parseFloat(heightOf())).lessThan(40)
    const turned = parseFloat(heightOf())
    await render(view(true))
    expect(outer()!.getAttribute('aria-hidden')).equals(null)
    await wait(60)
    expect(parseFloat(heightOf())).greaterThan(turned).and.lessThan(40)
    await wait(320)
    expect(heightOf()).equals('auto')
    expect(opacityOf()).equals(1)
  })

  it('shrinks from the height it has reached when it goes while it still grows', async () => {
    await prefer(false)
    const view = (shown: boolean): React.ReactElement => (
      <Reveal testID="r" shown={shown}>
        <Text>Field 1</Text>
      </Reveal>
    )
    await render(view(false))
    await render(view(true))
    await layOut(400)
    // However slow the machine is to draw its first frames.
    let reached = 0
    for (let frame = 0; frame < 100 && reached === 0; frame++) {
      await wait(10)
      reached = parseFloat(heightOf())
    }
    expect(reached).greaterThan(0)
    expect(reached).lessThan(400)
    await render(view(false))
    expect(parseFloat(heightOf())).lessThan(400)
    let tallest = 0
    for (let frame = 0; frame < 20 && outer() != null; frame++) {
      tallest = Math.max(tallest, parseFloat(heightOf()))
      await wait(10)
    }
    expect(tallest).lessThan(400)
    await wait(300)
    expect(outer()).equals(null)
  })

  it('comes as it is first drawn when asked to, easing to a new height its children take meanwhile', async () => {
    await prefer(false)
    await render(
      <Reveal testID="r" appear gapAfter={16}>
        <Text>Field 1</Text>
      </Reveal>
    )
    expect(heightOf()).equals('0px')
    expect(outer()!.style.marginBottom).equals('-16px')
    await layOut(30)
    await wait(60)
    await layOut(60)
    await wait(80)
    expect(parseFloat(heightOf())).within(30.01, 59.99)
    await wait(300)
    expect(heightOf()).equals('auto')
  })

  it('starts at the first frame that draws it, so a render that holds the page up costs it none of its motion', async () => {
    await prefer(false)
    const view = (shown: boolean): React.ReactElement => (
      <Reveal testID="r" shown={shown}>
        <Text>Field 1</Text>
      </Reveal>
    )
    holdTime()
    await render(view(false))
    await render(view(true))
    await layOut(52)
    // Longer than nearly all of the motion, before the page's next frame.
    holdUp(170)
    await passFrames(2)
    expect(parseFloat(heightOf())).within(0, 46)
    await passFrames(20)
    expect(heightOf()).equals('auto')
    await render(view(false))
    holdUp(170)
    await passFrames(2)
    expect(parseFloat(heightOf())).within(6, 52)
    await passFrames(20)
    expect(outer()).equals(null)
  })

  it('goes at once when it never laid out, and takes no move of its own', async () => {
    await prefer(false)
    let gone = 0
    const view = (shown: boolean): React.ReactElement => (
      <Reveal
        testID="r"
        shown={shown}
        layout={LinearTransition.duration(220)}
        onGone={() => {
          gone++
        }}
      >
        <Text>Field 1</Text>
      </Reveal>
    )
    await render(view(true))
    await render(view(false))
    expect(outer()).equals(null)
    expect(gone).equals(1)
  })
})

describe('Reveal, on a page laid out as it is drawn', function () {
  onSteadyClock()
  let restore: () => void = () => undefined
  afterEach(() => {
    restore()
  })

  it('grows in the commit that draws it, to the height its children are laid out at, before any layout reaches it', async () => {
    await prefer(false)
    restore = laidOutAsDrawn({ r: 52 })
    const view = (shown: boolean): React.ReactElement => (
      <Reveal testID="r" shown={shown}>
        <Text>Field 1</Text>
      </Reveal>
    )
    await render(view(false))
    await render(view(true))
    // It starts growing at once, so a frame may already have passed.
    expect(parseFloat(heightOf())).lessThan(26)
    expect(opacityOf()).lessThan(0.5)
    await wait(80)
    const midway = parseFloat(heightOf())
    expect(midway).greaterThan(0)
    expect(midway).lessThan(52)
    await wait(300)
    expect(heightOf()).equals('auto')
  })

  it('grows once its children are laid out in a later render, when they were not as it came', async () => {
    await prefer(false)
    const heights: Record<string, number> = {}
    restore = laidOutAsDrawn(heights)
    const view = (label: string): React.ReactElement => (
      <Reveal testID="r" appear>
        <Text>{label}</Text>
      </Reveal>
    )
    await render(view('Field 1'))
    await wait(60)
    expect(heightOf()).equals('0px')
    heights.r = 40
    await render(view('Field 2'))
    await wait(80)
    expect(parseFloat(heightOf())).greaterThan(0)
    await wait(300)
    expect(heightOf()).equals('auto')
  })

  it('eases a change of its children’s height made in a render from the height they had, moving with them when they change again between renders', async () => {
    await prefer(false)
    const heights: Record<string, number> = { r: 40 }
    restore = laidOutAsDrawn(heights)
    const view = (label: string): React.ReactElement => (
      <Reveal testID="r">
        <Text>{label}</Text>
      </Reveal>
    )
    await render(view('One line'))
    expect(heightOf()).equals('auto')
    // The same height again moves nothing.
    await render(view('One line, again'))
    expect(heightOf()).equals('auto')
    heights.r = 100
    await render(view('Three lines'))
    // Drawn at the height they had, it starts easing at once: a frame may
    // already have passed.
    const start = parseFloat(heightOf())
    expect(start).greaterThanOrEqual(40)
    expect(start).lessThan(70)
    await wait(60)
    const before = parseFloat(heightOf())
    expect(before).greaterThan(40)
    expect(before).lessThan(100)
    // One of its children grows 30 px: it moves with them in that frame.
    await layOut(130)
    expect(parseFloat(heightOf()) - before).closeTo(30, 1)
    await wait(400)
    expect(heightOf()).equals('auto')
  })

  it('drawn again while one in it moves with what grows there, stands at that one’s height and holds nothing back', async () => {
    await prefer(false)
    const heights = { o: 100, m: 90, r: 40 }
    const restore = laidOutAsDrawn(heights)
    try {
      const view = (words: string): React.ReactElement => (
        <Reveal testID="o">
          <Reveal testID="m">
            <Reveal testID="r">
              <Text>{words}</Text>
            </Reveal>
          </Reveal>
        </Reveal>
      )
      await render(view('One line'))
      heights.r = 60
      await render(view('Two lines'))
      expect(heightOf()).equals('40px')
      // What is in the innermost grows by 30 px between renders. It moves with
      // it at once; the browser has yet to tell the two around it.
      heights.r = 90
      heights.m = 120
      heights.o = 130
      await layOut(90)
      expect(parseFloat(heightOf())).at.least(70)
      await render(view('Two lines '))
      expect([heightOf('m'), heightOf('o')]).deep.equals(['auto', 'auto'])
      // A change a render makes itself is still eased from the height it had.
      heights.o = 160
      await render(view('Two lines'))
      expect(heightOf('o')).equals('130px')
    } finally {
      restore()
    }
  })

  it('swapping cards, holds the page’s height while the shorter one is measured, and shrinks to it once the old one has faded', async () => {
    await prefer(false)
    const heights: Record<string, number> = { r: 400 }
    restore = laidOutAsDrawn(heights)
    /** The box's height as its new card's own parts are measured. */
    const measured: string[] = []
    function Card({ label }: { label: string }): React.ReactElement {
      React.useLayoutEffect(() => {
        measured.push(heightOf())
      }, [label])
      return <Text>{label}</Text>
    }
    const view = (label: string): React.ReactElement => (
      <Reveal testID="r" swaps>
        <Card label={label} />
      </Reveal>
    )
    await render(view('Review'))
    expect(heightOf()).equals('auto')
    // Drawn again as tall, it is as tall as its children again.
    await render(view('Review, again'))
    expect(measured.at(-1)).equals('400px')
    expect(heightOf()).equals('auto')
    heights.r = 100
    await render(view('Search'))
    expect(measured.at(-1)).equals('400px')
    // Cut, without being what a sticky view in it sticks to.
    expect(outer()?.style.overflow).equals('clip')
    await wait(50)
    expect(parseFloat(heightOf())).equals(400)
    expect(outer()?.style.overflow).equals('clip')
    // Then from the first frame that draws it.
    await wait(180)
    expect(parseFloat(heightOf())).lessThan(400)
    await wait(400)
    expect(heightOf()).equals('auto')
    // A taller card grows at once.
    heights.r = 300
    await render(view('Review'))
    await wait(60)
    expect(parseFloat(heightOf())).greaterThan(100)
  })

  it('stands at its height as what hid it shows it again, its size observed as nothing meanwhile', async () => {
    const page = globalThis as { ResizeObserver?: unknown }
    const real = page.ResizeObserver
    const observers = new Map<Element, (entries: unknown[]) => void>()
    page.ResizeObserver = class {
      private readonly told: (entries: unknown[]) => void
      constructor(told: (entries: unknown[]) => void) {
        this.told = told
      }

      observe(node: Element, options?: { box?: string }): void {
        if (options?.box === 'border-box') observers.set(node, this.told)
      }

      unobserve(): void {}
      disconnect(): void {}
    }
    const observed = async (height: number): Promise<void> => {
      await act(async () => {
        const target = outer()!.firstElementChild!
        observers.get(target)!([
          {
            target,
            borderBoxSize: [{ blockSize: height }],
            contentRect: { height }
          }
        ])
      })
    }
    try {
      await prefer(false)
      const heights: Record<string, number> = { r: 86 }
      restore = laidOutAsDrawn(heights)
      const view = (label: string, shown = true): React.ReactElement => (
        <Reveal testID="r" shown={shown}>
          <Text>{label}</Text>
        </Reveal>
      )
      await render(view('Judge'))
      await observed(86)
      // Its tab is hidden, then on show again.
      delete heights.r
      await observed(0)
      heights.r = 86
      await render(view('Judge, on show'))
      expect(heightOf()).equals('auto')
      // On show, a change made in a render eases as ever.
      heights.r = 120
      await render(view('Judge, two lines'))
      expect(parseFloat(heightOf())).lessThan(110)
      await wait(40)
      // Hidden as it goes, and on again there, it stands at its height.
      await render(view('Judge', false))
      delete heights.r
      await observed(0)
      await render(view('Judge'))
      await wait(40)
      expect(heightOf()).equals('auto')
    } finally {
      page.ResizeObserver = real
    }
  })

  it('shrinking on a page at its end, leaves the page where it was scrolled to', async () => {
    await prefer(false)
    const page = document.createElement('div')
    page.style.overflowY = 'auto'
    let tall = 60
    let top = 0
    // A page of 1000 and the box in it, in a window of 500, that keeps its
    // place no further than its end each time it is laid out.
    const laidOut = (): number => {
      const box = parseFloat(outer()?.style.height ?? '')
      const length = 1000 + (Number.isNaN(box) ? tall : box)
      top = Math.min(top, length - 500)
      return length
    }
    Object.defineProperties(page, {
      clientHeight: { value: 500 },
      scrollHeight: { get: laidOut },
      scrollTop: {
        get: () => {
          laidOut()
          return top
        },
        set: (to: number) => {
          top = to
          laidOut()
        }
      }
    })
    const asBefore = laidOutAsDrawn({
      get r() {
        laidOut()
        return tall
      }
    })
    restore = () => {
      asBefore()
      page.remove()
    }
    const view = (label: string): React.ReactElement => (
      <Reveal testID="r">
        <Text>{label}</Text>
      </Reveal>
    )
    await render(view('24 games scheduled. Choose Send notifications.'))
    document.body.append(page)
    page.append(host)
    const scrollTo = (to: number): void => {
      page.scrollTop = to
      page.dispatchEvent(new window.Event('scroll'))
    }
    scrollTo(560)
    tall = 22
    await render(view('Game rejected.'))
    expect(heightOf()).equals('60px')
    expect(top).equals(560)
    await wait(60)
    expect(parseFloat(heightOf())).within(22.01, 59.99)
    await wait(400)
    expect(heightOf()).equals('auto')
    expect(page.scrollTop).equals(522)
    // Away from its end, a page is left as it is.
    tall = 60
    await render(view('24 games scheduled. Choose Send notifications.'))
    await wait(400)
    scrollTo(300)
    tall = 22
    await render(view('Game rejected.'))
    expect(top).equals(300)
  })

  for (const how of ['resizes', 'swaps'])
    it(`${how} to a taller card by the time that has faded in`, async () => {
      await prefer(false)
      const heights: Record<string, number> = { r: 100 }
      restore = laidOutAsDrawn(heights)
      const view = (id: string): React.ReactElement => (
        <Reveal testID="r" {...{ [how]: true }}>
          <InPlaceFade id={id}>
            <Text testID={id}>{id}</Text>
          </InPlaceFade>
        </Reveal>
      )
      await render(view('one'))
      heights.r = 400
      await render(view('two'))
      const faint: number[] = []
      for (let i = 0; i < 40; i++) {
        await wait(10)
        const { opacity } = copyOf(host.querySelector('[data-testid="two"]')!)
        const height = heightOf() === 'auto' ? 400 : parseFloat(heightOf())
        if (opacity >= 0.95) expect(height).greaterThan(390)
        else faint.push(height)
      }
      // It was seen growing before that.
      expect(faint.some(height => height > 100 && height < 390)).equals(true)
      expect(heightOf()).equals('auto')
    })

  it('asked to wait for a swap, grows once a card below it that swaps would have faded', async () => {
    await prefer(false)
    restore = laidOutAsDrawn({ r: 52 })
    const view = (shown: boolean): React.ReactElement => (
      <Reveal testID="r" waitsForSwap shown={shown}>
        <Text>Game rejected.</Text>
      </Reveal>
    )
    await render(view(false))
    await render(view(true))
    await wait(60)
    expect(parseFloat(heightOf())).equals(0)
    expect(Number(outer()?.style.opacity)).equals(0)
    await wait(160)
    expect(parseFloat(heightOf())).greaterThan(0)
    await wait(400)
    expect(heightOf()).equals('auto')
    expect(Number(outer()?.style.opacity)).equals(1)
  })

  it('shrinks from the height its children were last laid out at, though no layout reached it', async () => {
    await prefer(false)
    restore = laidOutAsDrawn({ r: 52 })
    let gone = 0
    const view = (shown: boolean): React.ReactElement => (
      <Reveal
        testID="r"
        shown={shown}
        onGone={() => {
          gone++
        }}
      >
        <Text>Field 1</Text>
      </Reveal>
    )
    await render(view(true))
    await render(view(false))
    await wait(80)
    const midway = parseFloat(heightOf())
    expect(midway).greaterThan(0)
    expect(midway).lessThan(52)
    expect(gone).equals(0)
    await wait(300)
    expect(outer()).equals(null)
    expect(gone).equals(1)
  })
})

describe('Reveal, on a page laid out as it is drawn, each frame turned by hand', () => {
  let restore: () => void = () => undefined
  afterEach(() => {
    restore()
  })

  it('comes as evenly as another goes, asked to resize or not, so that what is under both stands', async () => {
    await prefer(false)
    const heights = { comes: 70, goes: 70 }
    restore = laidOutAsDrawn(heights)
    const view = (published: boolean): React.ReactElement => (
      <>
        <Reveal testID="comes" resizes shown={published}>
          <Text>12 games scheduled.</Text>
        </Reveal>
        <Reveal testID="goes" shown={!published}>
          <Text>Option 1</Text>
        </Reveal>
      </>
    )
    const clock = installFrameClock()
    try {
      await render(view(false))
      await runFrames(clock, FRAME_MS)
      await render(view(true))
      const drawn = (testID: 'comes' | 'goes'): number => {
        const height = outer(testID)?.style.height
        return height === 'auto' ? heights[testID] : parseFloat(height ?? '0')
      }
      const midway: number[] = []
      for (let frame = 0; frame < 20; frame++) {
        expect(drawn('comes') + drawn('goes')).closeTo(70, 0.1)
        if (drawn('goes') > 5 && drawn('goes') < 65) midway.push(drawn('goes'))
        await runFrames(clock, FRAME_MS)
      }
      expect(midway.length).greaterThan(2)
      expect([drawn('comes'), drawn('goes')]).deep.equals([70, 0])
    } finally {
      clock.restore()
    }
  })
})

describe('Reveal, holding one that is still', function () {
  onSteadyClock()
  let restore: () => void = () => undefined
  afterEach(() => {
    restore()
  })

  it('takes it away as it goes, with no fading copy of it left over the page', async () => {
    await prefer(false)
    restore = laidOutAsDrawn({ r: 52, held: 20 })
    const view = (shown: boolean): React.ReactElement => (
      <Reveal testID="r" shown={shown}>
        <Reveal testID="held" still>
          <Text>Field 1</Text>
        </Reveal>
      </Reveal>
    )
    const held = (): number =>
      document.querySelectorAll('[data-testid="held"]').length
    await render(view(true))
    expect(held()).equals(1)
    await render(view(false))
    await wait(400)
    expect(outer()).equals(null)
    expect(held()).equals(0)
  })
})

describe('Reveal, brisk', () => {
  it('is ahead of any other from its first frames, on the curve a chat moves by, and is there no later', async () => {
    holdTime()
    await prefer(false)
    const putBack = laidOutAsDrawn({ r: 100, s: 100 })
    try {
      const view = (shown: boolean): React.ReactElement => (
        <>
          <Reveal testID="r" brisk shown={shown}>
            <Text>Reply</Text>
          </Reveal>
          <Reveal testID="s" shown={shown}>
            <Text>Field 1</Text>
          </Reveal>
        </>
      )
      await render(view(false))
      await render(view(true))
      await pass(32)
      await pass(48)
      expect(parseFloat(heightOf())).greaterThan(60)
      expect(parseFloat(heightOf('s'))).below(parseFloat(heightOf()) - 15)
      await pass(200)
      await pass(200)
      expect([heightOf(), opacityOf()]).deep.equals(['auto', 1])
      await render(view(false))
      await pass(32)
      await pass(48)
      expect(parseFloat(heightOf())).below(40)
      await pass(200)
      expect(outer()).equals(null)
    } finally {
      putBack()
    }
  })

  it('part way as Reduce Motion is turned on, is left at no height of its own', async () => {
    let hear: (reduced: boolean) => void = () => undefined
    holdTime()
    await prefer(false)
    AccessibilityInfo.addEventListener = ((
      _event: string,
      listener: (reduced: boolean) => void
    ) => {
      hear = listener
      return { remove: () => undefined }
    }) as unknown as typeof AccessibilityInfo.addEventListener
    const putBack = laidOutAsDrawn({ r: 100 })
    try {
      const view = (shown: boolean): React.ReactElement => (
        <Reveal testID="r" brisk shown={shown}>
          <Text>Reply</Text>
        </Reveal>
      )
      await render(view(false))
      await render(view(true))
      await pass(60)
      await act(async () => {
        hear(true)
      })
      expect(['', 'auto']).includes(heightOf())
      expect(opacityOf()).equals(1)
    } finally {
      putBack()
    }
  })

  it('stands still for not a frame as its children take a new height meanwhile', async () => {
    await prefer(false)
    await render(
      <Reveal testID="r" brisk appear gapAfter={16}>
        <Text>Field 1</Text>
      </Reveal>
    )
    expect(heightOf()).equals('0px')
    expect(outer()!.style.marginBottom).equals('-16px')
    await layOut(30)
    await wait(60)
    const before = parseFloat(heightOf())
    await layOut(60)
    // Not a frame of it stands still as it is sent further.
    await wait(20)
    expect(parseFloat(heightOf())).greaterThan(before + (60 - before) * 0.25)
    await wait(80)
    expect(parseFloat(heightOf())).greaterThan(30)
    await wait(300)
    expect(heightOf()).equals('auto')
  })
})

describe('Reveal, brisk, on the phones', () => {
  let restore = (): void => undefined
  afterEach(() => {
    restore()
    restore = () => undefined
  })

  it('on Android has what comes wait with what goes in the same render, never both whole', async () => {
    await prefer(false)
    const page = laidOutAsDrawn({ r: 52, s: 30 })
    const back = onPhone('android')
    restore = () => {
      back()
      page()
    }
    const view = (first: boolean): React.ReactElement => (
      <>
        <Reveal testID="r" brisk shown={first}>
          <Text>Composer</Text>
        </Reveal>
        <Reveal testID="s" brisk shown={!first}>
          <Text>Banner</Text>
        </Reveal>
      </>
    )
    await render(view(true))
    await wait(50)
    const real = globalThis.requestAnimationFrame
    let frames: FrameRequestCallback[] = []
    globalThis.requestAnimationFrame = callback => frames.push(callback)
    const drawnAt: Array<{ goes: number; comes: number }> = []
    try {
      await render(view(false))
      for (let i = 0; i < 6; i++) {
        await wait(16)
        const due = frames
        frames = []
        await act(async () => {
          for (const one of due) one(performance.now())
        })
        const [goes, comes] = ['r', 's'].map(id => parseFloat(heightOf(id)))
        drawnAt.push({
          goes: Number.isFinite(goes) ? goes : 52,
          comes: Number.isFinite(comes) ? comes : 0
        })
      }
    } finally {
      globalThis.requestAnimationFrame = real
      for (const one of frames) real(one)
    }
    for (const { goes, comes } of drawnAt)
      expect(comes < 1 || goes < 52, JSON.stringify(drawnAt)).equals(true)
    expect(drawnAt.at(-1)!.goes, 'on its way').below(52)
    await wait(600)
    expect(outer('r')).equals(null)
    expect(opacityOf('s')).equals(1)
    expect(heightOf('s')).not.equals('0px')
  })

  it('starts an ease at once on an iPhone, asking nothing a shared value may not tell there yet, and on Android unless it was overtaken', async () => {
    let started = 0
    const start = (): void => {
      started++
    }
    restore = onPhone()
    afterDrawn(() => false, start)
    expect(started).equals(1)
    restore()
    restore = onPhone('android')
    afterDrawn(() => false, start)
    await wait(80)
    expect(started, 'overtaken').equals(1)
    afterDrawn(() => true, start)
    expect(started, 'not before it is drawn').equals(1)
    await wait(80)
    expect(started).equals(2)
  })

  it('fades in on Android though its children’s height is corrected before the render that brought it is drawn', async () => {
    await prefer(false)
    const sizes = { r: 40 }
    const page = laidOutAsDrawn(sizes)
    const back = onPhone('android')
    restore = () => {
      back()
      page()
    }
    const real = globalThis.requestAnimationFrame
    let frames: FrameRequestCallback[] = []
    await render(
      <Reveal testID="r" brisk shown={false}>
        <Text>Blair B</Text>
      </Reveal>
    )
    globalThis.requestAnimationFrame = frame => frames.push(frame)
    try {
      await render(
        <Reveal testID="r" brisk>
          <Text>Blair B</Text>
        </Reveal>
      )
      // Laid out taller, before the first frame has drawn it.
      await layOut(52)
      while (frames.length > 0) {
        const due = frames
        frames = []
        await act(async () => {
          for (const one of due) one(performance.now())
        })
        if (Number(opacityOf()) > 0) break
        await wait(5)
      }
    } finally {
      globalThis.requestAnimationFrame = real
      for (const one of frames) real(one)
    }
    await wait(400)
    expect(opacityOf(), 'seen').equals(1)
  })

  it('goes on Android from the frame after the render that sends it is drawn, unless it is on again by then', async () => {
    await prefer(false)
    const page = laidOutAsDrawn({ r: 52 })
    const back = onPhone('android')
    restore = () => {
      back()
      page()
    }
    // The page draws a frame only as the test lets it.
    const real = globalThis.requestAnimationFrame
    let frames: FrameRequestCallback[] = []
    const held = (callback: FrameRequestCallback): number =>
      frames.push(callback)
    const draw = async (): Promise<void> => {
      const due = frames
      frames = []
      await act(async () => {
        for (const one of due) one(performance.now())
      })
    }
    const view = (shown: boolean): React.ReactElement => (
      <Reveal testID="r" brisk shown={shown}>
        <Text>Field 1</Text>
      </Reveal>
    )
    await render(view(true))
    await wait(50)
    globalThis.requestAnimationFrame = held
    try {
      await render(view(false))
      await wait(120)
      expect(['auto', '52px', '']).includes(heightOf())
      expect(opacityOf()).equals(1)
      await render(view(true))
      while (frames.length > 0 && frames.length < 50) await draw()
    } finally {
      globalThis.requestAnimationFrame = real
      for (const one of frames) real(one)
    }
    await wait(400)
    expect(outer(), 'on again').not.equals(null)
    expect(opacityOf()).equals(1)
    await render(view(false))
    await wait(500)
    expect(outer()).equals(null)
  })

  it('asked to resize, grows to all the lines of a text that a render makes longer', async () => {
    await prefer(false)
    const heights: Record<string, number> = { r: 40 }
    const drawn = laidOutAsDrawn(heights)
    const web = onPhone()
    restore = () => {
      web()
      drawn()
    }
    const view = (label: string): React.ReactElement => (
      <Reveal testID="r" brisk resizes>
        <Text>{label}</Text>
      </Reveal>
    )
    await render(view('One line'))
    await wait(40)
    expect(heightOf()).equals('40px')
    // At rest too, or the text would be laid out no taller than it is now.
    expect(outer()!.style.overflowY).equals('scroll')
    for (const height of [100, 60]) {
      heights.r = height
      await render(view(`${height} points of lines`))
      await wait(400)
      expect(heightOf()).equals(`${height}px`)
    }
  })
})

describe('Reveal, on the phones', function () {
  onSteadyClock()
  let restore: () => void = () => undefined
  afterEach(() => {
    restore()
  })

  /**
   * The look its box has in the render that draws it, before the commit's own
   * effects: what a phone may show for a frame.
   */
  function FirstLook({ seen }: { seen: string[][] }): React.ReactElement {
    React.useLayoutEffect(() => {
      const { height, opacity } = outer()!.style
      seen.push([height, opacity])
    }, [seen])
    return <Text>Offline</Text>
  }

  for (const resizes of [false, true])
    it(`first shown after it was drawn hidden, is nothing in the render that brings it, and each time after${resizes ? ', asked to resize' : ''}`, async () => {
      await prefer(false)
      const drawn = laidOutAsDrawn({ r: 40 })
      const web = onPhone()
      restore = () => {
        web()
        drawn()
      }
      const seen: string[][] = []
      const view = (shown: boolean): React.ReactElement => (
        <Reveal testID="r" shown={shown} resizes={resizes}>
          <FirstLook seen={seen} />
        </Reveal>
      )
      await render(view(false))
      await wait(40)
      for (const time of ['first', 'second']) {
        await render(view(true))
        // Asked to resize, its margins take this height off the page.
        expect(seen.at(-1), `the ${time} time`).deep.equals([
          resizes ? '16px' : '0.1px',
          '0'
        ])
        await wait(60)
        expect(opacityOf(), `the ${time} time, coming`).within(0.01, 0.99)
        await wait(400)
        expect(heightOf()).equals(resizes ? '40px' : 'auto')
        expect(opacityOf()).equals(1)
        await render(view(false))
        await wait(400)
        expect(outer()).equals(null)
      }
      expect(seen).has.length(2)
    })

  it(
    'grows to its children’s whole height when a layout reaches it on the way',
    steadily(async () => {
      await prefer(false)
      const drawn = laidOutAsDrawn({ r: 40 })
      const web = onPhone()
      restore = () => {
        web()
        drawn()
      }
      const view = (shown: boolean): React.ReactElement => (
        <Reveal testID="r" shown={shown}>
          <Text>Offline</Text>
        </Reveal>
      )
      await render(view(false))
      await render(view(true))
      const grown: number[] = []
      while (heightOf() !== 'auto') {
        grown.push(parseFloat(heightOf()))
        // The height its children have just been laid out at.
        const inner = outer()!.firstElementChild!
        await layOut(inner.getBoundingClientRect().height)
        await wait(16)
      }
      expect(grown.length).lessThan(20)
      expect(grown.at(-1)).greaterThan(38)
    })
  )

  it(
    'on again while it goes, eases back to its children’s whole height, though a layout reached it on the way, and shrinks from it after',
    steadily(async () => {
      await prefer(false)
      const drawn = laidOutAsDrawn({ r: 40 })
      const web = onPhone()
      restore = () => {
        web()
        drawn()
      }
      const view = (shown: boolean): React.ReactElement => (
        <Reveal testID="r" shown={shown}>
          <Text>Offline</Text>
        </Reveal>
      )
      const relaid = async (): Promise<void> => {
        await layOut(outer()!.firstElementChild!.getBoundingClientRect().height)
      }
      await render(view(true))
      await wait(32)
      await render(view(false))
      await wait(64)
      await relaid()
      const least = parseFloat(heightOf())
      expect(least).greaterThan(0)
      expect(least).lessThan(30)
      await render(view(true))
      const back: number[] = []
      while (heightOf() !== 'auto') {
        back.push(parseFloat(heightOf()))
        await relaid()
        await wait(16)
      }
      expect(back.length).lessThan(20)
      expect(back.at(-1)).greaterThan(38)
      expect(opacityOf()).equals(1)
      await render(view(false))
      await wait(16)
      expect(parseFloat(heightOf())).greaterThan(20)
      await wait(300)
      expect(outer()).equals(null)
    })
  )

  it(
    'asked to resize, eases to all that its children grow to while it stands, laid out in a render or after one',
    steadily(async () => {
      await prefer(false)
      const heights: Record<string, number> = { r: 40 }
      const drawn = laidOutAsDrawn(heights)
      const web = onPhone()
      restore = () => {
        web()
        drawn()
      }
      const view = (label: string): React.ReactElement => (
        <Reveal testID="r" resizes>
          <Text>{label}</Text>
        </Reveal>
      )
      await render(view('One line'))
      await wait(32)
      expect(heightOf()).equals('40px')
      expect(outer()!.style.overflowY).equals('scroll')
      heights.r = 100
      await render(view('Three lines'))
      await wait(300)
      expect(heightOf()).equals('100px')
      heights.r = 130
      await layOut(outer()!.firstElementChild!.getBoundingClientRect().height)
      await wait(300)
      expect(heightOf()).equals('130px')
      heights.r = 60
      await render(view('Two lines'))
      await wait(300)
      expect(heightOf()).equals('60px')
    })
  )

  it(
    'holds another, each growing to its own whole height',
    steadily(async () => {
      await prefer(false)
      const drawn = laidOutAsDrawn({ r: 80, inside: 30 })
      const web = onPhone()
      restore = () => {
        web()
        drawn()
      }
      const view = (outside: boolean, inside: boolean): React.ReactElement => (
        <Reveal testID="r" shown={outside}>
          <Text>Offline</Text>
          <Reveal testID="inside" shown={inside}>
            <Text>One edit</Text>
          </Reveal>
        </Reveal>
      )
      await render(view(false, false))
      await render(view(true, false))
      await wait(300)
      expect(heightOf()).equals('auto')
      await render(view(true, true))
      await layOut(
        outer('inside')!.firstElementChild!.getBoundingClientRect().height,
        'inside'
      )
      await wait(48)
      const midway = parseFloat(heightOf('inside'))
      expect(midway).greaterThan(5)
      expect(midway).lessThan(30)
      expect(heightOf()).equals('auto')
      await wait(300)
      expect(heightOf('inside')).equals('auto')
    })
  )

  it(
    'around words that swap in a box of their own, both come to stand at the words’ whole height, though the words were laid out cut on the way',
    steadily(async () => {
      await prefer(false)
      // The box `Swapped` draws, named as it is first drawn.
      function Words(): React.ReactElement {
        React.useLayoutEffect(() => {
          const press = host.querySelector('[data-testid="held"]')!
          ;(press.firstElementChild as HTMLElement).dataset.testid = 'words'
        }, [])
        return <Text>Not sent</Text>
      }
      const drawn = laidOutAsDrawn({
        words: 40,
        r: () => {
          const own = parseFloat(heightOf('words'))
          return Number.isNaN(own) ? 40 : own
        }
      })
      const web = onPhone()
      restore = () => {
        web()
        drawn()
      }
      const view = (shown: boolean): React.ReactElement => (
        <Reveal testID="r" shown={shown}>
          <Pressable testID="held">
            <Swapped swapKey="refused">
              <Words />
            </Swapped>
          </Pressable>
        </Reveal>
      )
      await render(view(false))
      await render(view(true))
      await wait(48)
      // A layout as the phone made it: the words no taller than the box
      // around them all had grown.
      const cut = parseFloat(heightOf())
      expect(cut).greaterThan(0)
      expect(cut).lessThan(38)
      await layOut(cut, 'words')
      const told = { words: cut, r: 40 }
      for (let frame = 0; frame < 60; frame++) {
        await wait(16)
        for (const box of ['words', 'r'] as const) {
          const inner = outer(box)!.firstElementChild!
          const size = inner.getBoundingClientRect().height
          if (size === told[box]) continue
          told[box] = size
          await layOut(size, box)
        }
      }
      expect(heightOf('words')).equals('40px')
      expect(heightOf()).equals('auto')
      expect(opacityOf()).equals(1)
    })
  )

  for (const by of ['Reduce Motion', 'still'])
    it(
      `hidden as ${by} is turned on, then shown, stands whole as it only fades, and moves again once it is off`,
      steadily(async () => {
        const drawn = laidOutAsDrawn({ r: 40 })
        const web = onPhone()
        restore = () => {
          web()
          drawn()
        }
        await prefer(false)
        const heard: Array<(reduced: boolean) => void> = []
        AccessibilityInfo.addEventListener = ((
          _event: string,
          hear: (reduced: boolean) => void
        ) => {
          heard.push(hear)
          return { remove: () => undefined }
        }) as unknown as typeof AccessibilityInfo.addEventListener
        const seen: string[][] = []
        // Beside it stands one that hears the setting change: a box never yet
        // shown is not there to.
        const view = (shown: boolean, still: boolean): React.ReactElement => (
          <>
            <Reveal testID="beside">{null}</Reveal>
            <Reveal testID="r" shown={shown} still={still}>
              <FirstLook seen={seen} />
            </Reveal>
          </>
        )
        const only = async (on: boolean): Promise<void> => {
          if (by === 'still') await render(view(false, on))
          else {
            AccessibilityInfo.isReduceMotionEnabled = async () => on
            await act(async () => {
              for (const hear of heard) hear(on)
            })
          }
          await wait(48)
        }
        await render(view(false, false))
        await wait(48)
        await only(true)
        await render(view(true, by === 'still'))
        // Nothing said of its opacity: Reanimated's own fade has it.
        expect(seen.at(-1)![0]).equals('auto')
        expect(['', '1']).contains(seen.at(-1)![1])
        await wait(300)
        expect(heightOf()).equals('auto')
        expect(opacityOf()).equals(1)
        await render(view(false, by === 'still'))
        expect(outer()).equals(null)
        await only(false)
        await render(view(true, false))
        expect(seen.at(-1)).deep.equals(['0.1px', '0'])
        await wait(300)
        expect(heightOf()).equals('auto')
        expect(opacityOf()).equals(1)
      })
    )

  it(
    'a card that comes back to the top of a list pushes the others down as it grows, not in one frame',
    steadily(async () => {
      await prefer(false)
      const drawn = laidOutAsDrawn({ 'card 3': 70, 'card 4': 70, 'card 5': 70 })
      const web = onPhone()
      restore = () => {
        web()
        drawn()
      }
      const view = (ids: number[]): React.ReactElement => (
        <LeavingCards ids={ids} atOnce={false} gap={16}>
          {id => <Text testID={`card ${id}`}>{id}</Text>}
        </LeavingCards>
      )
      const boxOf = (id: number): HTMLElement =>
        outer(`card ${id}`)!.parentElement!.parentElement!
      await render(view([4, 5]))
      await render(view([3, 4, 5]))
      expect(boxOf(3).nextElementSibling).equals(boxOf(4))
      const heights: number[] = []
      while (boxOf(3).style.height !== 'auto') {
        heights.push(parseFloat(boxOf(3).style.height))
        await wait(16)
      }
      // The room it takes above the others, frame by frame.
      expect(heights.length).greaterThan(8)
      expect(heights[0]).lessThan(35)
      expect(heights.at(-1)).greaterThan(68)
      for (const [at, tall] of heights.entries())
        expect(tall).least(heights[at - 1] ?? 0)
      expect(boxOf(3).style.opacity).equals('1')
    })
  )

  it(
    'shown in the render that has it only fade, does not stay at nothing',
    steadily(async () => {
      await prefer(false)
      const drawn = laidOutAsDrawn({ r: 40 })
      const web = onPhone()
      restore = () => {
        web()
        drawn()
      }
      const view = (shown: boolean): React.ReactElement => (
        <Reveal testID="r" shown={shown} still={shown}>
          <Text>Offline</Text>
        </Reveal>
      )
      await render(view(false))
      await wait(48)
      await render(view(true))
      await wait(48)
      expect(heightOf()).equals('auto')
      expect(opacityOf()).equals(1)
    })
  )

  it('hidden as Reduce Motion is turned off, is nothing in the render that brings it', async () => {
    const drawn = laidOutAsDrawn({ r: 40 })
    const web = onPhone()
    restore = () => {
      web()
      drawn()
    }
    await prefer(true)
    const heard: Array<(reduced: boolean) => void> = []
    AccessibilityInfo.addEventListener = ((
      _event: string,
      hear: (reduced: boolean) => void
    ) => {
      heard.push(hear)
      return { remove: () => undefined }
    }) as unknown as typeof AccessibilityInfo.addEventListener
    const seen: string[][] = []
    // Beside it stands one that hears the setting change: a box never yet
    // shown is not there to.
    const view = (shown: boolean): React.ReactElement => (
      <>
        <Reveal testID="beside">{null}</Reveal>
        <Reveal testID="r" shown={shown}>
          <FirstLook seen={seen} />
        </Reveal>
      </>
    )
    await render(view(false))
    await wait(60)
    AccessibilityInfo.isReduceMotionEnabled = async () => false
    await act(async () => {
      for (const hear of heard) hear(false)
    })
    await wait(60)
    await render(view(true))
    expect(seen).deep.equals([['0.1px', '0']])
    await wait(60)
    expect(opacityOf()).within(0.01, 0.99)
    await wait(400)
    expect(heightOf()).equals('auto')
    expect(opacityOf()).equals(1)
  })

  for (const still of [false, true])
    it(`first shown ${still ? 'still' : 'with Reduce Motion on'}, is as tall as its children from the render that brings it`, async () => {
      const drawn = laidOutAsDrawn({ r: 40 })
      const web = onPhone()
      restore = () => {
        web()
        drawn()
      }
      await prefer(!still)
      const seen: string[][] = []
      const view = (shown: boolean): React.ReactElement => (
        <Reveal testID="r" shown={shown} still={still}>
          <FirstLook seen={seen} />
        </Reveal>
      )
      await render(view(false))
      await wait(60)
      await render(view(true))
      expect(seen).deep.equals([['auto', '']])
      await wait(300)
      expect(heightOf()).equals('auto')
      expect(opacityOf()).equals(1)
    })

  it('asked to resize, stands at its children’s height, so that a render that changes it is drawn at the old one and eases to the new, then moves with them between renders', async () => {
    await prefer(false)
    const heights: Record<string, number> = { r: 40 }
    const drawn = laidOutAsDrawn(heights)
    const web = onPhone()
    restore = () => {
      web()
      drawn()
    }
    const view = (label: string, still = false): React.ReactElement => (
      <Reveal testID="r" still={still} resizes>
        <Text>{label}</Text>
      </Reveal>
    )
    await render(view('One line'))
    // Reanimated draws what it is given in its next frame.
    await wait(40)
    expect(heightOf()).equals('40px')
    // At rest too it scrolls: React Native's layout would squeeze words that
    // come to need another line into the height they had, and it would never
    // hear that they are taller.
    expect(outer()!.style.overflowY).equals('scroll')
    // Its children have room around them for their shadows, which it would
    // otherwise cut, where they stand.
    const inner = getComputedStyle(outer()!.firstElementChild!)
    const box = getComputedStyle(outer()!)
    expect([inner.paddingLeft, inner.paddingBottom]).deep.equals(['8px', '8px'])
    expect([box.marginLeft, box.marginBottom]).deep.equals(['-8px', '-8px'])
    heights.r = 100
    await render(view('Three lines'))
    expect(outer()!.style.overflowY).equals('scroll')
    // Drawn at the height they had, it starts easing at once: a frame may
    // already have passed.
    const start = parseFloat(heightOf())
    expect(start).greaterThanOrEqual(40)
    expect(start).lessThan(70)
    await wait(60)
    const before = parseFloat(heightOf())
    expect(before).greaterThan(40)
    expect(before).lessThan(100)
    // One of its children grows 30 px, laid out after the render.
    heights.r = 130
    await layOut(130)
    expect(parseFloat(heightOf()) - before).closeTo(30, 1)
    await wait(400)
    // It stays at their height, rather than as tall as they are.
    expect(heightOf()).equals('130px')
    // Only fading, it is as tall as they are, its style still on: a frame
    // later it leaves the opacity alone.
    await render(view('Three lines', true))
    await wait(60)
    expect(heightOf()).equals('auto')
    expect(opacityOf()).equals(1)
    heights.r = 160
    await render(view('Four lines', true))
    await wait(40)
    expect(heightOf()).equals('auto')
    // Moving again, it stands at their height once more.
    await render(view('Four lines'))
    await wait(40)
    expect(heightOf()).equals('160px')
  })

  it('comes from and goes to nothing on a phone, moving nothing below it, from the commit that brings it', async () => {
    await prefer(false)
    restore = onPhone()
    const gap = 20
    /** What it adds to the page, with the gap its parent leaves before it. */
    const added = (): number => {
      const { height, marginTop, marginBottom } = outer()!.style
      return (
        gap +
        [height, marginTop, marginBottom].reduce(
          (sum, side) => sum + parseFloat(side),
          0
        )
      )
    }
    const commits: Array<[number, string]> = []
    const Line = (): React.ReactElement => {
      React.useLayoutEffect(() => {
        commits.push([added(), outer()!.style.opacity])
      }, [])
      return <Text>Enter a player name.</Text>
    }
    const view = (shown: boolean): React.ReactElement => (
      <Reveal testID="r" shown={shown} resizes gapBefore={gap}>
        <Line />
      </Reveal>
    )
    await render(view(false))
    await render(view(true))
    // Never whole for a frame first.
    expect(commits).deep.equals([[0, '0']])
    await layOut(53)
    await wait(60)
    expect(opacityOf()).within(0.01, 0.99)
    await wait(400)
    expect(heightOf()).equals('53px')
    expect(opacityOf()).equals(1)
    await render(view(false))
    const going: number[] = []
    for (let n = 0; n < 100 && outer() != null; n++) {
      going.push(added())
      await wait(8)
    }
    expect(outer()).equals(null)
    expect(going.some(room => room > 4 && room < 53)).equals(true)
    expect(Math.min(...going)).within(0, 4)
  })

  it('gentle, is seen to open and to close on a phone kept from drawing for as long as that takes, slow at both ends', async () => {
    await prefer(false)
    restore = onPhone()
    holdTime()
    let gone = 0
    const view = (shown: boolean): React.ReactElement => (
      <Reveal
        testID="r"
        shown={shown}
        resizes
        gentle
        onGone={() => {
          gone++
        }}
      >
        <Text>A week of hours</Text>
      </Reveal>
    )
    /** How solid it was in each frame `seen` last saw. */
    let solid: number[] = []
    /** Its height in each frame after a stall longer than the whole ease. */
    const seen = async (): Promise<number[]> => {
      const heights: number[] = []
      solid = []
      await pass(16)
      frames!.stall(400)
      for (let n = 0; n < 40 && outer() != null; n++) {
        await pass(16)
        if (outer() == null) break
        heights.push(parseFloat(heightOf()))
        solid.push(opacityOf())
      }
      return heights
    }
    /** The frames that draw it part-way, in the 450 px left on the screen. */
    const partWay = (heights: number[]): number =>
      heights.filter(height => height > 17 && height < 450).length
    await render(view(false))
    await render(view(true))
    await layOut(1000)
    const opening = await seen()
    expect(opening[0]).lessThan(100)
    // A phone still drawing the block shows none of its first three frames:
    // the one before the stall, and two after it.
    expect(opening[2]).lessThan(100)
    expect(partWay(opening.slice(2))).greaterThanOrEqual(4)
    expect(opening).deep.equals([...opening].sort((a, b) => a - b))
    expect(heightOf()).equals('1000px')
    expect(opacityOf()).equals(1)
    // One first drawn hidden has already told it was gone.
    gone = 0
    await render(view(false))
    const closing = await seen()
    expect(closing[0]).greaterThan(900)
    expect(partWay(closing)).greaterThanOrEqual(4)
    expect(closing).deep.equals([...closing].sort((a, b) => b - a))
    // It is still to be seen as its foot comes onto the screen.
    expect(solid[closing.findIndex(height => height < 450)]).greaterThan(0.25)
    expect(outer()).equals(null)
    expect(gone).equals(1)
  })

  it('paced, shows no more than a frame’s share of the way after a frame that was held up, taking longer instead, two given together keeping together', async () => {
    await prefer(false)
    restore = onPhone()
    holdTime()
    const view = (shown: boolean): React.ReactElement => (
      <>
        {['r', 'half', 'clock'].map(id => (
          <Reveal key={id} testID={id} shown={shown} paced={id !== 'clock'}>
            <Text>{id}</Text>
          </Reveal>
        ))}
      </>
    )
    /** How much of it is drawn, out of 1, and how solid. */
    const look = (id: string): [number, number] => {
      const height = outer(id)?.style.height
      if (height == null) return [0, 0]
      return [height === 'auto' ? 1 : parseFloat(height) / 100, opacityOf(id)]
    }
    /**
     * How far each frame takes its height and its opacity, with nothing drawn
     * for longer than the whole ease once the first has begun it.
     */
    const steps = async (shown: boolean): Promise<Array<[number, number]>> => {
      const seen: Array<[number, number]> = []
      let last = look('r')
      for (let n = 0; n < 40; n++) {
        await pass(16)
        if (n === 0) frames!.stall(400)
        const now = look('r')
        expect(look('half'), `frame ${n}`).deep.equals(now)
        // One not paced is there by the first frame after that.
        if (n === 1)
          expect(look('clock')[0]).within(shown ? 1 : 0, shown ? 1 : 0.01)
        const way = shown ? 1 : -1
        seen.push([(now[0] - last[0]) * way, (now[1] - last[1]) * way])
        last = now
      }
      return seen
    }
    await render(view(false))
    await render(view(true))
    for (const id of ['r', 'half', 'clock']) await layOut(100, id)
    for (const shown of [true, false]) {
      if (!shown) await render(view(false))
      const seen = await steps(shown)
      for (const each of [0, 1]) {
        const moved = seen.map(step => step[each])
        expect(Math.max(...moved)).lessThan(0.3)
        expect(Math.min(...moved)).greaterThanOrEqual(0)
        expect(moved.filter(step => step > 0).length).greaterThan(5)
      }
      expect(look('r')).deep.equals(shown ? [1, 1] : [0, 0])
    }
  })

  it('at rest, takes each height something in it eases to as it is, beginning no ease of its own', async () => {
    await prefer(false)
    const heights: Record<string, number> = { r: 40 }
    const drawn = laidOutAsDrawn(heights)
    const web = onPhone()
    restore = () => {
      web()
      drawn()
    }
    const view = (label: string): React.ReactElement => (
      <Reveal testID="r" resizes eases>
        <Text>{label}</Text>
      </Reveal>
    )
    await render(view('One line'))
    await wait(40)
    // Then once more after it eased a change of its own, and stands again.
    for (const [from, taken] of [
      [40, [41, 47, 55, 60]],
      [100, [97, 80, 62]]
    ] as const) {
      if (from !== 40) {
        heights.r = from
        await render(view('Three lines'))
        expect(parseFloat(heightOf())).lessThan(from - 10)
        await wait(60)
        expect(parseFloat(heightOf())).within(60.01, from - 0.01)
        await wait(400)
      }
      expect(heightOf()).equals(`${from}px`)
      for (const next of taken) {
        heights.r = next
        await layOut(next)
        await wait(40)
        expect(heightOf()).equals(`${next}px`)
      }
    }
  })

  it('not asked to resize, stays as tall as its children through a render that changes them, as it grows and shrinks', async () => {
    await prefer(false)
    const heights: Record<string, number> = { r: 40 }
    const drawn = laidOutAsDrawn(heights)
    const web = onPhone()
    restore = () => {
      web()
      drawn()
    }
    const view = (label: string): React.ReactElement => (
      <Reveal testID="r">
        <Text>{label}</Text>
      </Reveal>
    )
    await render(view('One line'))
    await wait(40)
    expect(heightOf()).equals('auto')
    expect(outer()!.style.overflowY).equals('visible')
    expect(getComputedStyle(outer()!.firstElementChild!).paddingLeft).equals(
      '0px'
    )
    heights.r = 100
    await render(view('Three lines'))
    expect(heightOf()).equals('auto')
    await wait(60)
    expect(heightOf()).equals('auto')
  })

  it('grows from nothing in a box that lays its children out at their own height: one that hid what it cuts would lay them out no taller than itself', async () => {
    await prefer(false)
    const heights: Record<string, number> = { r: 64 }
    const drawn = laidOutAsDrawn(heights)
    const web = onPhone()
    restore = () => {
      web()
      drawn()
    }
    await render(
      <Reveal testID="r" appear>
        <Text>Majors</Text>
      </Reveal>
    )
    expect(outer()!.style.overflowY).equals('scroll')
    await wait(80)
    const midway = parseFloat(heightOf())
    expect(midway).greaterThan(0)
    expect(midway).lessThan(64)
    expect(outer()!.style.overflowY).equals('scroll')
    await wait(300)
    expect(heightOf()).equals('auto')
    expect(outer()!.style.overflowY).equals('visible')
  })

  it('asked to wait, shown again as it goes, stands where it was turned back and never closes further', async () => {
    await prefer(false)
    const heights: Record<string, number> = { r: 100 }
    const drawn = laidOutAsDrawn(heights)
    const web = onPhone()
    restore = () => {
      web()
      drawn()
    }
    let gone = 0
    const view = (shown: boolean): React.ReactElement => (
      <Reveal
        testID="r"
        shown={shown}
        waits
        onGone={() => {
          gone++
        }}
      >
        <Text>Refused</Text>
      </Reveal>
    )
    await render(view(true))
    await wait(60)
    // Partway, and close to its end, where the shrink could end in the wait.
    for (const below of [70, 4]) {
      await render(view(false))
      const height = (): number =>
        heightOf() === 'auto' ? 100 : parseFloat(heightOf())
      while (height() > below) await wait(8)
      await render(view(true))
      await wait(40)
      const stood = height()
      expect(stood).greaterThan(0)
      for (let look = 0; look < 80; look++) {
        expect(height()).greaterThanOrEqual(stood)
        await wait(8)
      }
      expect(heightOf()).equals('auto')
      expect(opacityOf()).equals(1)
      expect(gone).equals(0)
    }
  })

  it('asked to wait, stands for four frames as it comes and goes at once, opening and closing by no more than a frame’s worth at a time', async () => {
    await prefer(false)
    const heights: Record<string, number> = { r: 100 }
    const drawn = laidOutAsDrawn(heights)
    const web = onPhone()
    const { requestAnimationFrame: ask, cancelAnimationFrame: cancel } =
      globalThis
    let queued = new Map<number, FrameRequestCallback>()
    let id = 0
    restore = () => {
      globalThis.requestAnimationFrame = ask
      globalThis.cancelAnimationFrame = cancel
      web()
      drawn()
    }
    // Each frame comes 40 ms late, as a phone held up by its keyboard draws.
    const frame = async (): Promise<number> => {
      await wait(40)
      const due = queued
      queued = new Map()
      await act(async () => {
        for (const run of due.values()) run(performance.now())
      })
      if (outer() == null) return 0
      const height = heightOf()
      return height === 'auto' ? 100 : parseFloat(height)
    }
    const view = (shown: boolean): React.ReactElement => (
      <Reveal testID="r" shown={shown} waits>
        <Text>Refused</Text>
      </Reveal>
    )
    await render(view(false))
    globalThis.requestAnimationFrame = run => {
      queued.set(++id, run)
      return id
    }
    globalThis.cancelAnimationFrame = handle => {
      if (handle != null) queued.delete(handle)
    }
    /** The heights it is drawn at from its first move until it stands. */
    const steps = async (from: number, to: number): Promise<number[]> => {
      const seen: number[] = []
      for (let count = 0; count < 30; count++) {
        if (outer() == null) break
        const at = await frame()
        if (Math.abs(at - from) > 1 && Math.abs(at - to) > 1) seen.push(at)
      }
      return seen
    }
    await render(view(true))
    for (let count = 0; count < 4; count++)
      expect(await frame()).lessThanOrEqual(1)
    const opening = await steps(0, 100)
    expect(opening[0]).lessThan(40)
    expect(opening.length).greaterThan(5)
    expect(opening).deep.equals([...opening].sort((a, b) => a - b))
    expect(heightOf()).equals('auto')
    expect(opacityOf()).equals(1)

    await render(view(false))
    // Its first frame has moved it.
    const first = await frame()
    expect(first).lessThan(99)
    const closing = [first, ...(await steps(100, 0))]
    expect(closing[0]).greaterThan(60)
    expect(closing.length).greaterThan(5)
    expect(closing).deep.equals([...closing].sort((a, b) => b - a))

    // Off and on again as it starts to close, it closes no further.
    await wait(0)
    await render(view(true))
    await steps(0, 100)
    await render(view(false))
    await frame()
    await render(view(true))
    // One step was already on its way.
    const stood = await frame()
    expect(stood).greaterThan(30)
    for (let count = 0; count < 24; count++)
      expect(await frame()).greaterThanOrEqual(stood)
    expect(opacityOf()).equals(1)
  })

  it('having come growing, comes wholly seen once Reduce Motion is on, for whatever is drawn after its fade', async () => {
    const heights: Record<string, number> = { r: 40 }
    const drawn = laidOutAsDrawn(heights)
    const web = onPhone()
    restore = () => {
      web()
      drawn()
    }
    const view = (reduced: boolean, shown: boolean): React.ReactElement => (
      <SharedMotionPreference.Provider value={reduced}>
        <Reveal testID="r" shown={shown}>
          <Text>Refused</Text>
        </Reveal>
      </SharedMotionPreference.Provider>
    )
    await render(view(false, false))
    await render(view(false, true))
    await wait(400)
    expect(opacityOf()).equals(1)
    await render(view(false, false))
    await wait(400)
    expect(outer()).equals(null)
    await render(view(true, false))
    await wait(60)
    for (let time = 0; time < 2; time++) {
      await render(view(true, true))
      // The style the box is drawn with, under any fade that plays over it.
      expect(opacityOf()).equals(1)
      await wait(300)
      await render(view(true, true))
      expect(opacityOf()).equals(1)
      await render(view(true, false))
      await wait(300)
      expect(outer()).equals(null)
    }
  })

  it('lets its children be as tall as they are while it grows and shrinks, cutting them', async () => {
    await prefer(false)
    const heights: Record<string, number> = { r: 100 }
    const drawn = laidOutAsDrawn(heights)
    const web = onPhone()
    restore = () => {
      web()
      drawn()
    }
    const view = (shown: boolean): React.ReactElement => (
      <Reveal testID="r" shown={shown}>
        <Text>Field 1</Text>
      </Reveal>
    )
    await render(view(false))
    // The layout of React Native squeezes the children of a box of a set
    // height into it, unless it scrolls.
    for (const shown of [true, false]) {
      await render(view(shown))
      await wait(60)
      expect(heightOf()).matches(/px$/)
      expect(outer()!.style.overflowY).equals('scroll')
      await wait(400)
    }
    expect(outer()).equals(null)
  })

  it('asked to resize, opens to its children’s height each time it comes back', async () => {
    await prefer(false)
    // As React Native lays them out: squeezed into a box of a set height,
    // unless it scrolls.
    const drawn = laidOutAsDrawn({
      get r() {
        const box = outer()?.style
        const set = parseFloat(box?.height ?? '')
        return box?.overflowY === 'scroll' || Number.isNaN(set)
          ? 100
          : Math.min(set, 100)
      }
    })
    const web = onPhone()
    restore = () => {
      web()
      drawn()
    }
    const view = (shown: boolean): React.ReactElement => (
      <Reveal testID="r" shown={shown} resizes>
        <Text>Monday</Text>
      </Reveal>
    )
    await render(view(true))
    await wait(40)
    expect(heightOf()).equals('100px')
    for (const time of ['first', 'second']) {
      await render(view(false))
      await wait(400)
      expect(outer()).equals(null)
      await render(view(true))
      await wait(60)
      expect(parseFloat(heightOf())).greaterThan(0)
      expect(parseFloat(heightOf())).lessThan(100)
      await wait(400)
      expect(heightOf(), time).equals('100px')
    }
  })

  it('with Reduce Motion turned on while it stands, stands as tall as its children, wholly seen, so that what grows after is not cut', async () => {
    const heights: Record<string, number> = { r: 40 }
    const drawn = laidOutAsDrawn(heights)
    const web = onPhone()
    restore = () => {
      web()
      drawn()
    }
    let reduced = false
    const heard: Array<(reduced: boolean) => void> = []
    AccessibilityInfo.isReduceMotionEnabled = async () => reduced
    AccessibilityInfo.addEventListener = ((
      _event: string,
      hear: (reduced: boolean) => void
    ) => {
      heard.push(hear)
      return { remove: () => undefined }
    }) as unknown as typeof AccessibilityInfo.addEventListener
    await render(<Reveal key="settling">{null}</Reveal>)
    await wait(0)
    const view = (label: string): React.ReactElement => (
      <Reveal testID="r" resizes>
        <Text>{label}</Text>
      </Reveal>
    )
    await render(view('One line'))
    await wait(40)
    expect(heightOf()).equals('40px')
    expect(outer()!.style.overflowY).equals('scroll')
    reduced = true
    await act(async () => {
      for (const hear of heard) hear(true)
    })
    await wait(60)
    expect(heightOf()).equals('auto')
    expect(outer()!.style.overflowY).equals('visible')
    expect(opacityOf()).equals(1)
    heights.r = 100
    await render(view('Three lines'))
    await wait(40)
    expect(heightOf()).equals('auto')
  })

  for (const resizes of [false, true])
    it(
      `first drawn not shown${resizes ? ', asked to resize' : ''}, is drawn at nothing as it comes, and grows from there`,
      steadily(async () => {
        await prefer(false)
        const drawn = laidOutAsDrawn({ r: 100 })
        const web = onPhone()
        restore = () => {
          web()
          drawn()
        }
        let first: [string, number] | undefined
        const read = (height: string, opacity: number): void => {
          first = [height, opacity]
        }
        const view = (shown: boolean): React.ReactElement => (
          <Reveal testID="r" shown={shown} resizes={resizes}>
            <AsDrawn read={read} />
          </Reveal>
        )
        await render(view(false))
        await wait(40)
        expect(outer()).equals(null)
        // The second time it went itself, and stands at nothing since.
        for (let time = 0; time < 2; time++) {
          first = undefined
          await render(view(true))
          // One that leaves room around its children takes that much for its
          // margins to take back, so that what is under it does not move.
          const none = resizes ? 16 : 0
          expect(first).deep.equals([resizes ? '16px' : '0.1px', 0])
          const { marginTop, marginBottom } = getComputedStyle(outer()!)
          const taken = parseFloat(marginTop) + parseFloat(marginBottom)
          expect(none + taken).equals(0)
          await wait(60)
          expect(parseFloat(heightOf())).greaterThan(none)
          expect(parseFloat(heightOf())).lessThan(100)
          await wait(600)
          expect(heightOf()).equals(resizes ? '100px' : 'auto')
          expect(opacityOf()).equals(1)
          await render(view(false))
          let least = 100
          for (let frame = 0; outer() != null && frame < 60; frame++) {
            await wait(FRAME_MS)
            if (outer() != null) least = Math.min(least, parseFloat(heightOf()))
          }
          expect(outer()).equals(null)
          expect(least).within(none, none + 10)
        }
      })
    )

  it('asked to hold the page, tells it once how much shorter it gets as it goes, for at least longer than its ease takes, and nothing with Reduce Motion on', async () => {
    const drawn = laidOutAsDrawn({ r: 100, plain: 60 })
    const web = onPhone()
    restore = () => {
      web()
      drawn()
    }
    for (const reduced of [false, true]) {
      await prefer(reduced)
      const told: Array<[number, number]> = []
      const ease: EaseContent = (change, ms) => {
        told.push([change, ms])
        return undefined
      }
      const view = (shown: boolean): React.ReactElement => (
        <ContentEase.Provider value={ease}>
          <Reveal testID="r" shown={shown} holdsPage>
            <Text>Publish this option</Text>
          </Reveal>
          <Reveal testID="plain" shown={shown}>
            <Text>40 games scheduled.</Text>
          </Reveal>
        </ContentEase.Provider>
      )
      await render(view(true))
      await wait(600)
      expect(told).deep.equals([])
      await render(view(false))
      await wait(600)
      expect(told).deep.equals(
        reduced
          ? []
          : [
              [-100, 400],
              [-60, 220]
            ]
      )
    }
  })

  it(
    'comes at its own height while it only fades, and at nothing once it moves again, however that changed while it was not in the page',
    steadily(async () => {
      const drawn = laidOutAsDrawn({ r: 100 })
      const web = onPhone()
      restore = () => {
        web()
        drawn()
      }
      let reduced = true
      const heard: Array<(reduced: boolean) => void> = []
      AccessibilityInfo.isReduceMotionEnabled = async () => reduced
      AccessibilityInfo.addEventListener = ((
        _event: string,
        hear: (reduced: boolean) => void
      ) => {
        heard.push(hear)
        return { remove: () => undefined }
      }) as unknown as typeof AccessibilityInfo.addEventListener
      await render(<Reveal key="settling">{null}</Reveal>)
      await wait(0)
      let first: string | undefined
      const read = (height: string): void => {
        first = height
      }
      const view = (shown: boolean, still = false): React.ReactElement => (
        <Reveal testID="r" shown={shown} still={still}>
          <AsDrawn read={read} />
        </Reveal>
      )
      const change = async (next: boolean): Promise<void> => {
        reduced = next
        await act(async () => {
          for (const hear of heard) hear(next)
        })
        await wait(60)
      }
      const comes = async (at: string, still = false): Promise<void> => {
        first = undefined
        await render(view(true, still))
        expect(first).equals(at)
        await wait(600)
        expect(heightOf()).equals('auto')
        expect(opacityOf()).equals(1)
        await render(view(false, still))
        await wait(600)
        expect(outer()).equals(null)
      }
      // Never shown yet, with Reduce Motion on.
      await render(view(false))
      await wait(40)
      await change(false)
      await comes('0.1px')
      // Turned on and off while it is out of the page.
      await change(true)
      await comes('auto')
      await change(false)
      await comes('0.1px')
      // Gone at once as it was still, then moving.
      await render(view(false, true))
      await wait(60)
      await comes('auto', true)
      await render(view(false))
      await wait(60)
      await comes('0.1px')
    })
  )
})

describe('Reveal, under a pinned head on the phones', () => {
  let restore: () => void = () => undefined
  let told: Array<[change: number, ms: number]> = []
  const hear: EaseContent = (change, ms) => {
    told.push([change, ms])
    return undefined
  }
  let toggle: (shown: boolean) => void = () => undefined
  beforeEach(holdTime)
  afterEach(() => {
    restore()
  })

  function phone(heights: Record<string, number>): void {
    const drawn = laidOutAsDrawn(heights)
    const web = onPhone()
    restore = () => {
      web()
      drawn()
    }
    told = []
  }

  it('H1 tells the head once of each change of its height, as it starts', async () => {
    await prefer(false)
    const heights: Record<string, number> = { r: 52 }
    phone(heights)
    const view = (shown: boolean, resizes: boolean): React.ReactElement => (
      <ContentEase.Provider value={hear}>
        <Reveal testID="r" shown={shown} resizes={resizes} gapBefore={12}>
          <Text>Field 1</Text>
        </Reveal>
      </ContentEase.Provider>
    )
    for (const resizes of [false, true]) {
      // Asked to resize, it has 8 px of room on each side that its margins
      // take off the page: that much of its height never moves the page.
      const room = resizes ? 16 : 0
      heights.r = 52
      told = []
      await render(view(false, resizes))
      expect(told).deep.equals([])
      await render(view(true, resizes))
      expect(told).deep.equals([[52 - room, 220]])
      await layOut(52)
      await pass(320)
      expect(told).to.have.length(1)
      if (resizes) {
        // A render that changes its children's height, eased from the old one.
        heights.r = 80
        await render(view(true, resizes))
        await layOut(80)
        await pass(320)
        expect(told.slice(1)).deep.equals([[28, 220]])
      }
      told = []
      await render(view(false, resizes))
      expect(told).deep.equals([[room - heights.r, 220]])
      await pass(320)
      expect(outer()).equals(null)
      expect(told).to.have.length(1)
    }
  })

  it('H1b, gentle, tells the head the longer time it takes to come and go, and of its children’s own change the usual one', async () => {
    await prefer(false)
    const heights: Record<string, number> = { r: 116 }
    phone(heights)
    const view = (shown: boolean): React.ReactElement => (
      <ContentEase.Provider value={hear}>
        <Reveal testID="r" shown={shown} resizes gentle>
          <Text>A week of hours</Text>
        </Reveal>
      </ContentEase.Provider>
    )
    await render(view(false))
    await render(view(true))
    await layOut(116)
    await pass(480)
    expect(heightOf()).equals('116px')
    heights.r = 216
    await render(view(true))
    await layOut(216)
    await pass(480)
    await render(view(false))
    await pass(480)
    expect(outer()).equals(null)
    expect(told).deep.equals([
      [100, 320],
      [100, 220],
      [-200, 320]
    ])
  })

  it('H2 tells of the rest when it turns back as it goes, and of a height its children took by themselves as it grew', async () => {
    await prefer(false)
    phone({ r: 100 })
    const view = (shown: boolean): React.ReactElement => (
      <ContentEase.Provider value={hear}>
        <Reveal testID="r" shown={shown}>
          <Text>Field 1</Text>
        </Reveal>
      </ContentEase.Provider>
    )
    await render(view(true))
    expect(told).deep.equals([])
    await render(view(false))
    await pass(64)
    await render(view(true))
    expect(told).to.have.length(2)
    expect(told[1][0]).greaterThan(0).and.lessThan(100)
    await layOut(160)
    expect(told).to.have.length(3)
    expect(told[2][0]).greaterThan(60).and.lessThan(160)
    await pass(320)
    expect(told).to.have.length(3)
  })

  it('H5 turned off while it still grows, shrinks from the height it is drawn at, telling of that alone', async () => {
    await prefer(false)
    const view = (shown: boolean): React.ReactElement => (
      <ContentEase.Provider value={hear}>
        <Reveal testID="r" shown={shown} appear>
          <Text>Loading…</Text>
        </Reveal>
      </ContentEase.Provider>
    )
    phone({ r: 100 })
    await render(view(true))
    expect(told).deep.equals([[100, 220]])
    await pass(48)
    const at = parseFloat(heightOf())
    expect(at).greaterThan(0).and.lessThan(95)
    await render(view(false))
    expect(told).to.have.length(2)
    expect(told[1][0]).closeTo(-at, 1)
    let last = at
    for (let frame = 0; frame < 20 && outer() != null; frame++) {
      const height = parseFloat(heightOf())
      expect(height, `frame ${frame}`).at.most(last + 0.01)
      last = height
      await pass(16)
    }
    expect(outer()).equals(null)
    expect(told).to.have.length(2)
  })

  describe('asked to hold the page', () => {
    let freed = 0
    /** Each that was told, and whether it holds the page. */
    let asked: Array<boolean | undefined> = []
    const holding: EaseContent = (_change, _ms, holds) => {
      asked.push(holds)
      return () => {
        freed++
      }
    }
    const view = (shown: boolean, around = false): React.ReactElement => {
      const goes = (
        <Reveal testID="r" shown={shown} holdsPage paced>
          <Text>Publish this option</Text>
        </Reveal>
      )
      return (
        <ContentEase.Provider value={holding}>
          {around ? <Reveal testID="around">{goes}</Reveal> : goes}
        </ContentEase.Provider>
      )
    }
    beforeEach(() => {
      freed = 0
      asked = []
    })

    it('lets it go with the end of its paced ease, on slow frames too, and not before', async () => {
      for (const around of [false, true]) {
        freed = 0
        asked = []
        await prefer(false)
        phone({ r: 100, around: 100 })
        await render(view(true, around))
        await layOut(100)
        await render(view(false, around))
        expect(asked).deep.equals([true])
        // Ten frames a second, each a frame's time of the ease: by the clock
        // it was over long ago.
        for (let slow = 0; slow < 8; slow++) {
          await act(async () => {
            frames!.frame(100)
            mock.timers.tick(100)
          })
          expect(outer(), `slow frame ${slow}`).not.equals(null)
          expect(freed, `slow frame ${slow}`).equals(0)
        }
        for (let frame = 0; frame < 40 && outer() != null; frame++) {
          expect(freed).equals(0)
          await pass(16)
        }
        expect(outer()).equals(null)
        expect(freed).greaterThan(0)
        restore()
        restore = () => undefined
        await render(<Reveal key="settling">{null}</Reveal>)
      }
    })

    it('lets it go as it turns back, and as it is removed on its way', async () => {
      await prefer(false)
      phone({ r: 100 })
      await render(view(true))
      await layOut(100)
      await render(view(false))
      await pass(48)
      expect(freed).equals(0)
      await render(view(true))
      await pass(32)
      expect(freed).greaterThan(0)
      await pass(400)
      freed = 0
      await render(view(false))
      await pass(48)
      expect(freed).equals(0)
      await render(<Reveal key="settling">{null}</Reveal>)
      expect(freed).greaterThan(0)
    })
  })

  it('H3 tells nothing when it only fades, or leaves at once', async () => {
    phone({ r: 40 })
    const view = (
      shown: boolean,
      still: boolean,
      leavesAtOnce: boolean
    ): React.ReactElement => (
      <ContentEase.Provider value={hear}>
        <Reveal
          testID="r"
          shown={shown}
          still={still}
          leavesAtOnce={leavesAtOnce}
        >
          <Text>Field 1</Text>
        </Reveal>
      </ContentEase.Provider>
    )
    for (const [reduced, still, leavesAtOnce] of [
      [true, false, false],
      [false, true, false],
      [false, false, true]
    ] as const) {
      await prefer(reduced)
      await render(view(true, still, leavesAtOnce))
      await render(view(false, still, leavesAtOnce))
      await pass(48)
      if (!leavesAtOnce) {
        await render(view(true, still, leavesAtOnce))
        await pass(48)
      }
      expect(told).deep.equals([])
    }
  })

  it('H4 passes on what one inside it tells, once, and nothing once it goes itself', async () => {
    await prefer(false)
    const heights: Record<string, number> = { r: 100, in: 30 }
    phone(heights)
    function Inside(): React.ReactElement {
      const [shown, setShown] = useState(false)
      toggle = setShown
      return (
        <Reveal testID="in" shown={shown}>
          <Text>Guardian</Text>
        </Reveal>
      )
    }
    const view = (shown: boolean): React.ReactElement => (
      <ContentEase.Provider value={hear}>
        <Reveal testID="r" shown={shown}>
          <Inside />
        </Reveal>
      </ContentEase.Provider>
    )
    const turn = async (shown: boolean): Promise<void> => {
      await act(async () => {
        toggle(shown)
      })
    }
    // Growing itself, it eases on after the one inside, frame by frame, and
    // tells of none of those frames.
    await render(view(false))
    await render(view(true))
    await turn(true)
    expect(told).deep.equals([
      [100, 220],
      [30, 440]
    ])
    for (const height of [105, 118, 130]) {
      heights.r = height
      await layOut(height)
      await pass(16)
    }
    await pass(512)
    expect(told).to.have.length(2)
    expect(heightOf()).equals('auto')
    // Standing as tall as they are, it changes just as the one inside does.
    told = []
    await turn(false)
    expect(told).deep.equals([[-30, 220]])
    await pass(320)
    // Going, it takes the one inside with it.
    told = []
    await render(view(false))
    await turn(true)
    expect(told).deep.equals([[-130, 220]])
  })
})

describe('fromFirstFrame', () => {
  it('starts values given moments apart in one render at the same frame, skips nothing over slow first frames, and ends as its timing does', () => {
    // An array: a worklet keeps what it captures by value.
    const ended: number[] = []
    const given = (at: number): { step: (now: number) => boolean } => {
      const held = fromFirstFrame(
        withTiming(
          100,
          {
            duration: 100,
            easing: t => t,
            reduceMotion: ReduceMotion.Never
          },
          () => {
            ended.push(at)
          }
        )
      ) as unknown as AnimationObject<number>
      held.onStart(held, 0, at, null)
      expect(held.onFrame(held, at)).equals(false)
      return {
        step: now => {
          const done = held.onFrame(held, now)
          if (done) held.callback?.(true)
          values.set(at, held.current!)
          return done
        }
      }
    }
    const values = new Map<number, number>()
    // The next frame's time falls between the two, as it can after a render
    // that ran past it.
    const early = given(1000)
    const late = given(1003)
    for (const [now, value] of [
      [1001.5, 0],
      // Five slow frames, each worth one at 60 a second at most, the first
      // two less, then real time.
      [1041.5, 5],
      [1081.5, 15],
      [1121.5, 32],
      [1161.5, 49],
      [1201.5, 66],
      [1221.5, 86]
    ]) {
      expect([early.step(now), late.step(now)]).deep.equals([false, false])
      // To rounding: the clock is a sum of frames.
      for (const drawn of values.values()) expect(drawn).closeTo(value, 1e-9)
    }
    expect(values.size).equals(2)
    expect([early.step(1241.5), late.step(1241.5)]).deep.equals([true, true])
    expect([...values.values()]).deep.equals([100, 100])
    expect(ended).deep.equals([1000, 1003])
  })

  it('draws the steep start of a fade out and of a shrink, though its frames are at 60 a second or slower', () => {
    for (const frame of [17, 40]) {
      const drawn = (duration: number): number[] => {
        const held = fromFirstFrame(
          withTiming(0, {
            duration,
            easing: EASE_OUT,
            reduceMotion: ReduceMotion.Never
          })
        ) as unknown as AnimationObject<number>
        held.onStart(held, 1, 0, null)
        return [0, 1, 2, 3].map(step => {
          held.onFrame(held, step * frame)
          return held.current!
        })
      }
      // Its first step still shows what goes, before most of it has gone.
      const opacity = drawn(120)
      expect(opacity[1]).equals(1)
      expect(opacity[2]).within(0.7, 0.95)
      expect(opacity[3]).greaterThan(0.4)
      // The last button of the build window's question is a third of what
      // shrinks away: the shrink's first step leaves half of it at least.
      expect(drawn(220)[2]).greaterThan(5 / 6)
    }
  })
})

describe('Reveal, still', () => {
  it('only fades, where it stands: it never grows, shrinks or eases a new height, and goes at once, fading over the page', async () => {
    await prefer(false)
    const restore = laidOutAsDrawn({ r: 20 })
    try {
      let gone = 0
      const places: string[] = []
      const widths: string[] = []
      const view = (shown: boolean, label = 'Loading'): React.ReactElement => (
        <Reveal
          testID="r"
          still
          appear
          shown={shown}
          onGone={() => {
            gone++
          }}
        >
          <Text>{label}</Text>
        </Reveal>
      )
      await render(view(true))
      expect(heightOf()).equals('')
      await render(view(true, 'Loading the times'))
      await layOut(40)
      expect(heightOf()).equals('')
      const box = outer()!
      const seen = new window.MutationObserver(() => {
        places.push(box.style.position)
        widths.push(box.style.width)
      })
      seen.observe(box, { attributes: true })
      await render(view(false))
      seen.disconnect()
      expect(outer()).equals(null)
      expect(gone).equals(1)
      // Drawn last out of the page's flow where it stood, so what was below
      // took its place as it went.
      expect(places.at(-1)).equals('absolute')
      // As wide as it was, not the whole pixels of it (`offsetWidth`, which
      // is 0 here): a line in a narrower box would break in two.
      expect(widths.at(-1)).equals('300px')
    } finally {
      restore()
    }
  })
})

describe('Reveal, with Reduce Motion on', function () {
  onSteadyClock()
  it('goes without what had faded in inside it fading in again', async () => {
    await prefer(true)
    const view = (shown: boolean): React.ReactElement => (
      <Reveal testID="r" shown={shown}>
        <Animated.View entering={FADE_IN}>
          <Text>Inside</Text>
        </Animated.View>
      </Reveal>
    )
    await render(view(true))
    await wait(50)
    const inside = leaf('Inside').parentElement!
    expect(inside.style.animationName).equals('FadeIn')
    await render(view(false))
    // As Reanimated's copy has it, fading.
    expect(inside.style.animationName).equals('')
  })

  it('stands at its height as it fades in, and goes at once, fading over the page', async () => {
    await prefer(true)
    let gone = 0
    const view = (shown: boolean): React.ReactElement => (
      <Reveal
        testID="r"
        shown={shown}
        onGone={() => {
          gone++
        }}
      >
        <Text>Field 1</Text>
      </Reveal>
    )
    await render(view(true))
    expect(outer()).not.equals(null)
    // No height of its own to ease: nothing grows.
    expect(heightOf()).equals('')
    // Standing, it has no exit: it goes with a dialog that closes around it.
    expect(motionAbove(leaf('Field 1')).props.exiting).equals(undefined)
    await layOut(40)
    expect(heightOf()).equals('')
    await render(view(false))
    expect(outer()).equals(null)
    expect(gone).equals(1)
    await render(view(true))
    expect(host.textContent).equals('Field 1')
    expect(heightOf()).equals('')
  })

  it('is not seen before its fade in starts, though its parent draws again in the commit that brings it', async () => {
    await prefer(true)
    // What it replaces says it has gone in that commit, as a list's does.
    function Swap({ word }: { word: string }): React.ReactElement {
      const items = React.useMemo(() => [word], [word])
      const { entries, gone } = useLeaving(items, item => item)
      return (
        <>
          {entries.map(({ key, item, shown, fresh }) => (
            <Reveal
              key={key}
              testID={item}
              shown={shown}
              appear={fresh}
              onGone={() => {
                gone(key)
              }}
            >
              <Text>{item}</Text>
            </Reveal>
          ))}
        </>
      )
    }
    await render(<Swap word="old" />)
    expect(opacityOf('old')).equals(1)
    const frames: Array<() => void> = []
    const request = globalThis.requestAnimationFrame
    globalThis.requestAnimationFrame = next => {
      frames.push(() => {
        next(0)
      })
      return 0
    }
    try {
      await render(<Swap word="new" />)
      expect(outer('new')).not.equals(null)
      expect(opacityOf('new')).equals(0)
      await act(async () => {
        for (const frame of frames.splice(0)) frame()
      })
      expect(outer('new')!.style.opacity).equals('')
    } finally {
      globalThis.requestAnimationFrame = request
    }
  })

  it('goes with its parent, not fading over the page on its own', async () => {
    await prefer(true)
    const view = (shown: boolean): React.ReactElement => (
      <>
        {shown && (
          <Text>
            <Reveal testID="r" still>
              <Text>Field 1</Text>
            </Reveal>
          </Text>
        )}
      </>
    )
    await render(view(true))
    expect(outer()).not.equals(null)
    await render(view(false))
    await wait(40)
    expect(document.body.textContent).not.includes('Field 1')
  })

  it('does not start over the fade in of what it holds as it goes', async () => {
    await prefer(true)
    const view = (shown: boolean): React.ReactElement => (
      <Reveal testID="r" shown={shown}>
        <Reveal testID="inside" appear>
          <Text>Stream status</Text>
        </Reveal>
      </Reveal>
    )
    await render(view(true))
    await wait(60)
    const inside = outer('inside')!
    expect(inside.style.animationName).equals('FadeIn')
    await render(view(false))
    expect(outer()).equals(null)
    expect(inside.style.animationName).equals('')
  })

  it('stays hidden when it is drawn again before its fade in starts, and not for long', async () => {
    await prefer(true)
    const view = (words: string): React.ReactElement => (
      <Reveal testID="r" shown={words !== ''}>
        <Text>{words}</Text>
      </Reveal>
    )
    await render(view(''))
    // Both before the next frame, which starts the fade and shows it.
    act(() => {
      root!.render(view('Field 1'))
    })
    act(() => {
      root!.render(view('Field 2'))
    })
    const visibility = (): string => getComputedStyle(outer()!).visibility
    expect(visibility()).equals('hidden')
    await wait(420)
    await render(view('Field 3'))
    expect(visibility()).not.equals('hidden')
  })

  for (const hosted of [false, true])
    it(`fades where it was painted, as wide as it was, though what holds it has moved${hosted ? ', from a list that lets go of it as it hears' : ''}`, async () => {
      await prefer(true)
      const putBack = laidOutAsDrawn({ r: 40, copy: 40 })
      const told: boolean[] = []
      function Held({ shown }: { shown: boolean }): React.ReactElement | null {
        const [held, setHeld] = useState(true)
        if (!held) return null
        return (
          <Reveal
            testID="r"
            shown={shown}
            onGone={() => {
              told.push(outer() == null)
              if (hosted) setHeld(false)
            }}
          >
            <Text>Field 1</Text>
          </Reveal>
        )
      }
      const view = (shown: boolean): React.ReactElement => (
        <Held shown={shown} />
      )
      const widths: string[] = []
      const topsAsRead: string[] = []
      // Reanimated's stand-in, in a box that has moved by the time it is made.
      const copy = document.createElement('div')
      copy.dataset.testid = 'copy'
      try {
        await render(view(true))
        const box = outer()!
        box.style.width = '68.14px'
        const seen = new window.MutationObserver(() => {
          widths.push(box.style.width)
        })
        seen.observe(box, { attributes: true })
        const at = (node: Element, top: number, left: number): void => {
          Object.defineProperty(node, 'getBoundingClientRect', {
            configurable: true,
            value: () => ({ top, left })
          })
        }
        at(box, 120, 30)
        at(document.body, 50, 10)
        // Read for the second of the two, before the first is written.
        Object.defineProperty(document.body, 'clientLeft', {
          configurable: true,
          get: () => {
            topsAsRead.push(copy.style.top)
            return 0
          }
        })
        Object.defineProperty(box, 'dummyClone', {
          get: () => copy,
          set: () => undefined
        })
        await render(view(false))
        expect(outer()).equals(null)
        expect(told).deep.equals([true])
        seen.disconnect()
        expect(widths.at(-1)).equals('68.14px')
        expect([copy.style.top, copy.style.left]).deep.equals(['70px', '20px'])
        expect(topsAsRead).deep.equals([''])
      } finally {
        Reflect.deleteProperty(document.body, 'getBoundingClientRect')
        Reflect.deleteProperty(document.body, 'clientLeft')
        putBack()
      }
    })

  it('goes without a move inside it playing again, over or not', async () => {
    await prefer(true)
    const names: string[] = []
    const moved = React.createRef<React.ComponentRef<typeof View>>()
    const node = (): HTMLElement => moved.current as unknown as HTMLElement
    for (const playing of [false, true]) {
      const view = (shown: boolean): React.ReactElement => (
        <Reveal key={String(playing)} testID="r" shown={shown}>
          <View ref={moved} />
        </Reveal>
      )
      await render(view(true))
      node().style.animationName = 'REA-LAYOUT-1'
      Object.defineProperty(node(), 'getAnimations', {
        value: () => (playing ? ['one'] : [])
      })
      const inside = node()
      await render(view(false))
      names.push(inside.style.animationName)
    }
    expect(names).deep.equals(['', ''])
  })

  it('leaves a fade in with values of its own to Reanimated while it plays', () => {
    const box = document.createElement('div')
    const inside = box.appendChild(document.createElement('div'))
    let playing = true
    inside.getAnimations = () => (playing ? [{} as unknown as Animation] : [])
    inside.style.animationName = 'REA-ENTERING-1'
    settleFades(box)
    expect(inside.style.animationName).equals('REA-ENTERING-1')
    playing = false
    settleFades(box)
    expect(inside.style.animationName).equals('')
  })

  it('is not seen before its fade starts, drawn again or not, and is gone with what held it, fading nothing over the page', async () => {
    await prefer(true)
    const restore = laidOutAsDrawn({ r: 20 })
    try {
      const view = (held: boolean, label = 'Field 1'): React.ReactElement => (
        <>
          {held && (
            <Reveal testID="r" appear>
              <Text>{label}</Text>
            </Reveal>
          )}
        </>
      )
      await render(view(false))
      act(() => {
        root!.render(view(true))
      })
      act(() => {
        root!.render(view(true, 'Field 2'))
      })
      expect(opacityOf()).equals(0)
      await wait(60)
      expect(opacityOf()).equals(1)
      expect(outer()!.style.animationName).not.equals('')
      await render(view(false))
      expect(document.body.textContent).not.includes('Field 2')
    } finally {
      restore()
    }
  })

  it('takes its fade in off once over, so a move in the page plays none again', async () => {
    await prefer(true)
    await render(
      <Reveal testID="r" appear>
        <Text>Field 1</Text>
      </Reveal>
    )
    const box = outer()!
    const ends = (animationName: string): string => {
      box.style.animationName = animationName
      box.dispatchEvent(
        Object.assign(new window.Event('animationend', { bubbles: true }), {
          animationName
        })
      )
      return box.style.animationName
    }
    expect(ends(FadeIn.presetName)).equals('')
    expect(ends('another')).equals('another')
  })

  it('goes with what holds it as it stands, with no exit of its own', async () => {
    await prefer(true)
    await render(
      <View testID="holder">
        <Reveal testID="r">
          <Text>One line</Text>
        </Reveal>
      </View>
    )
    const holder = outer('holder')!
    const line = outer()!
    await render(<Text>Another page</Text>)
    expect(holder.isConnected).equals(false)
    // An exit would empty the view into a copy that fades on its own.
    expect(holder.contains(line)).equals(true)
    expect(line.textContent).equals('One line')
    expect(document.body.textContent).not.includes('One line')
  })

  it('leaves from where it stood in the window when the page, at its end, is scrolled back as it goes', async () => {
    await prefer(true)
    const restore = laidOutAsDrawn({ r: 40 })
    const clone = Object.getOwnPropertyDescriptor(Node.prototype, 'cloneNode')!
    // The page is scrolled 100 px while the view holds it up, 40 px without.
    const collapsed = (): boolean => outer()?.style.height === '0px'
    const drawn: string[][] = []
    try {
      const view = (shown: boolean): React.ReactElement => (
        <Reveal testID="r" shown={shown}>
          <Text>Field 1</Text>
        </Reveal>
      )
      await render(view(true))
      let gone = false
      Object.defineProperty(host, 'scrollTop', {
        configurable: true,
        get: () => (gone || collapsed() ? 40 : 100)
      })
      HTMLElement.prototype.cloneNode = function (this: HTMLElement, deep) {
        // Reanimated's copy, which fades out, is made of the view as drawn.
        if (this === outer()) {
          gone = true
          const { position, top, height, overflow } = this.style
          drawn.push([position, top, height, overflow])
        }
        return (clone.value as typeof this.cloneNode).call(this, deep)
      }
      await render(view(false))
      expect(drawn).deep.equals([['absolute', '-60px', 'auto', 'visible']])
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, 'cloneNode')
      restore()
    }
  })

  it('carries a view in it that has a move of its own out from where both stood as the page is scrolled back, still the same view', async () => {
    await prefer(true)
    const restore = laidOutAsDrawn({ r: 40 })
    const clone = Object.getOwnPropertyDescriptor(Node.prototype, 'cloneNode')!
    try {
      let mounts = 0
      function Words(): React.ReactElement {
        useLayoutEffect(() => {
          mounts++
        }, [])
        return <Text>Field 1</Text>
      }
      const view = (shown: boolean): React.ReactElement => (
        <MoveScope arrangement={String(shown)}>
          <Reveal testID="r" shown={shown}>
            <Moved>
              <Words />
            </Moved>
          </Reveal>
        </MoveScope>
      )
      await render(view(true))
      const box = outer()!
      const content = box.firstElementChild!
      const moved = content.firstElementChild as HTMLElement
      // The page is scrolled 100 px while the box holds it up, 40 px without.
      const out = (): boolean => box.style.position === 'absolute'
      Object.defineProperty(host, 'scrollTop', {
        configurable: true,
        get: () => (out() ? 40 : 100)
      })
      const rect = (): DOMRect =>
        new window.DOMRect(
          0,
          (out() ? parseFloat(box.style.top) : 0) - host.scrollTop,
          300,
          40
        )
      for (const node of [box, moved])
        Object.defineProperty(node, 'getBoundingClientRect', {
          configurable: true,
          value: rect
        })
      const left: Array<[string, string, boolean]> = []
      HTMLElement.prototype.cloneNode = function (this: HTMLElement, deep) {
        // Reanimated's copy, which fades out, is made of the view as drawn.
        if (this === box)
          left.push([
            box.style.top,
            moved.style.animationName,
            box.lastElementChild === content
          ])
        return (clone.value as typeof this.cloneNode).call(this, deep)
      }
      await render(view(false))
      expect(left).deep.equals([['-60px', '', true]])
      expect(moved.textContent).equals('Field 1')
      expect(mounts).equals(1)
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, 'cloneNode')
      restore()
    }
  })

  it('eases a new height all the same for a view that asks to', async () => {
    await prefer(true)
    const heights: Record<string, number> = { r: 21 }
    const restore = laidOutAsDrawn(heights)
    try {
      const view = (label: string): React.ReactElement => (
        <Reveal testID="r" eases>
          <Text>{label}</Text>
        </Reveal>
      )
      await render(view('One line'))
      expect(heightOf()).equals('auto')
      heights.r = 42
      await render(view('Two lines'))
      expect(parseFloat(heightOf())).within(21, 36)
      await wait(60)
      expect(parseFloat(heightOf()), 'on its way').within(21.01, 41.99)
      await wait(400)
      expect(heightOf()).equals('auto')
    } finally {
      restore()
    }
  })

  /** What of a view is seen at the start of each frame, until its fade ends. */
  const seen = (): string => {
    const box = outer()
    if (box == null) return 'gone'
    if (box.style.visibility === 'hidden' || opacityOf() === 0) return 'unseen'
    // `FadeIn` starts from nothing in the frame that is given it.
    return box.style.animationName === 'FadeIn' ? 'fading' : 'whole'
  }

  it('is seen from the frame that starts its fade, before the page hears that it has, and never whole before it', async () => {
    await prefer(true)
    const restore = laidOutAsDrawn({ r: 20 })
    const frames: string[] = []
    try {
      await render(<View />)
      act(() => {
        root!.render(
          <Reveal testID="r" appear>
            <Text>Field 1</Text>
          </Reveal>
        )
      })
      frames.push(seen())
      // Asked for after the view's own: what each frame then draws. Nothing
      // here tells of the fade's start (`animationstart`), as a page kept busy
      // does not.
      for (let frame = 0; frame < 3; frame++) {
        await act(async () => {
          await new Promise(resolve => requestAnimationFrame(resolve))
        })
        frames.push(seen())
      }
      expect(frames).deep.equals(['unseen', 'fading', 'fading', 'fading'])
      // Reanimated writes its fades when the page tells of the sheet's load.
      const fades = document.getElementById(
        'ReanimatedPredefinedWebAnimationsStyle'
      ) as HTMLStyleElement
      act(() => {
        fades.dispatchEvent(new window.Event('load'))
      })
      const fadeIn = Array.from(fades.sheet!.cssRules)
        .map(rule => rule.cssText)
        .find(text => /@keyframes FadeIn\b/.test(text))
      expect(fadeIn).match(/0% \{\s*opacity: 0;/)
      expect(outer()!.style.animationDelay).oneOf(['', '0s'])
    } finally {
      restore()
    }
  })

  it('does not stay unseen when its fade is late, or motion comes back before it starts, and leaves nothing when taken away at once', async () => {
    let reduced = true
    const heard: Array<(reduced: boolean) => void> = []
    AccessibilityInfo.isReduceMotionEnabled = async () => reduced
    AccessibilityInfo.addEventListener = ((
      _event: string,
      hear: (reduced: boolean) => void
    ) => {
      heard.push(hear)
      return { remove: () => undefined }
    }) as unknown as typeof AccessibilityInfo.addEventListener
    await render(<Reveal key="settling">{null}</Reveal>)
    await wait(0)
    const restore = laidOutAsDrawn({ r: 20 })
    // A tab in the background draws no frame until it is looked at again.
    const draw = globalThis.requestAnimationFrame
    const held: FrameRequestCallback[] = []
    const hold = (callback: FrameRequestCallback): number => held.push(callback)
    const look = async (): Promise<void> => {
      globalThis.requestAnimationFrame = draw
      await act(async () => {
        for (const callback of held.splice(0)) callback(performance.now())
      })
    }
    const come = (shown: boolean): void => {
      act(() => {
        root!.render(
          <>
            {shown && (
              <Reveal testID="r" appear>
                <Text>Field 1</Text>
              </Reveal>
            )}
          </>
        )
      })
    }
    try {
      come(false)
      globalThis.requestAnimationFrame = hold
      come(true)
      await wait(50)
      expect(seen()).equals('unseen')
      await look()
      expect(seen()).equals('fading')

      come(false)
      globalThis.requestAnimationFrame = hold
      come(true)
      reduced = false
      act(() => {
        for (const hear of heard) hear(false)
      })
      await look()
      await wait(400)
      expect(seen()).not.equals('unseen')
      expect(outer()!.style.visibility).not.equals('hidden')

      reduced = true
      act(() => {
        for (const hear of heard) hear(true)
      })
      come(false)
      globalThis.requestAnimationFrame = hold
      come(true)
      come(false)
      await look()
      await wait(20)
      expect(document.body.textContent).not.includes('Field 1')
    } finally {
      globalThis.requestAnimationFrame = draw
      restore()
    }
  })

  it('tells an item drawn first already gone that it has gone', async () => {
    await prefer(true)
    let gone = 0
    await render(
      <Reveal
        testID="r"
        shown={false}
        onGone={() => {
          gone++
        }}
      >
        <Text>Field 1</Text>
      </Reveal>
    )
    expect(outer()).equals(null)
    expect(gone).equals(1)
  })
})

describe('Reveal, leaving at once', () => {
  const SECRET = 'pat@example.test'
  let restore: () => void = () => undefined
  beforeEach(holdTime)
  afterEach(() => {
    restore()
  })

  /** What the document says in each commit, texts and typed values alike. */
  const drawnNow = (): string =>
    [
      document.body.textContent ?? '',
      ...[...document.querySelectorAll('input')].map(input => input.value)
    ].join(' ')
  function EachCommit({ seen }: { seen: string[] }): null {
    useLayoutEffect(() => {
      seen.push(drawnNow())
    })
    return null
  }

  for (const reduced of [false, true])
    it(`V1 draws nothing of its children from the commit that turns it off, with Reduce Motion ${reduced ? 'on' : 'off'}`, async () => {
      await prefer(reduced)
      restore = laidOutAsDrawn({ r: 40 })
      let gone = 0
      const seen: string[] = []
      const view = (shown: boolean): React.ReactElement => (
        <View>
          <Reveal
            testID="r"
            shown={shown}
            leavesAtOnce
            onGone={() => {
              gone++
            }}
          >
            <Text>{SECRET}</Text>
            <TextInput
              value={`typed ${SECRET}`}
              onChangeText={() => undefined}
            />
          </Reveal>
          <EachCommit seen={seen} />
        </View>
      )
      await render(view(true))
      expect(seen.at(-1)).includes(`typed ${SECRET}`)
      seen.length = 0
      await render(view(false))
      expect(seen).to.have.length(1)
      expect(seen[0]).not.includes(SECRET)
      expect(outer()).equals(null)
      expect(gone).equals(1)
      await pass(16)
      expect(drawnNow()).not.includes(SECRET)
      await pass(304)
      expect(gone).equals(1)
    })

  it('V2 leaves no copy of its children when a view that holds it is removed with Reduce Motion on', async () => {
    await prefer(true)
    restore = laidOutAsDrawn({ r: 40 })
    const view = (held: boolean, leavesAtOnce: boolean): React.ReactElement => (
      <View>
        {held && (
          <View>
            <Reveal testID="r" leavesAtOnce={leavesAtOnce}>
              <Text>{SECRET}</Text>
            </Reveal>
          </View>
        )}
      </View>
    )
    // Without it, the fade a phone's has puts what it drew back on the page.
    const web = onPhone()
    const drawn = restore
    restore = () => {
      web()
      drawn()
    }
    await render(view(true, false))
    await render(view(false, false))
    await pass(16)
    expect(document.body.textContent).includes(SECRET)
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    document.body.replaceChildren()

    await render(view(true, true))
    await render(view(false, true))
    expect(document.body.textContent).not.includes(SECRET)
    await pass(16)
    expect(document.body.textContent).not.includes(SECRET)
  })

  it('V3 comes as any other does: growing as it fades in, or fading in with Reduce Motion on', async () => {
    const view = (shown: boolean): React.ReactElement => (
      <Reveal testID="r" shown={shown} leavesAtOnce>
        <Text>Field 1</Text>
      </Reveal>
    )
    await prefer(false)
    await render(view(false))
    await render(view(true))
    expect(heightOf()).equals('0px')
    expect(opacityOf()).equals(0)
    await layOut(52)
    await pass(80)
    expect(parseFloat(heightOf())).greaterThan(0).and.lessThan(52)
    await pass(304)
    expect(heightOf()).equals('auto')
    expect(opacityOf()).equals(1)

    await prefer(true)
    await render(view(false))
    await render(view(true))
    await pass(48)
    // Reanimated's own fade, by its name in the page's stylesheet.
    expect(outer()!.style.animationName).includes('FadeIn')
    expect(heightOf()).equals('')
  })
})

describe('useLeaving', () => {
  function List({
    items,
    atOnce,
    seen
  }: {
    items: string[]
    atOnce?: boolean
    seen: (
      entries: Array<LeavingEntry<string>>,
      gone: (key: string) => void
    ) => void
  }): React.ReactElement {
    const { entries, gone } = useLeaving(items, item => item, atOnce)
    seen(entries, gone)
    return <Text>{entries.map(entry => entry.key).join(' ')}</Text>
  }

  it('keeps an item no longer given in its place, going, until it is gone, and marks what came later', async () => {
    let last: Array<LeavingEntry<string>> = []
    let drop: (key: string) => void = () => undefined
    const seen = (
      entries: Array<LeavingEntry<string>>,
      gone: (key: string) => void
    ): void => {
      last = entries
      drop = gone
    }
    const first = ['a', 'b', 'c']
    await render(<List items={first} seen={seen} />)
    expect(
      last.map(entry => [entry.key, entry.shown, entry.fresh])
    ).deep.equals([
      ['a', true, false],
      ['b', true, false],
      ['c', true, false]
    ])
    await render(<List items={['a', 'c', 'd']} seen={seen} />)
    expect(
      last.map(entry => [entry.key, entry.shown, entry.fresh])
    ).deep.equals([
      ['a', true, false],
      ['b', false, false],
      ['c', true, false],
      ['d', true, true]
    ])
    await act(async () => {
      drop('b')
    })
    expect(last.map(entry => entry.key)).deep.equals(['a', 'c', 'd'])
    // A new order is kept, and an item given again is on show.
    await render(<List items={['d', 'a']} seen={seen} />)
    expect(last.map(entry => [entry.key, entry.shown])).deep.equals([
      ['d', true],
      ['a', true],
      ['c', false]
    ])
    await render(<List items={['c', 'd', 'a']} seen={seen} />)
    expect(last.map(entry => [entry.key, entry.shown])).deep.equals([
      ['c', true],
      ['d', true],
      ['a', true]
    ])
  })

  it('has the items of a drop stand at once, with none going', async () => {
    let last: Array<LeavingEntry<string>> = []
    const seen = (entries: Array<LeavingEntry<string>>): void => {
      last = entries
    }
    await render(<List items={['a', 'b', 'c']} seen={seen} />)
    await render(<List items={['a', 'c']} seen={seen} />)
    await render(<List items={['d', 'c']} atOnce seen={seen} />)
    expect(
      last.map(entry => [entry.key, entry.shown, entry.fresh])
    ).deep.equals([
      ['d', true, false],
      ['c', true, false]
    ])
  })
})

describe('Reveal out of sight', () => {
  const kinds: Record<string, RevealProps> = {
    'one that is still': { still: true },
    'one that moves': {},
    'one with resizes': { resizes: true },
    'a brisk one': { brisk: true },
    'a brisk one with resizes': { brisk: true, resizes: true }
  }
  /** Reanimated's copies of what it is fading out. */
  const copies = (): number =>
    [...document.body.querySelectorAll('*')].filter(
      node => (node as { isDummy?: boolean }).isDummy === true
    ).length
  const drawn = (
    props: RevealProps,
    lines: number,
    rest = true
  ): React.ReactElement => (
    <RevealAtRest.Provider value={rest}>
      <View>
        <Reveal {...props} testID="r">
          <Text>{'Line '.repeat(lines)}</Text>
        </Reveal>
      </View>
    </RevealAtRest.Provider>
  )
  const still = (): void => {
    const { style } = outer()!
    expect(style.animationName).equals('')
    expect(['', '1']).includes(style.opacity)
  }
  for (const os of ['web', 'ios'] as const)
    for (const [name, props] of Object.entries(kinds))
      it(`${name} comes, changes and goes in one render: ${os}`, async () => {
        const before = Object.getOwnPropertyDescriptor(Platform, 'OS')!
        Object.defineProperty(Platform, 'OS', { ...before, value: os })
        try {
          await prefer(false)
          let gone = 0
          const given = {
            ...props,
            onGone: () => {
              gone += 1
            }
          }
          await render(drawn({ ...given, shown: false }, 1))
          expect(outer()).equals(null)
          await render(drawn({ ...given, shown: true }, 1))
          still()
          await layOut(20)
          await render(drawn({ ...given, shown: true }, 3))
          await layOut(60)
          still()
          const at = outer()!.style.height
          await wait(60)
          expect(outer()!.style.height, 'no height between').equals(at)
          await render(drawn({ ...given, shown: false }, 3))
          expect(outer()).equals(null)
          expect(copies()).equals(0)
          expect(gone).equals(2)
        } finally {
          Object.defineProperty(Platform, 'OS', before)
        }
      })

  it('plays nothing for one unmounted in the render that ends it', async () => {
    await prefer(false)
    await render(drawn({ still: true }, 1))
    await render(
      <RevealAtRest.Provider value={false}>
        <View />
      </RevealAtRest.Provider>
    )
    expect(outer()).equals(null)
    expect(copies()).equals(0)
  })
})

describe('useMovedTransition', function () {
  onSteadyClock()
  function Moved({
    arrangement,
    seen,
    onWeb
  }: {
    arrangement: string
    seen: (moved: BaseAnimationBuilder | undefined) => void
    onWeb?: BaseAnimationBuilder
  }): React.ReactElement {
    seen(useMovedTransition(arrangement, onWeb))
    return <Text>{arrangement}</Text>
  }

  it('gives a view moved by what came or went none while moving, and on the web a cross-fade only as it moves with Reduce Motion on', async () => {
    const seen: Array<BaseAnimationBuilder | undefined> = []
    const record = (moved: BaseAnimationBuilder | undefined): void => {
      seen.push(moved)
    }
    await prefer(false)
    await render(<Moved arrangement="a" seen={record} />)
    await render(<Moved arrangement="b" seen={record} />)
    expect(seen.every(moved => moved == null)).equals(true)
    await prefer(true)
    seen.length = 0
    await render(<Moved arrangement="a" seen={record} />)
    await wait(0)
    seen.length = 0
    await render(<Moved arrangement="b" seen={record} />)
    expect(seen.at(-1)).not.equals(undefined)
    seen.length = 0
    await render(<Moved arrangement="b" seen={record} />)
    expect(seen.at(-1)).equals(undefined)
  })

  it('on the phones, fades a moved view out where it was before it moves, whatever the system’s setting', async () => {
    await prefer(true)
    const web = onPhone()
    try {
      let given: BaseAnimationBuilder | undefined
      await render(
        <Moved
          arrangement="a"
          seen={moved => {
            given = moved
          }}
        />
      )
      const { initialValues, animations } = (
        given as unknown as {
          build: () => (values: Record<string, number>) => {
            initialValues: Record<string, number>
            animations: Record<string, { reduceMotion?: boolean }>
          }
        }
      ).build()({
        currentOriginX: 1,
        currentOriginY: 2,
        currentWidth: 3,
        currentHeight: 4,
        targetOriginX: 5,
        targetOriginY: 6,
        targetWidth: 7,
        targetHeight: 8
      })
      expect(initialValues).deep.equals({
        opacity: 1,
        originX: 1,
        originY: 2,
        width: 3,
        height: 4
      })
      // One left to the system would skip its wait, or its fade.
      for (const name of ['opacity', 'originX', 'originY', 'width', 'height'])
        expect(animations[name].reduceMotion, name).equals(false)
    } finally {
      web()
    }
  })

  it('gives a view moved again while it cross-fades no second one, and one once that is over', async () => {
    const seen: Array<BaseAnimationBuilder | undefined> = []
    const record = (moved: BaseAnimationBuilder | undefined): void => {
      seen.push(moved)
    }
    // Whatever the day's clock says, stopped here.
    const clock = Date.now
    const stopped = clock()
    Date.now = () => stopped
    try {
      await prefer(true)
      await render(<Moved arrangement="a" seen={record} />)
      await wait(0)
      await render(<Moved arrangement="b" seen={record} />)
      expect(seen.at(-1)).not.equals(undefined)
      await wait(100)
      await render(<Moved arrangement="c" seen={record} />)
      expect(seen.at(-1)).equals(undefined)
      await wait(420)
      await render(<Moved arrangement="d" seen={record} />)
      expect(seen.at(-1)).not.equals(undefined)
    } finally {
      Date.now = clock
    }
  })

  it(
    'takes a shorter cross-fade as over once that one is',
    steadily(async () => {
      const short = FadingTransition.duration(160)
      const seen: Array<BaseAnimationBuilder | undefined> = []
      const draw = async (arrangement: string): Promise<void> => {
        await render(
          <Moved
            arrangement={arrangement}
            onWeb={short}
            seen={moved => {
              seen.push(moved)
            }}
          />
        )
      }
      await prefer(true)
      await draw('a')
      await draw('b')
      expect(seen.at(-1)).equals(short)
      await wait(100)
      await draw('c')
      expect(seen.at(-1)).equals(undefined)
      await wait(90)
      await draw('d')
      expect(seen.at(-1)).equals(short)
    })
  )
})

describe('useMovedTransitions', () => {
  type Moves = Record<'teams' | 'leagues', BaseAnimationBuilder | undefined>
  function Lists({
    teams,
    leagues,
    seen
  }: {
    teams: string
    leagues: string
    seen: (moves: Moves) => void
  }): React.ReactElement {
    seen(useMovedTransitions({ teams, leagues }))
    return <Text>{teams + leagues}</Text>
  }

  it('gives a list’s rows a move only as their own list changes, not as one above them does', async () => {
    let last: Moves | undefined
    const record = (moves: Moves): void => {
      last = moves
    }
    await prefer(true)
    await render(<Lists teams="a" leagues="x" seen={record} />)
    await wait(0)
    await render(<Lists teams="a,b" leagues="x" seen={record} />)
    expect(last?.teams, 'the list that grew').not.equals(undefined)
    expect(last?.leagues, 'the one its section carries').equals(undefined)
    await render(<Lists teams="a,b" leagues="x,y" seen={record} />)
    expect(last?.teams).equals(undefined)
    expect(last?.leagues).not.equals(undefined)
  })
})

describe('useReorderedRows', () => {
  /**
   * A list as its screens draw it: through `useLeaving`, which sets state in
   * the render that is given a new order, so React runs that render twice.
   */
  function Reordered({
    order,
    drops,
    seen
  }: {
    order: string
    /** This order comes of the reader's own drop. */
    drops: boolean
    seen: (moved: BaseAnimationBuilder | undefined, rows: string) => void
  }): React.ReactElement {
    const dropped = useRef(false)
    const [given, setGiven] = useState(order)
    if (given !== order) {
      // As a drop's handler turns it on, before the render it makes.
      if (drops) dropped.current = true
      setGiven(order)
    }
    const items = useMemo(() => order.split(' '), [order])
    const rows = useLeaving(items, item => item)
    const moved = useReorderedRows(rows.entries, dropped)
    // What was committed, not each pass of the render.
    useLayoutEffect(() => {
      seen(moved.layout, moved.rows.map(row => row.key).join(' '))
    })
    return <Text>{order}</Text>
  }

  it('slides rows put back in order, in that render only, and gives a drop none', async () => {
    const seen: Array<BaseAnimationBuilder | undefined> = []
    const record = (moved: BaseAnimationBuilder | undefined): void => {
      seen.push(moved)
    }
    /** What the commits of one order gave, the first given if any was. */
    const given = async (
      order: string,
      drops = false
    ): Promise<BaseAnimationBuilder | undefined> => {
      seen.length = 0
      await render(<Reordered order={order} drops={drops} seen={record} />)
      return seen.find(moved => moved != null)
    }
    await prefer(false)
    expect(await given('a b')).equals(undefined)
    await wait(0)
    // The reader's own drop lands in its gap.
    expect(await given('b a', true)).equals(undefined)
    // Cancel puts the rows back: they slide, in that render only.
    const slide = await given('a b')
    expect(slide).not.equals(undefined)
    expect(await given('a b')).equals(undefined)
    // A row that joins or leaves moves none of the others.
    expect(await given('a c b')).equals(undefined)
    expect(await given('a b')).equals(undefined)
    // With Reduce Motion they cross-fade instead.
    await prefer(true)
    expect(await given('a b')).equals(undefined)
    await wait(0)
    const fade = await given('b a')
    expect(fade).not.equals(undefined)
    expect(fade).not.equals(slide)
  })

  describe('on Android', () => {
    let restore: () => void
    /** Each commit: the rows as drawn, and whether they were given a slide. */
    let drawn: Array<[string, boolean]>
    const show = async (order: string, drops = false): Promise<void> => {
      await render(
        <Reordered
          order={order}
          drops={drops}
          seen={(moved, rows) => {
            drawn.push([rows, moved != null])
          }}
        />
      )
    }

    beforeEach(() => {
      restore = onPhone('android')
      drawn = []
    })
    afterEach(() => {
      restore()
    })

    it('gives the slide a frame before the rows change places', async () => {
      await prefer(false)
      holdTime()
      await show('a b c')
      drawn = []
      await show('c a b')
      expect(drawn).deep.equals([['a b c', true]])
      await pass(20)
      expect(drawn).deep.equals([
        ['a b c', true],
        ['c a b', true]
      ])
      // The next move is told of its slide anew.
      drawn = []
      await show('a b c')
      await pass(20)
      expect(drawn).deep.equals([
        ['c a b', true],
        ['a b c', true]
      ])
      drawn = []
      await show('a b c')
      expect(drawn).deep.equals([['a b c', false]])
    })

    it('never slides a row back past where it stood, however early its first frame', async () => {
      await prefer(false)
      holdTime()
      let slide: BaseAnimationBuilder | undefined
      const seen = (moved: BaseAnimationBuilder | undefined): void => {
        slide = moved
      }
      await render(<Reordered order="a b" drops={false} seen={seen} />)
      await render(<Reordered order="b a" drops={false} seen={seen} />)
      const { easingV: ease } = slide as unknown as {
        easingV: (progress: number) => number
      }
      expect(ease(-0.08)).equals(0)
      expect(ease(0.5)).within(0.5, 1)
      expect(ease(1.1)).closeTo(1, 1e-12)
    })

    it('draws a drop, and a row that joins, where they go at once', async () => {
      await prefer(false)
      holdTime()
      await show('a b')
      drawn = []
      await show('b a', true)
      await show('b c a')
      await pass(20)
      expect(drawn).deep.equals([
        ['b a', false],
        ['b c a', false]
      ])
    })

    it('keeps a row that joins with the move in its place while the others wait', async () => {
      await prefer(false)
      holdTime()
      await show('a b')
      drawn = []
      await show('b n a')
      await pass(20)
      expect(drawn).deep.equals([
        ['a n b', true],
        ['b n a', true]
      ])
    })

    it('goes to the newest order when another comes while it waits', async () => {
      await prefer(false)
      holdTime()
      await show('a b c')
      drawn = []
      await show('b a c')
      await show('c b a')
      await pass(20)
      expect(drawn).deep.equals([
        ['a b c', true],
        ['a b c', true],
        ['c b a', true]
      ])
    })

    it('cross-fades at once with Reduce Motion, and waits for nothing once gone', async () => {
      await prefer(true)
      holdTime()
      await show('a b')
      drawn = []
      await show('b a')
      await pass(20)
      expect(drawn).deep.equals([['b a', true]])
      await prefer(false)
      await show('b a')
      drawn = []
      await show('a b')
      await render(<Text>elsewhere</Text>)
      await pass(20)
      expect(drawn).deep.equals([['b a', true]])
    })
  })
})

describe('FieldRowsCard', () => {
  it('brings a row in a short step a frame, though the page is held up midway', async () => {
    await prefer(false)
    const view = (ids: string[]): React.ReactElement => (
      <FieldRowsCard
        fields={ids.map(id => ({ id }))}
        row={({ id }) => <Text>{id}</Text>}
      />
    )
    await render(view(['Field 1']))
    // Its frames come only as the test draws them, so the machine cannot hold
    // the page up more than the test does.
    holdTime()
    await render(view(['Field 1', 'Field 2']))
    const words = Array.from(host.querySelectorAll<HTMLElement>('*')).find(
      node => node.childElementCount === 0 && node.textContent === 'Field 2'
    )!
    const inner = words.parentElement as HTMLElement & {
      __reactLayoutHandler: (event: unknown) => void
    }
    const row = inner.parentElement!
    await act(async () => {
      inner.__reactLayoutHandler({
        nativeEvent: { layout: { x: 0, y: 0, width: 300, height: 80 } }
      })
    })
    // Past the first few steps, which every ease takes short.
    await passFrames(5)
    const before = parseFloat(row.style.height)
    expect(before).within(1, 72)
    holdUp(200)
    await passFrames(1)
    expect(row.style.height).not.equals('auto')
    expect(parseFloat(row.style.height)).within(before, before + 24)
    expect(Number(row.style.opacity)).lessThan(0.95)
    await passFrames(32)
    expect(row.style.height).equals('auto')
  })
})

describe('withPacedTiming', () => {
  it('plays a short step a frame however late the frame, so that a page held up shows the ease and not its end', () => {
    let ended: boolean | undefined
    const ease = withPacedTiming(
      1,
      {
        duration: 100,
        easing: progress => progress,
        reduceMotion: ReduceMotion.Never
      },
      finished => {
        ended = finished
      }
    ) as unknown as AnimationObject<number>
    ease.onStart(ease, 0, 1000, undefined)
    const drawn = [1010, 1500, 2000, 2500, 3000, 3500].map(now => {
      const done = ease.onFrame(ease, now)
      return [Math.round(ease.current! * 100), done]
    })
    expect(drawn).deep.equals([
      [10, false],
      [34, false],
      [58, false],
      [82, false],
      [100, true],
      [100, true]
    ])
    ease.callback?.(true)
    expect(ended).equals(true)
  })

  it('starts shorter still where it is steep at its start, and counts no frame drawn again at the same time', () => {
    const ease = withGentleTiming(1, {
      duration: 100,
      easing: progress => progress,
      reduceMotion: ReduceMotion.Never
    }) as unknown as AnimationObject<number>
    ease.onStart(ease, 0, 1000, undefined)
    const drawn = [1000, 1250, 1250, 1500, 1750, 2000, 2250, 2500, 2750].map(
      now => {
        const done = ease.onFrame(ease, now)
        return [Math.round(ease.current! * 100), done]
      }
    )
    expect(drawn).deep.equals([
      [0, false],
      [5, false],
      [5, false],
      [15, false],
      [32, false],
      [49, false],
      [66, false],
      [90, false],
      [100, true]
    ])
  })
})

describe('Reveal, with glass in it', function () {
  onSteadyClock()
  let restore: () => void = () => undefined
  afterEach(() => {
    restore()
    restore = () => undefined
  })

  /** Runs as on `phone`, its children laid out 40 tall as they are drawn. */
  function drawnOn(phone: 'ios' | 'android' | 'web'): void {
    const drawn = laidOutAsDrawn({ r: 40 })
    const web = phone === 'web' ? undefined : onPhone(phone)
    restore = () => {
      web?.()
      drawn()
    }
  }

  for (const phone of ['ios', 'android', 'web'] as const) {
    const stands = phone === 'ios'

    it(`still, on ${phone}, ${stands ? 'stands at once' : 'fades in'}`, async () => {
      await prefer(false)
      drawnOn(phone)
      await render(
        <Reveal testID="r" still appear glass>
          <Text>All teams</Text>
        </Reveal>
      )
      const { entering } = motionAbove(outer()!.firstElementChild!).props
      expect(entering == null).equals(stands)
    })

    it(`with Reduce Motion on, on ${phone}, ${stands ? 'stands at once' : 'fades in'} each time it comes`, async () => {
      await prefer(true)
      drawnOn(phone)
      const view = (shown: boolean): React.ReactElement => (
        <Reveal testID="r" shown={shown} glass>
          <Text>Option 1</Text>
        </Reveal>
      )
      await render(view(false))
      for (const time of ['first', 'second']) {
        await render(view(true))
        const { entering } = motionAbove(outer()!.firstElementChild!).props
        expect(entering == null, `the ${time} time`).equals(stands)
        await render(view(false))
      }
    })

    it(`growing, on ${phone}, ${stands ? 'is never transparent' : 'fades in'} from its first draw, each time it comes, and fades out`, async () => {
      await prefer(false)
      drawnOn(phone)
      const seen: Array<{ height: string; opacity: number }> = []
      const read = (height: string, opacity: number): void => {
        seen.push({ height, opacity })
      }
      const view = (shown: boolean): React.ReactElement => (
        <Reveal testID="r" shown={shown} glass>
          <AsDrawn read={read} />
        </Reveal>
      )
      await render(view(false))
      for (const time of ['first', 'second']) {
        seen.length = 0
        await render(view(true))
        expect(seen[0].opacity, `the ${time} time`).equals(stands ? 1 : 0)
        // It takes its room from nothing all the same.
        expect(parseFloat(heightOf()), `the ${time} time`).lessThan(20)
        expect(opacityOf() === 1).equals(stands)
        await wait(60)
        expect(parseFloat(heightOf()), `the ${time} time`).within(0.01, 39.99)
        if (stands) expect(opacityOf(), `the ${time} time`).equals(1)
        else expect(opacityOf(), `the ${time} time`).within(0.01, 0.99)
        await wait(400)
        expect(heightOf()).equals('auto')
        expect(opacityOf()).equals(1)
        await render(view(false))
        await wait(80)
        expect(opacityOf()).within(0.01, 0.99)
        await wait(400)
        expect(outer()).equals(null)
      }
    })
  }
})
