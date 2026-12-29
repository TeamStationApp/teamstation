import { useEffect } from 'react'
import { AccessibilityInfo, Platform } from 'react-native'

/**
 * Whether a screen reader is on, kept by one subscription while anything that
 * may move its focus is mounted on a phone, so that nothing is told to
 * accessibility services when none is reading, and nothing waits to ask.
 */
const reader = {
  on: false,
  watchers: 0,
  stop: undefined as (() => void) | undefined
}

/** Keeps that known while the caller is mounted, for `moveScreenReader`. */
export function useScreenReaderWatch(): void {
  useEffect(() => {
    if (Platform.OS === 'web') return
    reader.watchers++
    if (reader.watchers === 1) {
      let watching = true
      AccessibilityInfo.isScreenReaderEnabled()
        .then(on => {
          if (watching) reader.on = on
        })
        .catch(() => undefined)
      const changed = AccessibilityInfo.addEventListener(
        'screenReaderChanged',
        on => {
          reader.on = on
        }
      )
      reader.stop = () => {
        watching = false
        changed.remove()
        reader.on = false
      }
    }
    return () => {
      reader.watchers--
      if (reader.watchers > 0) return
      reader.stop?.()
      reader.stop = undefined
    }
  }, [])
}

/** Whether one is on, as last heard while `useScreenReaderWatch` is mounted. */
export function screenReaderOn(): boolean {
  return reader.on
}

/** On a phone, moves a screen reader that is on to `node`. */
export function moveScreenReader(
  node: Parameters<typeof AccessibilityInfo.sendAccessibilityEvent>[0]
): void {
  if (reader.on) AccessibilityInfo.sendAccessibilityEvent(node, 'focus')
}

/**
 * On an iPhone or iPad, has a screen reader say `text` after what it is
 * saying. Android and browsers say what appears in a live region instead.
 */
export function announceOnIos(text: string): void {
  if (Platform.OS === 'ios')
    AccessibilityInfo.announceForAccessibilityWithOptions(text, {
      queue: true,
      priority: 'low'
    })
}
