import type React from 'react'
import {
  Dimensions,
  Keyboard,
  type ScrollView,
  type TextInput
} from 'react-native'

import { KEYBOARD_GAP } from './keyboardGap'

type Input = React.ComponentRef<typeof TextInput>

/** Which part of a field is to show, where that is more than the field. */
export interface RevealAim {
  /**
   * How far below the field's top the part that must show ends: the field's
   * height by default.
   */
  foot?: number
  /**
   * How far below the field's top that part begins, and the place in the
   * window (`under`) it may not be above. If it is, the page goes back down
   * to the same aim.
   */
  top?: number
  under?: number
  /** How tall the box is that the field stands in the middle of. */
  box?: number
  /**
   * How far down the window that part may reach while no keyboard is up, as
   * with a hardware one. Without it the page is then left where it is.
   */
  floor?: number
}

/**
 * Asks the screen to scroll a field `KEYBOARD_GAP` above the keyboard, when
 * the keyboard covers any of it, or of the part `aim` names. For iOS alone,
 * whose fields call it: iOS scrolls a field up to the keyboard's edge itself
 * as the keyboard rises, so most are clear already and this leaves the screen
 * where it is. On Android the page reveals its focused field itself
 * (`usePageKeyboard`).
 *
 * `seen` is told how far down the window the field was, before any scroll.
 */
export function revealAboveKeyboard(
  input: Input | null,
  scrollToKeyboard: (input: Input, gap: number) => void,
  aim: RevealAim = {},
  seen?: (y: number) => void
): void {
  const keyboardTop = Keyboard.metrics()?.screenY
  const end = keyboardTop ?? aim.floor
  if (input == null || end == null) return
  // With no keyboard up the scroll places the field from the window's foot.
  const below = keyboardTop == null ? Dimensions.get('window').height - end : 0
  input.measureInWindow((_x, y, _width, height) => {
    const { box = height, foot = (height + box) / 2, top, under } = aim
    // A point of rounding is not a cover.
    const covered = y + foot > end + 1
    const gone = top != null && under != null && y + top < under - 1
    // The scroll places the field's own foot, so what the aim has below it
    // is added to the space.
    if (covered || gone)
      scrollToKeyboard(input, KEYBOARD_GAP + below - (height - foot))
    seen?.(y)
  })
}

/**
 * A screen's `scrollToKeyboard`, built from its `Screen`'s `scrollRef`, as
 * the Auto-Scheduler's grid and every week of hours take it: scrolls the page,
 * up or down and never above its top, so `input` sits `gap` above the keyboard.
 * React Native's sum takes the scroll view to start at the window's top; the
 * measured top keeps it right if not.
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
