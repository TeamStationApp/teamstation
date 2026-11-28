import { act } from 'react'

/**
 * Sets the window's size as React Native reads it in a browser, the root
 * element's `clientWidth` and `clientHeight`, for a suite that lays a screen
 * out for a phone, a tablet or a sideways window; a side left out follows the
 * window's own. Tells the window it was resized: a suite that has mounted
 * something wraps the call in `act()`.
 *
 * Returns the restore, which puts back whatever stood there before (a
 * suite's own getters, or nothing) and tells the window, inside `act()`, that
 * it was resized: a suite run after this one in the same bundle reads the
 * size, and a plan sheet sized for a sideways 1280 laid its inning columns out
 * for that window instead of a phone's. Undo several in reverse order.
 */
export function fakeWindowSize(
  options: { width?: number; height?: number } = {}
): () => void {
  const element = document.documentElement
  const saved = ['clientWidth', 'clientHeight'].map(key => ({
    key,
    descriptor: Object.getOwnPropertyDescriptor(element, key)
  }))
  Object.defineProperties(element, {
    clientWidth: {
      configurable: true,
      get: () => options.width ?? window.innerWidth
    },
    clientHeight: {
      configurable: true,
      get: () => options.height ?? window.innerHeight
    }
  })
  window.dispatchEvent(new window.Event('resize'))
  return () => {
    for (const { key, descriptor } of saved) {
      if (descriptor == null) Reflect.deleteProperty(element, key)
      else Object.defineProperty(element, key, descriptor)
    }
    act(() => {
      window.dispatchEvent(new window.Event('resize'))
    })
  }
}
