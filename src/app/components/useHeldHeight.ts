import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState
} from 'react'
import type { LayoutChangeEvent, ViewStyle } from 'react-native'

import { ContentEase, ContentShrank } from './contentEase'
import { HIDE_MOTION, SIZE_MOTION } from './presenceMotion'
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
 * told as it does (`ContentEase`, and in a browser `ContentShrank`): the page
 * gets the room it gives up in the same commit, so a page near its end is not
 * pulled up by it. With motion on nothing is held, and the head is told as
 * the change starts to ease.
 */
export function useHeldHeight(arrangement: string): {
  onLayout: (event: LayoutChangeEvent) => void
  style: ViewStyle | undefined
} {
  const reduced = useMotionPreference(true)
  const ease = useContext(ContentEase)
  const shrank = useContext(ContentShrank)
  const height = useRef<number | undefined>(undefined)
  const [held, setHeld] = useState<{ arrangement: string; height?: number }>({
    arrangement
  })
  let now = held
  if (held.arrangement !== arrangement) {
    now = { arrangement, height: reduced ? height.current : undefined }
    setHeld(now)
  }
  const eased = useRef(arrangement)
  useLayoutEffect(() => {
    if (eased.current === arrangement) return
    eased.current = arrangement
    if (reduced || height.current == null) return
    // It may shrink by as much as all of it; the head sizes the page after.
    ease?.(-height.current, SIZE_MOTION.duration + SETTLE_MS)
  }, [arrangement, reduced, ease])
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
  const kept = now.height
  const stood = useRef(kept)
  useLayoutEffect(() => {
    const was = stood.current
    stood.current = kept
    if (was != null && kept == null) shrank?.(was)
  }, [kept, shrank])
  const onLayout = useCallback((event: LayoutChangeEvent) => {
    height.current = event.nativeEvent.layout.height
  }, [])
  return {
    onLayout,
    style: kept == null ? undefined : { minHeight: kept }
  }
}
