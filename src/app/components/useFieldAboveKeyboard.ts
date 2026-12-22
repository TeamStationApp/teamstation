import { useCallback, useEffect, useMemo, useRef } from 'react'
import {
  Keyboard,
  Platform,
  type ScrollViewInstance,
  TextInput
} from 'react-native'

import { useTheme } from '../theme/ThemeContext'
import { revealAboveKeyboard, scrollPageToKeyboard } from './GridNumberCell'

type Input = React.ComponentRef<typeof TextInput>

export interface FieldAboveKeyboard {
  /** For the page's `Screen`. */
  scrollRef: React.RefObject<ScrollViewInstance | null>
  /** For every field of the page: one that does not report is not revealed. */
  handleFieldFocus: () => void
  /** For a page that moves its focused field with the keyboard already up. */
  revealField: () => void
}

/** Room left under the field, in rem: the line that says what is wrong with it. */
const ROOM_REM = 3

/**
 * Scrolls a page so its field being typed in stands above Android's keyboard.
 *
 * The app draws edge to edge there, so the keyboard covers the window without
 * making it smaller, and a field low on the page is typed into unseen. iOS
 * insets the page itself (`automaticallyAdjustKeyboardInsets`, Screen.tsx) and
 * a browser scrolls to its own fields, so on both this does nothing.
 */
export function useFieldAboveKeyboard(): FieldAboveKeyboard {
  const room = useTheme().rem(ROOM_REM)
  const scrollRef = useRef<ScrollViewInstance | null>(null)
  const scrollToKeyboard = useMemo(() => scrollPageToKeyboard(scrollRef), [])
  /** The field of this page that last took the focus. */
  const field = useRef<Input | null>(null)

  const reveal = useCallback(() => {
    // The keyboard may be up for another page's field, or Tess's composer.
    if (field.current?.isFocused() !== true) return
    revealAboveKeyboard(field.current, scrollToKeyboard, room)
  }, [room, scrollToKeyboard])

  useEffect(() => {
    if (Platform.OS !== 'android') return
    const shown = Keyboard.addListener('keyboardDidShow', reveal)
    return () => {
      shown.remove()
    }
  }, [reveal])

  const handleFieldFocus = useCallback(() => {
    if (Platform.OS !== 'android') return
    // React Native records the focus before it tells the field's onFocus.
    field.current = TextInput.State.currentlyFocusedInput() as Input | null
    // With the keyboard already up, no keyboardDidShow follows.
    reveal()
  }, [reveal])

  return { scrollRef, handleFieldFocus, revealField: reveal }
}
