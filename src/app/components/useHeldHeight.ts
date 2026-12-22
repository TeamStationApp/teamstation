import { useCallback, useContext, useEffect, useRef, useState } from 'react'
import type { LayoutChangeEvent, ViewStyle } from 'react-native'

import { ContentEase } from './contentEase'
import { HIDE_MOTION } from './presenceMotion'
import { useMotionPreference } from './useMotionPreference'

/** What goes has faded out by then, a late frame or two included. */
const HOLD_MS = HIDE_MOTION.duration * 2

/** The shorter view has been laid out by then. */
const SETTLE_MS = 100

/**
 * For a view that `Reveal`s come and go in, with Reduce Motion on: it stands
 * as tall as it was for as long as what went fades out over it, since a
 * parent that clips (a page of `TabPages`) would cut that off where the
 * shorter view ends. `arrangement` names what the view shows. Only for one
 * with nothing below it, which would move once it lets go. A pinned head is
 * told as it does (`ContentEase`): the page gets the room it gives up in the
 * same commit, so a page near its end is not pulled up by it.
 */
export function useHeldHeight(arrangement: string): {
  onLayout: (event: LayoutChangeEvent) => void
  style: ViewStyle | undefined
} {
  const reduced = useMotionPreference(true)
  const ease = useContext(ContentEase)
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
    const { height: kept } = held
    if (kept == null) return
    const timer = setTimeout(() => {
      ease?.(-kept, SETTLE_MS)
      setHeld({ arrangement: held.arrangement })
    }, HOLD_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [held, ease])
  const onLayout = useCallback((event: LayoutChangeEvent) => {
    height.current = event.nativeEvent.layout.height
  }, [])
  return {
    onLayout,
    style: now.height == null ? undefined : { minHeight: now.height }
  }
}
