import { useEffect } from 'react'
import { Platform } from 'react-native'
import {
  KeyboardController,
  KeyboardEvents,
  useKeyboardController
} from 'react-native-keyboard-controller'

/** The screens that currently hold the Android keyboard coordination. */
const owners = new Set<object>()

/**
 * Holds react-native-keyboard-controller enabled on Android while `active`.
 *
 * Android's window does not shrink for the keyboard, and the page layouts
 * make room for it themselves (`usePageKeyboard`), from the window's own
 * keyboard events. An enabled controller changes how the window treats the
 * keyboard, so the root provider starts disabled there
 * (`ChatKeyboardProvider`) and a screen that moves with the keyboard itself
 * enables it only while it is on show. Two such screens (a conversation over
 * Search) share it: it stays enabled until the last lets go. On iOS the root
 * keeps it on.
 *
 * A screen lets go only once the keyboard has finished going away: leaving
 * Search, by a push, its back chevron or another tab, puts the keyboard away
 * as it goes, and a controller turned off mid-hide keeps the keyboard's
 * height where the hide stopped, which the next screen to take it up would
 * draw as a raised dock with no keyboard.
 */
export function useKeyboardControllerOwner(active: boolean): void {
  const { setEnabled } = useKeyboardController()
  useEffect(() => {
    if (Platform.OS !== 'android' || !active) return
    const owner = {}
    owners.add(owner)
    setEnabled(true)
    return () => {
      releaseOnceHidden(() => {
        owners.delete(owner)
        if (owners.size === 0) setEnabled(false)
      })
    }
  }, [active, setEnabled])
}

/**
 * Holds the controller as `useKeyboardControllerOwner` does, and says once
 * it is on. On Android the controller attaches to a `Modal`'s window only if
 * it is already on when that modal shows, so a modal that moves with the
 * keyboard (Add Player) shows only once this is true. Elsewhere it is true
 * at once.
 */
export function useKeyboardControllerHeld(): boolean {
  useKeyboardControllerOwner(true)
  const { enabled } = useKeyboardController()
  return Platform.OS !== 'android' || enabled
}

/** How long a release waits for a keyboard that never says it hid. */
export const RELEASE_FALLBACK_MS = 1000

function releaseOnceHidden(release: () => void): void {
  if (!KeyboardController.isVisible?.()) {
    release()
    return
  }
  let released = false
  const once = (): void => {
    if (released) return
    released = true
    hidden.remove()
    clearTimeout(fallback)
    release()
  }
  const hidden = KeyboardEvents.addListener('keyboardDidHide', once)
  const fallback = setTimeout(once, RELEASE_FALLBACK_MS)
}
