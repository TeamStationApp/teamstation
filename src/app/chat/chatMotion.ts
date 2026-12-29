import { useCallback, useEffect, useRef, useState } from 'react'
import { Platform } from 'react-native'
import {
  type BaseAnimationBuilder,
  Easing,
  interpolateColor,
  LinearTransition,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  type WithTimingConfig
} from 'react-native-reanimated'

import { EASE_OUT, useMovedTransition } from '../components/presenceMotion'
import { useMotionPreference } from '../components/useMotionPreference'

/** How long a `SLIDE` takes. */
export const SLIDE_MS = 220

/**
 * Tiles, chips and words of a fixed size moving over as one beside them comes
 * or goes, on the phones.
 */
export const SLIDE = LinearTransition.duration(SLIDE_MS)
  .easing(Easing.bezier(0.2, 0.9, 0.3, 1))
  .reduceMotion(ReduceMotion.Never)

/**
 * `SLIDE`, and what moves with it: `along`, a worklet, runs as the first of
 * the views that slide begins to, in that same frame.
 */
export class SlideAlong extends LinearTransition {
  constructor(along: () => void) {
    super()
    this.build = () => {
      const slide = SLIDE.build()
      return values => {
        'worklet'
        along()
        return slide(values)
      }
    }
  }
}

/** A timing that eases to a stop. Its caller has read Reduce Motion. */
export function eased(duration: number): WithTimingConfig {
  // A finger's own ease begins where it is followed, on a phone's UI thread.
  'worklet'
  return { duration, easing: EASE_OUT, reduceMotion: ReduceMotion.Never }
}

/**
 * What is left of the same once `passed` of its `duration` has gone by, from
 * where it is by then: `EASE_OUT(passed / duration)` of the way.
 */
export function easedFrom(duration: number, passed: number): WithTimingConfig {
  'worklet'
  const gone = passed / duration
  const before = EASE_OUT(gone)
  return {
    duration: duration - passed,
    easing: progress => {
      'worklet'
      return (EASE_OUT(gone + progress * (1 - gone)) - before) / (1 - before)
    },
    reduceMotion: ReduceMotion.Never
  }
}

/**
 * The same, sent further on its way: an ease begun anew stands still for its
 * first frame, so it begins a frame in.
 */
export function easedOn(duration: number): WithTimingConfig {
  const frame = 1000 / 60 / duration
  return {
    duration,
    easing: progress => {
      'worklet'
      return EASE_OUT(progress + frame)
    },
    reduceMotion: ReduceMotion.Never
  }
}

/**
 * The `layout` of a view that slides over as `arrangement`, which names its
 * neighbours, changes; with Reduce Motion on it fades to its new place. None
 * on the web, whose layout animations compare places in the window: there
 * `ChatSlide` moves it.
 */
export function useSlide(
  arrangement: string
): BaseAnimationBuilder | undefined {
  const reduced = useMotionPreference(true)
  const moved = useMovedTransition(arrangement)
  if (Platform.OS === 'web') return undefined
  return reduced ? moved : SLIDE
}

/** Whether to draw what is `shown`: also after it goes, until it has `gone`. */
export function useDrawn(shown: boolean): {
  drawn: boolean
  gone: () => void
} {
  const [drawn, setDrawn] = useState(shown)
  if (shown && !drawn) setDrawn(true)
  const showing = useRef(shown)
  showing.current = shown
  const gone = useCallback(() => {
    // It may be on show again by the time its exit reports back.
    if (!showing.current) setDrawn(false)
  }, [])
  return { drawn: shown || drawn, gone }
}

/** A fill that runs between its two colours as `on` changes. */
export function useToneStyle(
  on: boolean,
  offColor: string,
  onColor: string
): ReturnType<typeof useAnimatedStyle> {
  const tone = useSharedValue(on ? 1 : 0)
  useEffect(() => {
    tone.value = withTiming(on ? 1 : 0, eased(160))
  }, [on, tone])
  return useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(tone.value, [0, 1], [offColor, onColor])
  }))
}
