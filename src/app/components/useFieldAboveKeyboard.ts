import { useCallback, useEffect, useRef } from 'react'
import {
  type HostInstance,
  Keyboard,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Platform,
  type ScrollViewInstance,
  TextInput
} from 'react-native'

import { useTheme } from '../theme/ThemeContext'

export interface FieldAboveKeyboard {
  /** For the page's `Screen`. */
  scrollRef: React.RefObject<ScrollViewInstance | null>
  handleScroll: (event: NativeSyntheticEvent<NativeScrollEvent>) => void
  /** For each field a person can move to with the keyboard already up. */
  handleFieldFocus: () => void
}

/** Room left under the field, in rem: the line that says what is wrong with it. */
const CLEARANCE_REM = 3

/**
 * Scrolls a page so the field being typed in stands above Android's keyboard.
 *
 * The app draws edge to edge there, so the keyboard covers the window without
 * making it smaller, and a field low on the page is typed into unseen. iOS
 * insets the page itself (`automaticallyAdjustKeyboardInsets`, Screen.tsx) and
 * a browser scrolls to its own fields, so on both this does nothing.
 */
export function useFieldAboveKeyboard(): FieldAboveKeyboard {
  const theme = useTheme()
  const clearance = theme.rem(CLEARANCE_REM)
  const scrollRef = useRef<ScrollViewInstance | null>(null)
  const offset = useRef(0)
  /** The keyboard's top edge in the window, while it is up. */
  const top = useRef<number | undefined>(undefined)

  const reveal = useCallback(() => {
    if (top.current == null) return
    // Typed as always there, and null with no field focused.
    const field = TextInput.State.currentlyFocusedInput() as HostInstance | null
    field?.measureInWindow((_x, y, _width, height) => {
      // Measured a moment later: the keyboard may have gone since.
      if (top.current == null) return
      const hidden = y + height + clearance - top.current
      if (hidden > 0)
        scrollRef.current?.scrollTo({ y: offset.current + hidden })
    })
  }, [clearance])

  useEffect(() => {
    if (Platform.OS !== 'android') return
    const shown = Keyboard.addListener('keyboardDidShow', event => {
      top.current = event.endCoordinates.screenY
      reveal()
    })
    const hidden = Keyboard.addListener('keyboardDidHide', () => {
      top.current = undefined
    })
    return () => {
      shown.remove()
      hidden.remove()
    }
  }, [reveal])

  const handleScroll = useCallback<FieldAboveKeyboard['handleScroll']>(
    event => {
      offset.current = event.nativeEvent.contentOffset.y
    },
    []
  )

  return { scrollRef, handleScroll, handleFieldFocus: reveal }
}
