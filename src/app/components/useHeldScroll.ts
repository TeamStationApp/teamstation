import { useCallback, useEffect, useRef, useState } from 'react'
import {
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  useWindowDimensions,
  type ViewStyle
} from 'react-native'

import { useHeaderSlot } from './headerSlot'
import { useMotionPreference } from './useMotionPreference'

/** A page that has not scrolled for this long is at rest. */
const REST_MS = 120

/**
 * For a `Screen` whose parts come and go near its end: with Reduce Motion on,
 * where they do so at once, the page stays as long as where it rests needs,
 * so that one getting shorter is not pulled down under the reader in one
 * frame. The room left at its end goes once they have scrolled up from it.
 * With motion on what goes shrinks, and the page eases with it.
 */
export function useHeldScroll(): {
  onScroll:
    ((event: NativeSyntheticEvent<NativeScrollEvent>) => void) | undefined
  contentStyle: ViewStyle | undefined
} {
  const reduced = useMotionPreference(true)
  const { headerHeight } = useHeaderSlot()
  const { width, height } = useWindowDimensions()
  const window = `${width}x${height}`
  const [held, setHeld] = useState<{ window: string; length: number }>()
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(
    () => () => {
      clearTimeout(timer.current)
    },
    []
  )
  const onScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      const { contentOffset, contentSize, layoutMeasurement } =
        event.nativeEvent
      const shown = contentOffset.y + layoutMeasurement.height
      const length = Math.min(shown, contentSize.height)
      clearTimeout(timer.current)
      timer.current = setTimeout(() => {
        setHeld(contentOffset.y > 0 ? { window, length } : undefined)
      }, REST_MS)
    },
    [window]
  )
  // One turned or resized since is laid out anew, at a length of its own.
  const length = reduced && held?.window === window ? held.length : undefined
  return {
    onScroll: reduced ? onScroll : undefined,
    contentStyle:
      length == null ? undefined : { minHeight: length - headerHeight }
  }
}
