import type React from 'react'
import { Keyboard, type ScrollView, type TextInput } from 'react-native'

type Input = React.ComponentRef<typeof TextInput>

/** The space a field keeps above the keyboard's top edge. */
export const KEYBOARD_GAP = 16

/**
 * Asks the screen to scroll a field `KEYBOARD_GAP` above the keyboard, when
 * the keyboard covers any of it. Android draws the app under the keyboard,
 * edge to edge, so nothing else moves a field low on the screen into view.
 * iOS scrolls the field up to the keyboard's edge itself as the keyboard
 * rises, so there the field is already clear and this leaves the screen
 * where it is.
 */
export function revealAboveKeyboard(
  input: Input | null,
  scrollToKeyboard: (input: Input, gap: number) => void
): void {
  const keyboardTop = Keyboard.metrics()?.screenY
  if (input == null || keyboardTop == null) return
  input.measureInWindow((_x, y, _width, height) => {
    // A point of rounding is not a cover.
    if (y + height > keyboardTop + 1) scrollToKeyboard(input, KEYBOARD_GAP)
  })
}

/**
 * A screen's `scrollToKeyboard`, built from its `Screen`'s `scrollRef`, as
 * the page layouts, the Auto-Scheduler's grid and every week of hours take
 * it: scrolls the page, up or down and never above its top, so `input` sits
 * `gap` above the keyboard. React Native's sum takes the scroll view to start
 * at the window's top; the measured top keeps it right if not.
 */
export function scrollPageToKeyboard(
  page: React.RefObject<React.ComponentRef<typeof ScrollView> | null>
): (input: Input, gap: number) => void {
  return (input, gap) => {
    const view = page.current
    view?.measureInWindow((_x, top) => {
      view.scrollResponderScrollNativeHandleToKeyboard(input, gap + top, true)
    })
  }
}
