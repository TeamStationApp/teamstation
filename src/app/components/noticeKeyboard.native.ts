import { useEffect, useRef, useState } from 'react'
import { Keyboard, Platform } from 'react-native'
import { useReanimatedKeyboardAnimation } from 'react-native-keyboard-controller'
import {
  ReduceMotion,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import type { NoticeKeyboard } from './noticeKeyboard'
import { EASE_OUT } from './presenceMotion'

// With Reduce Motion on too, a notice goes with the keyboard: left where it
// was, the keyboard would cover it.
const UP = {
  duration: 220,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}
const DOWN = {
  duration: 160,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}

/**
 * iOS: keyboard-controller, on at the root. As the keyboard starts to move it
 * gives where it will end, and the system's own animation carries the notice
 * there: there are no values in between, but for a keyboard being dragged.
 */
function useKeyboardFrames(_insetBottom: number): NoticeKeyboard {
  const { height, progress } = useReanimatedKeyboardAnimation()
  return { height, open: progress }
}

/**
 * Android: React Native's own keyboard events. Keyboard-controller is off
 * there unless a screen holds it (`keyboardControllerOwner.native.ts`), and
 * its height stands still while it is off. The event's height leaves out the
 * navigation bar, which the window draws under.
 */
function useKeyboardEvents(insetBottom: number): NoticeKeyboard {
  const [covered] = useState(() => {
    const keyboard = Keyboard.metrics()
    return keyboard == null ? 0 : -(keyboard.height + insetBottom)
  })
  const height = useSharedValue(covered)
  const open = useSharedValue(covered === 0 ? 0 : 1)
  const last = useRef(covered)
  useEffect(() => {
    const move = (keyboard?: { height: number } | null): void => {
      const to = keyboard == null ? 0 : -(keyboard.height + insetBottom)
      if (to === last.current) return
      last.current = to
      const timing = to === 0 ? DOWN : UP
      height.value = withTiming(to, timing)
      open.value = withTiming(to === 0 ? 0 : 1, timing)
    }
    const shown = Keyboard.addListener('keyboardDidShow', event => {
      move(event.endCoordinates)
    })
    const hidden = Keyboard.addListener('keyboardDidHide', () => {
      move()
    })
    // It may have come or gone since the render, and the inset may be new.
    move(Keyboard.metrics())
    return () => {
      shown.remove()
      hidden.remove()
    }
  }, [insetBottom, height, open])
  return { height, open }
}

/** Where the on-screen keyboard is, for a notice to stand above it. */
export const useNoticeKeyboard =
  Platform.OS === 'android' ? useKeyboardEvents : useKeyboardFrames
