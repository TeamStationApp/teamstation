import { useCallback, useEffect, useRef, useState } from 'react'
import type { LayoutChangeEvent, ViewStyle } from 'react-native'

import { HIDE_MOTION } from './presenceMotion'
import { useMotionPreference } from './useMotionPreference'

/** What goes has faded out by then, a late frame or two included. */
const HOLD_MS = HIDE_MOTION.duration * 2

/**
 * For a view that `Reveal`s come and go in, with Reduce Motion on: it stands
 * as tall as it was for as long as what went fades out over it, since a
 * parent that clips (a page of `TabPages`) would cut that off where the
 * shorter view ends. `arrangement` names what the view shows. Only for one
 * with nothing below it, which would move once it lets go.
 */
export function useHeldHeight(arrangement: string): {
  onLayout: (event: LayoutChangeEvent) => void
  style: ViewStyle | undefined
} {
  const reduced = useMotionPreference(true)
  const height = useRef<number | undefined>(undefined)
  const [held, setHeld] = useState<{ arrangement: string; height?: number }>({
    arrangement
  })
  let now = held
  if (held.arrangement !== arrangement) {
    now = { arrangement, height: reduced ? height.current : undefined }
    setHeld(now)
  }
  useEffect(() => {
    if (held.height == null) return
    const timer = setTimeout(() => {
      setHeld({ arrangement: held.arrangement })
    }, HOLD_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [held])
  const onLayout = useCallback((event: LayoutChangeEvent) => {
    height.current = event.nativeEvent.layout.height
  }, [])
  return {
    onLayout,
    style: now.height == null ? undefined : { minHeight: now.height }
  }
}
