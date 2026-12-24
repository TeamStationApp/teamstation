import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { GestureHandlerRootView } from 'react-native-gesture-handler'

import { ThemeProvider } from '../app/theme/ThemeContext'

export async function mountAssessment(
  node: React.ReactElement
): Promise<() => Promise<void>> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => {
    root.render(
      <ThemeProvider>
        <GestureHandlerRootView>{node}</GestureHandlerRootView>
      </ThemeProvider>
    )
  })
  return async () => {
    await act(async () => {
      root.unmount()
    })
    host.remove()
  }
}

export function button(label: string): HTMLElement {
  const node = [
    ...document.querySelectorAll<HTMLElement>('[role="button"],button')
  ]
    .filter(
      n =>
        n.getAttribute('aria-label') === label ||
        n.textContent?.trim() === label
    )
    .at(-1)
  if (node == null) throw Error('Missing button ' + label)
  return node
}
export async function click(label: string): Promise<void> {
  await act(async () => {
    button(label).click()
  })
}

/** A React fiber, as React DOM keeps one on each node it draws. */
export interface Fiber {
  type: unknown
  key: string | null
  memoizedProps: Record<string, any> | null
  return: Fiber | null
  child: Fiber | null
  sibling: Fiber | null
  alternate: Fiber | null
  stateNode: unknown
}
/**
 * The fibers from the root down to a node, in the tree React last committed.
 * Read down from the root: each fiber has two copies, and neither the one a
 * node keeps nor a `return` need be the committed one. Where a commit skips
 * a subtree that has not changed, the copies above it swap and those in it
 * do not, so nothing on the way up tells which copy is which.
 */
export function fiberPath(node: Element): Fiber[] {
  const key = Object.keys(node).find(k => k.startsWith('__reactFiber'))!
  const own = (node as unknown as Record<string, Fiber>)[key]
  const up: Fiber[] = []
  for (let at: Fiber | null = own; at != null; at = at.return) up.unshift(at)
  const root = (up.at(0)?.stateNode as { current?: Fiber } | null)?.current
  const path: Fiber[] = []
  const find = (fiber: Fiber | null): boolean => {
    for (let at = fiber; at != null; at = at.sibling) {
      path.push(at)
      if (at.stateNode === node || find(at.child)) return true
      path.pop()
    }
    return false
  }
  // A node already taken out is in no tree: its own fibers are all there is.
  return root != null && find(root) ? path : up
}

/** React Native responders and accessibility actions are absent from JSDOM's
 * event model. Invoke the public props supplied to the RN host component. */
export function nativeProp<T>(node: Element, name: string): T {
  const prop = fiberPath(node).find(
    fiber => fiber.memoizedProps?.[name] != null
  )?.memoizedProps?.[name]
  if (prop == null) throw Error('Missing native prop ' + name)
  return prop as T
}
export async function changeField(label: string, value: string): Promise<void> {
  const el = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    '[aria-label="' + label + '"]'
  )
  if (el == null) throw Error('Missing field ' + label)
  await act(async () => {
    nativeProp<(s: string) => void>(el, 'onChangeText')(value)
  })
}
