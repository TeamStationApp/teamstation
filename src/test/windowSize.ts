import { act } from 'react'

/**
 * The window's size as React Native reads it in a browser, for a suite that
 * lays a screen out for a phone, a tablet or a sideways window. Tells the
 * window it was resized; a suite that has mounted something wraps the call in
 * `act()`.
 */
export function fakeWindowSize(width: number, height: number): void {
  const html = document.documentElement
  Object.defineProperty(html, 'clientWidth', {
    configurable: true,
    value: width
  })
  Object.defineProperty(html, 'clientHeight', {
    configurable: true,
    value: height
  })
  window.dispatchEvent(new window.Event('resize'))
}

/**
 * Gives the window back its own size after `fakeWindowSize`: a suite run
 * after this one in the same bundle reads it, and a plan sheet sized for a
 * sideways 1280 laid out its inning columns for that window instead of a
 * phone's.
 */
export async function restoreWindowSize(): Promise<void> {
  const html = document.documentElement
  if (
    !Object.hasOwn(html, 'clientWidth') &&
    !Object.hasOwn(html, 'clientHeight')
  )
    return
  Reflect.deleteProperty(html, 'clientWidth')
  Reflect.deleteProperty(html, 'clientHeight')
  await act(async () => {
    window.dispatchEvent(new window.Event('resize'))
  })
}
