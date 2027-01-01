import { expect } from 'chai'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AccessibilityInfo } from 'react-native'

import { EXIT_MS } from '../app/components/stateMotion'
import { ThemeProvider } from '../app/theme/ThemeContext'
import { chooseSchedule } from './eventScheduleDom'

/** The DOM steps the game form and team selector suites share. */
let root: Root | undefined

export async function mount(element: React.ReactElement): Promise<void> {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(<ThemeProvider>{element}</ThemeProvider>)
  })
  await settle()
}

/** Draws `element` where the last `mount` drew, or mounts it if nothing is. */
export async function redraw(element: React.ReactElement): Promise<void> {
  if (root == null) {
    await mount(element)
    return
  }
  await act(async () => {
    root!.render(<ThemeProvider>{element}</ThemeProvider>)
  })
}

export async function unmount(): Promise<void> {
  await act(async () => root?.unmount())
  root = undefined
  document.body.replaceChildren()
}

export async function settle(milliseconds = 280): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, milliseconds))
  })
}

/**
 * jsdom plays no animation, so none ends: a dialog that is closing (it takes
 * no presses while it fades or slides out), and Reanimated's copy of a view
 * that fades out, are told theirs has, and go.
 */
export async function endLeavingDialogs(): Promise<void> {
  await act(async () => {
    // Each dialog is drawn in a place of its own at the end of the body.
    for (const node of document.querySelectorAll('body > div > div')) {
      const style = getComputedStyle(node)
      if (style.animationDuration === '250ms' && style.pointerEvents === 'none')
        // React listens by the prefixed name where, as in jsdom, the window
        // has no `AnimationEvent`.
        for (const name of ['animationend', 'webkitAnimationEnd'])
          node.dispatchEvent(new window.Event(name, { bubbles: true }))
    }
    for (const node of document.querySelectorAll<
      HTMLElement & { isDummy?: boolean }
    >('div'))
      // jsdom has no such handler of its own to call.
      if (node.isDummy === true)
        node.onanimationend?.(
          new window.Event('animationend') as AnimationEvent
        )
  })
}

/** jsdom lays nothing out: tells every view that asks that it is `height` tall and `width` wide. */
export async function layOutAll(height = 40, width = 300): Promise<void> {
  await act(async () => {
    for (const node of document.body.querySelectorAll('div')) {
      const handler = (
        node as HTMLElement & {
          __reactLayoutHandler?: (event: unknown) => void
        }
      ).__reactLayoutHandler
      handler?.({ nativeEvent: { layout: { x: 0, y: 0, width, height } } })
    }
  })
}

/**
 * jsdom plays no animation: tells every modal on the page that the one it
 * is in has ended, so one that was closing is taken away.
 */
export async function finishModals(): Promise<void> {
  await act(async () => {
    // React listens for whichever name jsdom's styles suggest.
    for (const name of ['animationend', 'webkitAnimationEnd'])
      for (const node of document.querySelectorAll('body > div > div'))
        node.dispatchEvent(new window.Event(name, { bubbles: true }))
  })
}

/**
 * Answers Reduce Motion with `reduced` (the test page's own answer is on)
 * until the function returned puts that answer back.
 */
export function preferMotion(reduced: boolean): () => void {
  const query = AccessibilityInfo.isReduceMotionEnabled
  const subscribe = AccessibilityInfo.addEventListener
  AccessibilityInfo.isReduceMotionEnabled = async () => reduced
  AccessibilityInfo.addEventListener = () => ({ remove: () => undefined })
  return () => {
    AccessibilityInfo.isReduceMotionEnabled = query
    AccessibilityInfo.addEventListener = subscribe
  }
}

/**
 * Lets what is closing go: a sheet or dialog that times its own way out has
 * the time it takes, and one its modal moves is told of its end by hand, as
 * jsdom runs no CSS animation.
 */
export async function animationsEnd(): Promise<void> {
  await act(async () => {
    for (const node of document.body.querySelectorAll('div'))
      for (const name of ['animationend', 'webkitAnimationEnd'])
        node.dispatchEvent(new window.Event(name, { bubbles: true }))
  })
  await settle(EXIT_MS + 120)
}

/**
 * Reanimated draws a view on its way out in its `offsetParent`, which jsdom
 * has none of: gives every view its parent, until the function returned puts
 * jsdom's own answer back.
 */
export function drawExits(): () => void {
  const proto = window.HTMLElement.prototype
  const own = Object.getOwnPropertyDescriptor(proto, 'offsetParent')!
  Object.defineProperty(proto, 'offsetParent', {
    configurable: true,
    get(this: HTMLElement) {
      return this.parentElement
    }
  })
  return () => {
    Object.defineProperty(proto, 'offsetParent', own)
  }
}

export function buttons(): HTMLElement[] {
  return [
    ...document.querySelectorAll<HTMLElement>(
      '[role="button"], [role="radio"], [role="switch"]'
    )
  ]
}

/** By its label, or a row whose label is this title and then its subtitle. */
export function find(label: string): HTMLElement | undefined {
  const named = (node: HTMLElement): string =>
    node.getAttribute('aria-label') ?? node.textContent ?? ''
  return (
    buttons().find(node => named(node) === label) ??
    buttons().find(node => named(node).startsWith(label + ', '))
  )
}

export async function press(label: string): Promise<void> {
  const button = find(label)
  expect(button, label).not.equals(undefined)
  await act(async () => {
    button!.click()
  })
  await settle(0)
}

export async function fill(label: string, value: string): Promise<void> {
  if (
    [
      'Date',
      'End date',
      'Time',
      'Start time',
      'End time',
      'Time zone'
    ].includes(label)
  ) {
    await chooseSchedule(label, value)
    return
  }
  const input = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    `input[aria-label="${label}"], textarea[aria-label="${label}"]`
  )
  expect(input, label).not.equals(null)
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      input!.tagName === 'TEXTAREA'
        ? window.HTMLTextAreaElement.prototype
        : window.HTMLInputElement.prototype,
      'value'
    )!.set!.call(input, value)
    input!.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
}

/** Whether something that says `words` is drawn on its way out: hidden from assistive tech. */
export function goingOut(words: string): boolean {
  return [...document.querySelectorAll('[aria-hidden="true"]')].some(node =>
    [node, ...node.querySelectorAll('*')].some(
      each =>
        (each.textContent ?? '').includes(words) ||
        (each.getAttribute('aria-label') ?? '').includes(words)
    )
  )
}

export function text(): string {
  return document.body.textContent ?? ''
}

/** The row text reading exactly `label`. */
export function rowLeaf(label: string): HTMLElement {
  const leaf = [
    ...document.querySelectorAll<HTMLElement>(
      '[data-testid="relationship-action-row"] *'
    )
  ].find(node => node.children.length === 0 && node.textContent === label)
  if (leaf == null) throw new Error(`No row text "${label}"`)
  return leaf
}

/** The colour of the row text reading exactly `label`. */
export function rowTextColor(label: string): string {
  return getComputedStyle(rowLeaf(label)).color
}
