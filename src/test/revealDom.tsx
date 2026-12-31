import { expect } from 'chai'
import { Platform } from 'react-native'

import { standing } from './fadingCopy'
import { propsOf } from './fiberProps'
import {
  endLeavingDialogs,
  preferMotion,
  press,
  settle,
  unmount
} from './gameFormDom'

/** jsdom's own `offsetParent`, `offsetHeight` and `getBoundingClientRect`. */
const proto = (): HTMLElement => window.HTMLElement.prototype

/**
 * Has the page lay out every view as tall as `heightOf` says, in the commit
 * that draws it, as a browser does and as React Native does on the phones;
 * jsdom lays out nothing. The function returned puts jsdom's own back.
 */
export function layOutEach(
  heightOf: (node: HTMLElement) => number
): () => void {
  const parent = Object.getOwnPropertyDescriptor(proto(), 'offsetParent')!
  const height = Object.getOwnPropertyDescriptor(proto(), 'offsetHeight')!
  Object.defineProperty(proto(), 'offsetParent', {
    configurable: true,
    get: () => document.body
  })
  Object.defineProperty(proto(), 'offsetHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return heightOf(this)
    }
  })
  Object.defineProperty(proto(), 'getBoundingClientRect', {
    configurable: true,
    value(this: HTMLElement) {
      const size = heightOf(this)
      return {
        x: 0,
        y: 0,
        top: 0,
        left: 0,
        right: 300,
        bottom: size,
        width: 300,
        height: size
      }
    }
  })
  return () => {
    Object.defineProperty(proto(), 'offsetParent', parent)
    Object.defineProperty(proto(), 'offsetHeight', height)
    Reflect.deleteProperty(proto(), 'getBoundingClientRect')
  }
}

/**
 * For `layOutEach`: a view as tall as its style has it, or else as what is in
 * it needs, side by side in a row and one under another anywhere else.
 */
export function stackedHeight(node: Element): number {
  const style = getComputedStyle(node)
  const px = (value: string): number => {
    const given = Number.parseFloat(value)
    return Number.isNaN(given) ? 0 : given
  }
  const own = Number.parseFloat(style.height)
  if (!Number.isNaN(own)) return own
  const parts = [...node.children].flatMap(child => {
    const { position, marginTop, marginBottom } = getComputedStyle(child)
    return position === 'absolute'
      ? []
      : [stackedHeight(child) + px(marginTop) + px(marginBottom)]
  })
  const inside =
    style.flexDirection === 'row'
      ? Math.max(0, ...parts)
      : parts.reduce((sum, part) => sum + part, 0) +
        px(style.gap) * Math.max(0, parts.length - 1)
  return Math.max(
    px(style.minHeight),
    inside + px(style.paddingTop) + px(style.paddingBottom)
  )
}

/** The height a header that `easesHeight` is held at by its strut now, in px. */
export const strutHeight = (header: Element): number =>
  stackedHeight(header.querySelector('[data-testid="section-header-strut"]')!)

/** Has the app run as on a phone; the function returned puts the web back. */
export function onPhone(): () => void {
  const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!
  Object.defineProperty(Platform, 'OS', { ...os, value: 'ios' })
  return () => {
    Object.defineProperty(Platform, 'OS', os)
  }
}

/** The box around `node` that is `parent`'s own child. */
export function boxIn(parent: Element, node: Element): HTMLElement {
  let box = node
  while (box.parentElement !== parent) {
    if (box.parentElement == null) throw new Error('Not in that parent')
    box = box.parentElement
  }
  return box as HTMLElement
}

/** Whether a dialog drawn by `type` is up, for each one drawn, oldest first. */
export const visibleOf = (type: unknown): boolean[] =>
  propsOf<{ visible?: boolean }>(type).map(({ visible = true }) => visible)

/** The page's own stack: the outermost box a rem apart around `node`. */
export function stackAround(node: Element): HTMLElement {
  let stack: Element | undefined
  for (let box = node.parentElement; box != null; box = box.parentElement)
    if (getComputedStyle(box).gap === '16px') stack = box
  if (stack == null) throw new Error('Not in a page')
  return stack as HTMLElement
}

/**
 * Checks, with motion on, that a page's error line grows in when `refuse` has
 * a save refused with `words`, and shrinks away saying them still once
 * `accept` has one go through. `open` draws the page.
 */
export async function errorComesAndGoes(
  words: string,
  open: () => Promise<void>,
  refuse: () => Promise<void>,
  accept: () => Promise<void>
): Promise<void> {
  const undo = [preferMotion(false), layOutEach(() => 60)]
  try {
    await unmount()
    // What the page fades out as it goes, should Reduce Motion be on.
    await endLeavingDialogs()
    await open()
    await refuse()
    const alert = document.querySelector('[role="alert"]')!
    expect(alert.textContent).equals(words)
    const line = boxIn(stackAround(alert), alert)
    expect(parseFloat(line.style.height)).lessThan(60)
    await settle(400)
    expect(line.style.height).equals('auto')
    await accept()
    expect(line.getAttribute('aria-hidden')).equals('true')
    expect(line.textContent).equals(words)
    await settle(400)
    expect(line.isConnected).equals(false)
  } finally {
    for (const one of undo.reverse()) one()
  }
}

/**
 * Checks, with Reduce Motion on, that why a page could not load is not said
 * over the page that Retry then loads. `open` draws the page, whose first
 * load fails.
 */
export async function loadErrorGoesWithRetry(
  open: () => Promise<void>
): Promise<void> {
  const undo = preferMotion(true)
  const said = (): string[] =>
    [...document.querySelectorAll('[role="alert"]')]
      .filter(node => node.closest('[aria-hidden="true"]') == null)
      .map(node => node.textContent!)
      .filter(words => words !== '')
  try {
    await open()
    expect(said()).length(1)
    await press('Retry')
    await settle(20)
    // Loaded, well within the time a line that goes would stay.
    // What fades out under the page as it comes is out of reach.
    expect(
      standing('[role="button"]').filter(node => node.textContent === 'Retry')
    ).deep.equals([])
    expect(standing('[role="progressbar"]')).deep.equals([])
    expect(said()).deep.equals([])
  } finally {
    undo()
  }
}
