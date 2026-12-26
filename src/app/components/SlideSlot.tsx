import React, { useEffect, useState } from 'react'
import { View } from 'react-native'
import Animated, {
  ReduceMotion,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { useLeavingCopy } from './leavingCopy'
import { SIZE_EASE } from './presenceMotion'
import { useMotionPreference } from './useMotionPreference'

/** How long the slot takes to open, and the shorter way closed. */
const SHOW_MS = 200
const HIDE_MS = 160

export interface SlideSlotProps {
  /** On, it slides open; off, it slides closed. */
  shown: boolean
  /**
   * The child's own width, which the slot opens to. Left out, an open slot
   * is as wide as its child, for one measured only once it is to slide:
   * give it, as measured, in the render that turns `shown` off.
   */
  width?: number
  /**
   * The gap its row leaves before it (the row's `gap`), given back as it
   * closes: at rest closed, the row lays out as if it were absent.
   */
  gapBefore?: number
  /**
   * The child's own height, which the slot's goes to and from with its width,
   * for a child taller than its row. Left out, the slot is as tall as its
   * child, open or closed.
   */
  height?: number
  /** Its left margin once open: below 0, it lies over what is before it. */
  openMargin?: number
  /**
   * How far open it is, 0 to 1: a value of the host's own, driven in place
   * of the slot's, for the host to move something else by.
   */
  progress?: SharedValue<number>
  /** Where it sits across its row, for a child that sits at the row's top. */
  alignSelf?: 'flex-start' | 'center'
  children: React.ReactNode
}

/**
 * A fixed-width child beside a row's content that comes and goes by sliding
 * its width, so the content beside it in a `flexDirection: 'row'` widens or
 * narrows with it rather than jumping (a `Reveal` eases only height). The
 * child keeps its own width inside, so it never squeezes. Under Reduce Motion
 * the width is set at once and it only fades. Closed, it is hidden from touch
 * and screen readers at once, and draws no child once it has closed.
 */
export function SlideSlot({
  shown,
  width,
  gapBefore = 0,
  height,
  openMargin = 0,
  progress: hostProgress,
  alignSelf,
  children
}: SlideSlotProps): React.ReactElement {
  const reduced = useMotionPreference(true)
  // Its first draw stands where it is.
  const ownProgress = useSharedValue(shown ? 1 : 0)
  const progress = hostProgress ?? ownProgress
  const opacity = useSharedValue(shown ? 1 : 0)
  const [drawn, setDrawn] = useState(shown)
  if (shown && !drawn) setDrawn(true)
  useEffect(() => {
    const target = shown ? 1 : 0
    const timing = {
      duration: shown ? SHOW_MS : HIDE_MS,
      easing: SIZE_EASE,
      reduceMotion: ReduceMotion.Never
    }
    const done = (finished?: boolean): void => {
      'worklet'
      if (finished === true && !shown) scheduleOnRN(setDrawn, false)
    }
    if (reduced) {
      progress.value = target
      opacity.value = withTiming(target, { ...timing, duration: HIDE_MS }, done)
      return
    }
    progress.value = withTiming(target, timing, done)
    opacity.value = withTiming(target, timing)
  }, [shown, reduced, progress, opacity])
  const outOfReach = useLeavingCopy(!shown)
  const style = useAnimatedStyle(() => ({
    width: width == null ? 'auto' : width * progress.value,
    height: height == null ? 'auto' : height * progress.value,
    marginLeft: openMargin * progress.value - gapBefore * (1 - progress.value),
    opacity: opacity.value,
    // Open and at rest it clips nothing, such as the child's focus ring.
    overflow: progress.value === 1 ? 'visible' : 'hidden'
  }))
  return (
    <Animated.View
      {...outOfReach}
      testID="slide-slot"
      pointerEvents={shown ? 'auto' : 'none'}
      accessibilityElementsHidden={!shown}
      importantForAccessibility={shown ? 'auto' : 'no-hide-descendants'}
      aria-hidden={!shown}
      style={[{ alignSelf }, style]}
    >
      <View style={{ width, height }}>{drawn && children}</View>
    </Animated.View>
  )
}
