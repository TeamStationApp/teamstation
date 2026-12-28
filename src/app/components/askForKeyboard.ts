import type React from 'react'
import { Keyboard, Platform, type TextInput } from 'react-native'

import { focusAgain } from './focusAgain'

/** How long a keyboard asked for has to come: twice what it takes. */
export const KEYBOARD_WAIT_MS = 400

/** With a hardware keyboard none ever comes, so it is asked for no more. */
export const KEYBOARD_ASKS = 3

/**
 * On Android, asks for the keyboard again while none has come up for a field
 * that has just taken the focus: now and then the system lets the first ask
 * go, and the field stands there focused with nothing to type on. The field
 * keeps the focus throughout, as a blur would commit it. It stops once a
 * keyboard has come, after a few asks, and by the function returned.
 */
export function askForKeyboard(
  field: React.ComponentRef<typeof TextInput> | null
): () => void {
  if (Platform.OS !== 'android' || field == null) return () => undefined
  let asks = 0
  const look = (): void => {
    if (Keyboard.isVisible()) {
      stop()
      return
    }
    if (field.isFocused()) focusAgain(field)
    if (++asks === KEYBOARD_ASKS) stop()
  }
  const timer = setInterval(look, KEYBOARD_WAIT_MS)
  // One that comes and is put away again at once is not asked back.
  const shown = Keyboard.addListener('keyboardDidShow', () => {
    stop()
  })
  const stop = (): void => {
    clearInterval(timer)
    shown.remove()
  }
  return stop
}
