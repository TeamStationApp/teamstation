import { act } from 'react'
import { Platform } from 'react-native'

import { FRAME_MS, installFrameClock } from './frameClock'

/**
 * Draws what comes next as on Android, with its frames held until `frame`
 * runs one: what a screen draws before that frame, and after it, can be read
 * however busy the machine.
 */
export function onAndroid(): {
  frame: () => Promise<void>
  restore: () => void
} {
  const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!
  Object.defineProperty(Platform, 'OS', { ...os, value: 'android' })
  const clock = installFrameClock(performance.now())
  return {
    frame: async () => {
      await act(async () => {
        clock.advance(FRAME_MS)
      })
    },
    restore: () => {
      clock.restore()
      Object.defineProperty(Platform, 'OS', os)
    }
  }
}
