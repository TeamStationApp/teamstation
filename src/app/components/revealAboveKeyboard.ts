import type React from 'react'
import { Keyboard, type ScrollView, type TextInput } from 'react-native'

type Input = React.ComponentRef<typeof TextInput>

/** The space a field keeps above the keyboard's top edge, unless told more. */
export const KEYBOARD_GAP = 16

/** Which part of a field is to show, and the space it keeps. */
export interface RevealAim {
  /**
   * The space to keep under the field. A field whose space alone is covered
   * is scrolled up too.
   */
  gap?: number
  /** How far below the field's top to aim: the field's height by default. */
  foot?: number
  /**
   * How far below the field's top the part that must show begins, and the
   * place in the window (`under`) it may not be above. If it is, the page
   * goes back down to the same aim.
   */
  top?: number
  under?: number
}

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
  scrollToKeyboard: (input: Input, gap: number) => void,
  aim: RevealAim = {}
): void {
  const keyboardTop = Keyboard.metrics()?.screenY
  if (input == null || keyboardTop == null) return
  input.measureInWindow((_x, y, _width, height) => {
    const { gap = KEYBOARD_GAP, foot = height, top, under } = aim
    // A point of rounding is not a cover.
    const covered = y + foot + (aim.gap ?? 0) > keyboardTop + 1
    const gone = top != null && under != null && y + top < under - 1
    // The scroll places the field's own foot, so what lies below the aim
    // comes off the space.
    if (covered || gone) scrollToKeyboard(input, gap - (height - foot))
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
