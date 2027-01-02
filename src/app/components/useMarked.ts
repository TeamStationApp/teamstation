import { useEffect, useState } from 'react'
import {
  ReduceMotion,
  type SharedValue,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { EASE_OUT } from './presenceMotion'

/** A mark or unmark: colour and opacity only, so Reduce Motion keeps it. */
const MARK = {
  duration: 160,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}

/**
 * For a choice's mark, which fades in as it is chosen and out as it is not,
 * and stands as it is first drawn: how far it has come, from 0 to 1, for the
 * colours around it too, and whether to draw it at all, which it is until it
 * has faded out. One that `comes` fades in as it is first drawn too.
 */
export function useMarked(
  on: boolean,
  comes = false
): {
  progress: SharedValue<number>
  marked: boolean
} {
  const progress = useSharedValue(on && !comes ? 1 : 0)
  const [marked, setMarked] = useState(on)
  if (on && !marked) setMarked(true)
  useEffect(() => {
    progress.value = withTiming(on ? 1 : 0, MARK, finished => {
      if (finished === true && !on) scheduleOnRN(setMarked, false)
    })
  }, [on, progress])
  return { progress, marked }
}
