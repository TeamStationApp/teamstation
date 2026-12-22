import { expect } from 'chai'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AccessibilityInfo, Platform } from 'react-native'

import { useMotionPreference } from '../app/components/useMotionPreference'
import { ThemeProvider } from '../app/theme/ThemeContext'
import { installFrameClock } from './frameClock'

/**
 * What the Tess component tests share: a themed render into the document,
 * and a clock for the long timers that a test steps through by hand.
 */
let root: Root | undefined

export async function render(
  element: React.ReactElement
): Promise<HTMLElement> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(<ThemeProvider>{element}</ThemeProvider>)
  })
  return host
}

export async function rerender(element: React.ReactElement): Promise<void> {
  await act(async () => {
    root!.render(<ThemeProvider>{element}</ThemeProvider>)
  })
}

export async function unmount(): Promise<void> {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
}

export function byLabel(label: string): HTMLElement {
  const found = document.body.querySelector<HTMLElement>(
    `[aria-label="${label}"]`
  )
  if (found == null) throw new Error(`Nothing labelled ${label}`)
  return found
}

export function byTestId(id: string): HTMLElement | null {
  return document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`)
}

export async function click(node: HTMLElement): Promise<void> {
  await act(async () => {
    node.click()
  })
}

/** Lets pending promises and the renders they cause finish. */
export async function settle(): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0))
  })
}

export interface ManualClock {
  /** Moves time on, running every long timer that falls due. */
  advance: (ms: number) => Promise<void>
  /** Long timers waiting to run. */
  pending: () => number[]
  restore: () => void
}

/**
 * Takes over timers of at least `fromMs`, leaving the short ones React and
 * react-native-web use to the real clock: a press starts 50 ms after the
 * pointer goes down, and the long-press timer runs at 500. With `intervals`,
 * it takes over repeating timers of at least `fromMs` as well.
 */
export function manualClock(
  fromMs = 600,
  options: { intervals?: boolean } = {}
): ManualClock {
  const realSet = globalThis.setTimeout
  const realClear = globalThis.clearTimeout
  const realSetInterval = globalThis.setInterval
  const realClearInterval = globalThis.clearInterval
  let now = 0
  let next = 1
  const timers = new Map<
    number,
    { at: number; run: () => void; every?: number }
  >()
  globalThis.setTimeout = ((run: () => void, ms = 0, ...args: unknown[]) => {
    if (ms < fromMs) return realSet(run, ms, ...args)
    const id = next++
    timers.set(id, { at: now + ms, run })
    return id as unknown as ReturnType<typeof setTimeout>
  }) as typeof setTimeout
  globalThis.clearTimeout = ((id: ReturnType<typeof setTimeout>) => {
    if (typeof id === 'number' && timers.delete(id)) return
    realClear(id)
  }) as typeof clearTimeout
  if (options.intervals === true) {
    globalThis.setInterval = ((run: () => void, ms = 0, ...args: unknown[]) => {
      if (ms < fromMs) return realSetInterval(run, ms, ...args)
      const id = next++
      timers.set(id, { at: now + ms, run, every: ms })
      return id as unknown as ReturnType<typeof setInterval>
    }) as typeof setInterval
    globalThis.clearInterval = ((id: ReturnType<typeof setInterval>) => {
      if (typeof id === 'number' && timers.delete(id)) return
      realClearInterval(id)
    }) as typeof clearInterval
  }
  return {
    advance: async ms => {
      const until = now + ms
      for (;;) {
        const due = [...timers.entries()]
          .filter(([, timer]) => timer.at <= until)
          .sort((a, b) => a[1].at - b[1].at)[0]
        if (due == null) break
        const [id, timer] = due
        timers.delete(id)
        now = timer.at
        // An interval is due again a period on, unless its run clears it.
        if (timer.every != null)
          timers.set(id, { ...timer, at: timer.at + timer.every })
        await act(async () => {
          timer.run()
        })
      }
      now = until
    },
    pending: () => [...timers.values()].map(timer => timer.at - now),
    restore: () => {
      globalThis.setTimeout = realSet
      globalThis.clearTimeout = realClear
      globalThis.setInterval = realSetInterval
      globalThis.clearInterval = realClearInterval
    }
  }
}

/**
 * The window's size as React Native reads it in a browser, until `restore`:
 * the document's client box, and a resize to tell the listeners.
 */
export async function windowSize(
  width: number,
  height = 900
): Promise<{ restore: () => Promise<void> }> {
  const html = document.documentElement
  const saved = ['clientWidth', 'clientHeight'].map(
    key => [key, Object.getOwnPropertyDescriptor(html, key)] as const
  )
  Object.defineProperty(html, 'clientWidth', {
    configurable: true,
    value: width
  })
  Object.defineProperty(html, 'clientHeight', {
    configurable: true,
    value: height
  })
  await act(async () => {
    window.dispatchEvent(new window.Event('resize'))
  })
  return {
    restore: async () => {
      // The document's own box lives on the prototype: taking the
      // instance's property away shows it again.
      for (const [key, descriptor] of saved)
        if (descriptor == null) Reflect.deleteProperty(html, key)
        else Object.defineProperty(html, key, descriptor)
      await act(async () => {
        window.dispatchEvent(new window.Event('resize'))
      })
    }
  }
}

/** Where the page lays an element out, in the window. */
export interface Box {
  x: number
  y: number
  width: number
  height: number
}

/** Every element's place on a stage, but those its `layout` gives another. */
export const STAGE_BOX: Box = { x: 0, y: 0, width: 300, height: 40 }

export interface MotionStage {
  /** Runs the frames of the next `ms`, and what React draws after them. */
  advance: (ms: number) => Promise<void>
  /** Puts the page's own frames, layout and settings back, and empties it. */
  restore: () => void
}

/**
 * A page on which motion can be read part of the way: frames that run only as
 * the test advances them, the viewer's Reduce Motion setting as asked, and a
 * layout, which jsdom has none of, giving each element `STAGE_BOX` or the box
 * `layout` answers. A view that has gone leaves its fading copy in the page,
 * as a browser does until the fade ends; `restore` takes those too. With
 * `phone`, it moves as on a phone.
 */
export async function motionStage(
  options: {
    reduced?: boolean
    phone?: boolean
    layout?: (node: HTMLElement) => Partial<Box> | undefined
  } = {}
): Promise<MotionStage> {
  const { reduced = false, phone = false, layout } = options
  const query = AccessibilityInfo.isReduceMotionEnabled
  const subscribe = AccessibilityInfo.addEventListener
  AccessibilityInfo.isReduceMotionEnabled = async () => reduced
  AccessibilityInfo.addEventListener = () => ({ remove: () => undefined })
  // The last answer is remembered: a view drawn after this starts from it.
  await render(<HearsMotion />)
  await settle()
  await unmount()

  const boxOf = (node: HTMLElement): Box => ({
    ...STAGE_BOX,
    ...layout?.(node)
  })
  const proto = window.HTMLElement.prototype
  const own = [
    'offsetParent',
    'offsetWidth',
    'offsetHeight',
    'getBoundingClientRect'
  ].map(key => [key, Object.getOwnPropertyDescriptor(proto, key)] as const)
  const read = (key: string, get: (this: HTMLElement) => unknown): void => {
    Object.defineProperty(proto, key, { configurable: true, get })
  }
  read('offsetParent', () => document.body)
  read('offsetWidth', function () {
    return boxOf(this).width
  })
  read('offsetHeight', function () {
    return boxOf(this).height
  })
  Object.defineProperty(proto, 'getBoundingClientRect', {
    configurable: true,
    value(this: HTMLElement) {
      const { x, y, width, height } = boxOf(this)
      return new DOMRectOf(x, y, width, height)
    }
  })
  const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!
  if (phone) Object.defineProperty(Platform, 'OS', { ...os, value: 'ios' })
  const frames = installFrameClock(performance.now())
  return {
    advance: async ms => {
      await act(async () => {
        frames.advance(ms)
      })
    },
    restore: () => {
      frames.restore()
      Object.defineProperty(Platform, 'OS', os)
      for (const [key, descriptor] of own)
        if (descriptor == null) Reflect.deleteProperty(proto, key)
        else Object.defineProperty(proto, key, descriptor)
      AccessibilityInfo.isReduceMotionEnabled = query
      AccessibilityInfo.addEventListener = subscribe
      document.body.replaceChildren()
    }
  }
}

/** A box as `getBoundingClientRect` answers it. */
class DOMRectOf {
  constructor(
    readonly x: number,
    readonly y: number,
    readonly width: number,
    readonly height: number
  ) {}

  get left(): number {
    return this.x
  }

  get top(): number {
    return this.y
  }

  get right(): number {
    return this.x + this.width
  }

  get bottom(): number {
    return this.y + this.height
  }
}

function HearsMotion(): null {
  useMotionPreference()
  return null
}

/**
 * The views that each `Reveal` drawn while `run` ran laid out its children in:
 * it reads the height of that view every time it is drawn, so these are what
 * a change drew again.
 */
export async function revealsDrawn(
  run: () => Promise<void>
): Promise<HTMLElement[]> {
  const proto = window.HTMLElement.prototype
  const own = Object.getOwnPropertyDescriptor(proto, 'offsetParent')!
  const read = new Set<HTMLElement>()
  Object.defineProperty(proto, 'offsetParent', {
    configurable: true,
    get(this: HTMLElement) {
      read.add(this)
      return own.get!.call(this) as unknown
    }
  })
  try {
    await run()
  } finally {
    Object.defineProperty(proto, 'offsetParent', own)
  }
  return [...read]
}

/** The box a `Reveal` eases, around the view drawn straight inside it. */
export function revealOf(node: Element | null): HTMLElement {
  const box = node?.parentElement?.parentElement
  if (box == null) throw new Error('Nothing drawn there')
  return box
}

/** A box's height and opacity as drawn now: no height stands for its own. */
export function drawnAt(box: HTMLElement): {
  height: number | undefined
  opacity: number
} {
  const height = parseFloat(box.style.height)
  return {
    height: Number.isNaN(height) ? undefined : height,
    opacity: box.style.opacity === '' ? 1 : Number(box.style.opacity)
  }
}

/** Checks that a `Reveal`'s box is drawn between nothing and its place. */
export function partWay(box: HTMLElement): void {
  const { height, opacity } = drawnAt(box)
  expect(height).greaterThan(0).and.lessThan(STAGE_BOX.height)
  expect(opacity).greaterThan(0).and.lessThan(1)
}

/** Checks that a `Reveal`'s box stands, as tall as what is in it. */
export function stands(box: HTMLElement): void {
  expect(drawnAt(box)).deep.equals({ height: undefined, opacity: 1 })
}

/** Every element of a test id, leaving ones and their fading copies too. */
export function allByTestId(id: string): HTMLElement[] {
  return [
    ...document.body.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)
  ]
}

/** Ends the fades and slides of React Native's `Modal`, as a browser does. */
export async function endModalMotion(): Promise<void> {
  await act(async () => {
    for (const node of document.body.querySelectorAll('*'))
      for (const name of ['animationend', 'webkitAnimationEnd'])
        node.dispatchEvent(new window.Event(name, { bubbles: true }))
  })
}

/**
 * How a view is fading where it stands, by the fade its nearest box plays: in
 * (160 ms, from the first frame after it is drawn), out (120 ms, in the copy
 * left as it goes), or not at all.
 */
export function fadeOf(node: Element): 'in' | 'out' | undefined {
  for (
    let at: HTMLElement | null = node.parentElement;
    at != null;
    at = at.parentElement
  ) {
    if (at.style.animationDuration === '0.16s') return 'in'
    if (at.style.animationDuration === '0.12s') return 'out'
  }
}
