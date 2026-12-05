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

/** React Native responders and accessibility actions are absent from JSDOM's
 * event model. Invoke the public props supplied to the RN host component. */
export function nativeProp<T>(node: Element, name: string): T {
  const key = Object.keys(node).find(k => k.startsWith('__reactFiber'))!
  interface Fiber {
    memoizedProps: Record<string, unknown>
    return: Fiber | null
    alternate: Fiber | null
    stateNode: { current?: Fiber } | null
  }
  let parent = (node as unknown as Record<string, Fiber>)[key] as Fiber | null
  if (parent != null) {
    let top = parent
    while (top.return != null) top = top.return
    if (top.stateNode?.current !== top && parent.alternate != null)
      parent = parent.alternate
  }
  let prop: unknown
  while (parent != null) {
    if (parent.memoizedProps?.[name] != null) prop = parent.memoizedProps[name]
    parent = parent.return
  }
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
