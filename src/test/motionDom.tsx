import { expect } from 'chai'
import { act } from 'react'
import { Platform } from 'react-native'

import { layOutAll, settle } from './gameFormDom'

/**
 * What a suite reads of the motion on a page. jsdom draws no frame of it, but
 * Reanimated names each fade on the element it plays on: a view that comes
 * has its animation in its style, and one that goes leaves a copy of itself,
 * with the animation in its own.
 */

/** The views React draws, as the suites walk them. */
interface Fiber {
  memoizedProps: Record<string, unknown> | null
  stateNode: unknown
  child: Fiber | null
  sibling: Fiber | null
  return: Fiber | null
}

/** Lets an animation that waits for the next frame start. */
export async function frame(): Promise<void> {
  await settle(40)
}

export function byId(testID: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-testid="${testID}"]`)
}

/**
 * The component that drew `node`, and those around it, nearest first. Found
 * from the root down: a node's own link to its component may be the one React
 * drew last time.
 */
function around(node: Element): Fiber[] {
  const key = Object.keys(node).find(one => one.startsWith('__reactFiber'))!
  let root = (node as unknown as Record<string, Fiber>)[key]
  while (root.return != null) root = root.return
  const path: Fiber[] = []
  const reach = (first: Fiber | null): boolean => {
    for (let fiber = first; fiber != null; fiber = fiber.sibling)
      if (fiber.stateNode === node || reach(fiber.child)) {
        path.push(fiber)
        return true
      }
    return false
  }
  reach((root.stateNode as { current: Fiber }).current)
  return path
}

/** The nearest component at or above `node` given a prop of this name. */
function givenProp(node: Element, name: string): Fiber {
  const found = around(node).find(
    fiber => name in ((fiber.memoizedProps ?? {}) as object)
  )
  if (found == null) throw new Error(`Nothing around it has ${name}`)
  return found
}

/** The view that fades with `node`: itself, or the nearest one around it. */
export function fadingView(node: Element): HTMLElement {
  let fiber: Fiber | null = givenProp(node, 'entering')
  while (fiber != null && !(fiber.stateNode instanceof window.HTMLElement))
    fiber = fiber.child
  return fiber!.stateNode as HTMLElement
}

/** Whether the view around `node` came with a fade, not drawn at once. */
export function cameIn(node: Element | null): boolean {
  return fadingView(node!).style.animationName === 'FadeIn'
}

/** Whether a view that has gone left with a fade. */
export function wentOut(view: HTMLElement): boolean {
  const copy = (view as HTMLElement & { dummyClone?: HTMLElement }).dummyClone
  return !view.isConnected && copy?.style.animationName === 'FadeOut'
}

/**
 * Whether a view that has gone went with what was around it: no view it was
 * in left a copy that fades over what came next.
 */
export function leftNoCopy(view: HTMLElement): boolean {
  for (let node: HTMLElement | null = view; node != null;)
    if ((node as HTMLElement & { dummyClone?: HTMLElement }).dummyClone != null)
      return false
    else node = node.parentElement
  return !view.isConnected
}

/** The copy a view that has gone fades in: its own, or that of what it was in. */
export function copyAround(view: HTMLElement): HTMLElement | undefined {
  for (let node: HTMLElement | null = view; node != null;)
    if ((node as HTMLElement & { isDummy?: boolean }).isDummy === true)
      return node
    else node = node.parentElement
  return undefined
}

/** Expects `change` to fade out what `node` is part of. */
export async function fadesOut(
  node: Element | null,
  change: () => Promise<unknown>
): Promise<void> {
  const view = fadingView(node!)
  const words = view.textContent
  await change()
  await frame()
  expect(wentOut(view), `“${words}” fades out`).equals(true)
}

/**
 * Expects `change` to take the `Reveal` named away with its words still on
 * it. The page must be moving (`preferMotion(false)` before it was mounted).
 */
export async function shrinksAway(
  testID: string,
  change: () => Promise<unknown>
): Promise<void> {
  const view = byId(testID)
  expect(view, testID).not.equals(null)
  const words = view!.textContent
  await layOutAll()
  // It stands at its height: one still growing goes from the little it has.
  await settle(300)
  await change()
  expect(view!.isConnected, `${testID} is still drawn`).equals(true)
  expect(view!.getAttribute('aria-hidden'), testID).equals('true')
  expect(view!.textContent, testID).equals(words)
  await settle(500)
  expect(byId(testID), `${testID} has gone`).equals(null)
}

/**
 * Taps where `node` is drawn, as a finger or a mouse does: a view that takes
 * no pointer, or stands in one that takes none, is not pressed. Returns
 * whether it was. jsdom's own `click` asks nothing of the kind, as a keyboard
 * or a screen reader does not.
 */
export async function tap(node: Element | null | undefined): Promise<boolean> {
  expect(node, 'what is tapped').not.equals(null).and.not.equals(undefined)
  for (let at: Element | null = node!; at != null; at = at.parentElement)
    if (getComputedStyle(at).pointerEvents === 'none') return false
  await act(async () => {
    ;(node as HTMLElement).click()
  })
  await settle(0)
  return true
}

/** jsdom runs no CSS animation: tells every modal that its own has ended. */
export async function endModalMotion(): Promise<void> {
  await act(async () => {
    for (const node of document.body.querySelectorAll('div'))
      for (const name of ['animationend', 'webkitAnimationEnd'])
        node.dispatchEvent(new window.Event(name, { bubbles: true }))
  })
  await settle(0)
}

/** How the modal around `node` comes and goes. */
export function modalMotion(node: Element | null): unknown {
  return givenProp(node!, 'animationType').memoizedProps!.animationType
}

/** Whether the modal around `node` is up, rather than hidden or leaving. */
export function modalUp(node: Element | null): boolean {
  return givenProp(node!, 'animationType').memoizedProps!.visible === true
}

/** Runs the page as on a phone until the function returned is called. */
export function onPlatform(os: 'ios' | 'android'): () => void {
  const saved = Object.getOwnPropertyDescriptor(Platform, 'OS')!
  Object.defineProperty(Platform, 'OS', { configurable: true, value: os })
  return () => {
    Object.defineProperty(Platform, 'OS', saved)
  }
}
