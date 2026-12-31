/* eslint-disable @typescript-eslint/unbound-method -- The module's functions are only kept to be put back, never called unbound. */
import { AccessibilityInfo } from 'react-native'

import {
  followSystemMotion,
  resetMotionPreference
} from '../app/components/useMotionPreference'

/**
 * The app as it ships, which does not follow Reduce Motion, on a system that
 * reports the setting on by every way there is to ask it: the phone's query
 * and announcement, and the page's media query. `asked` lists each time
 * something asked, and `announce` tells whoever listens that the setting is
 * on. `restore` puts the unit tests' own arrangement back.
 */
export function ignoredReduceMotion(): {
  asked: string[]
  announce: () => void
  restore: () => void
} {
  const asked: string[] = []
  const listeners: Array<(reduced: boolean) => void> = []
  const query = AccessibilityInfo.isReduceMotionEnabled
  const subscribe = AccessibilityInfo.addEventListener
  const media = Object.getOwnPropertyDescriptor(window, 'matchMedia')
  AccessibilityInfo.isReduceMotionEnabled = async () => {
    asked.push('query')
    return true
  }
  AccessibilityInfo.addEventListener = (name, listener) => {
    if (name === 'reduceMotionChanged') {
      asked.push('subscription')
      listeners.push(listener as (reduced: boolean) => void)
    }
    return { remove: () => undefined }
  }
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (media: string) => {
      const reduced = media.includes('prefers-reduced-motion')
      if (reduced) asked.push('media query')
      return {
        matches: reduced,
        media,
        addListener: () => undefined,
        removeListener: () => undefined,
        addEventListener: () => undefined,
        removeEventListener: () => undefined
      }
    }
  })
  resetMotionPreference()
  followSystemMotion(false)
  return {
    asked,
    announce: () => {
      for (const listener of listeners) listener(true)
    },
    restore: () => {
      AccessibilityInfo.isReduceMotionEnabled = query
      AccessibilityInfo.addEventListener = subscribe
      if (media != null) Object.defineProperty(window, 'matchMedia', media)
      followSystemMotion(true)
      resetMotionPreference()
    }
  }
}
