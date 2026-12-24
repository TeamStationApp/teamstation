import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState
} from 'react'
import type { ViewStyle } from 'react-native'
import {
  type AnimatedStyle,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { FADE_EASE } from './presenceMotion'
import { useMotionPreference } from './useMotionPreference'

/** Each half of the fade: out as things stood, then in as they stand now. */
const HALF_MS = 80

/**
 * What a view holds, where a change of it moves what the view draws (a list's
 * Sort mode, which slides its grips in; a division's season, which brings
 * lines under its rows), and the style that view takes. `arrangement` names
 * what moves: a new one is that change, and `undefined` is nothing drawn yet.
 * While motion is on, `drawn` is the value given, at once, for the view's own
 * parts to slide. With Reduce Motion on, the view fades out as it stood, takes
 * the value while nothing of it shows, and fades back in.
 */
export function useReducedSwap<T>(
  value: T,
  arrangement: string | undefined
): {
  drawn: T
  fade: AnimatedStyle<ViewStyle>
} {
  const reduced = useMotionPreference(true)
  const [arranged, setArranged] = useState(arrangement)
  const atOnce =
    !reduced ||
    arranged === arrangement ||
    arranged == null ||
    arrangement == null
  if (atOnce && arranged !== arrangement) setArranged(arrangement)
  // What was last drawn, for it to fade out as.
  const last = useRef(value)
  const latest = useRef(arrangement)
  useLayoutEffect(() => {
    if (atOnce) last.current = value
    latest.current = arrangement
  })
  const swap = useCallback(() => {
    setArranged(latest.current)
  }, [])
  const opacity = useSharedValue(1)
  useEffect(() => {
    const timing = {
      duration: HALF_MS,
      easing: FADE_EASE,
      reduceMotion: ReduceMotion.Never
    }
    opacity.value = atOnce
      ? withTiming(1, timing)
      : withTiming(0, timing, finished => {
          if (finished === true) scheduleOnRN(swap)
        })
  }, [atOnce, swap, opacity])
  const fade = useAnimatedStyle(() => ({ opacity: opacity.value }))
  return { drawn: atOnce ? value : last.current, fade }
}
