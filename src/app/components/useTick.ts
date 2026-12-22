import { useEffect, useRef, useState } from 'react'
import {
  ReduceMotion,
  type SharedValue,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { EASE_OUT } from './presenceMotion'

/** A tick or untick: colour and opacity only, so Reduce Motion keeps it. */
const TICK = {
  duration: 160,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}

/**
 * A box's tick, from 0 unticked to 1 ticked, eased as `checked` changes. Its
 * first draw stands. `marked` says whether the mark is drawn: while ticked and
 * while it fades out.
 */
export function useTick(checked: boolean): {
  progress: SharedValue<number>
  marked: boolean
} {
  const progress = useSharedValue(checked ? 1 : 0)
  const [marked, setMarked] = useState(checked)
  if (checked && !marked) setMarked(true)
  const headed = useRef(checked)
  useEffect(() => {
    if (headed.current === checked) return
    headed.current = checked
    progress.value = withTiming(checked ? 1 : 0, TICK, finished => {
      if (finished === true && !checked) scheduleOnRN(setMarked, false)
    })
  }, [checked, progress])
  return { progress, marked }
}
