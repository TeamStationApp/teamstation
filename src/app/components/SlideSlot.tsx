import React, { useEffect, useRef, useState } from 'react'
import { View, type ViewStyle } from 'react-native'
import Animated, {
  ReduceMotion,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { useLeavingCopy } from './leavingCopy'
import { fromFirstFrame, SIZE_EASE } from './presenceMotion'
import { useMotionPreference } from './useMotionPreference'

/** How long the slot takes to open, and the shorter way closed. */
const SHOW_MS = 200
const HIDE_MS = 160
/** How long a held height takes to change: as long as a `Reveal`'s box. */
const HELD_MS = 220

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
  /**
   * What its height goes to and from closed, 0 by default: the least its row
   * has anyway. Going on below that, it would take the row there in its first
   * frames, and move nothing in the rest.
   */
  closedHeight?: number
  /**
   * The height it has while this is given, open or closed, and only its width
   * slides: for a row whose height something else keeps up, or soon will. At
   * least the child's own at once, it eases to any other, and left out again,
   * the height goes as it does with the width.
   */
  heldHeight?: number
  /** Its left margin once open: below 0, it lies over what is before it. */
  openMargin?: number
  /**
   * How far open it is, 0 to 1: a value of the host's own, driven in place
   * of the slot's, for the host to move something else by.
   */
  progress?: SharedValue<number>
  /** Where it sits across its row, for a child that sits at the row's top. */
  alignSelf?: 'flex-start' | 'center'
  /**
   * It is the last in its row: with Reduce Motion on, its child fades out
   * where it stood, over what takes its place, rather than going at once.
   */
  atRowEnd?: boolean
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
  closedHeight = 0,
  heldHeight,
  openMargin = 0,
  progress: hostProgress,
  alignSelf,
  atRowEnd = false,
  children
}: SlideSlotProps): React.ReactElement {
  const reduced = useMotionPreference(true)
  // Its first draw stands where it is.
  const ownProgress = useSharedValue(shown ? 1 : 0)
  const progress = hostProgress ?? ownProgress
  const opacity = useSharedValue(shown ? 1 : 0)
  const goal = heldHeight ?? (shown ? (height ?? 0) : closedHeight)
  const tall = useSharedValue(goal)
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
  const held = heldHeight != null
  useEffect(() => {
    if (reduced) {
      tall.value = goal
      return
    }
    if (held && height != null && tall.value < height) tall.value = height
    const sized = withTiming(goal, {
      duration: held ? HELD_MS : shown ? SHOW_MS : HIDE_MS,
      easing: SIZE_EASE,
      reduceMotion: ReduceMotion.Never
    })
    // Held, on the web it starts in the frame a `Reveal` beside it does. On
    // the phones it starts at once, ahead of one that `waits`.
    tall.value = held ? fromFirstFrame(sized) : sized
  }, [goal, held, height, shown, reduced, tall])
  const outOfReach = useLeavingCopy(!shown)
  const fadesInPlace = reduced && atRowEnd
  const style = useAnimatedStyle(() => ({
    width: width == null ? 'auto' : width * progress.value,
    height: height == null ? 'auto' : tall.value,
    marginLeft: openMargin * progress.value - gapBefore * (1 - progress.value),
    opacity: opacity.value,
    // Open and at rest it clips nothing, such as the child's focus ring.
    overflow: progress.value === 1 || fadesInPlace ? 'visible' : 'hidden'
  }))
  // At its new size in the frame that shows or hides it. Kept once the setting
  // is off: a browser would then be given the sizes of the first draw again,
  // which nothing writes over until the slot next slides.
  const set = useRef<ViewStyle | undefined>(undefined)
  if (reduced)
    set.current = {
      width: width == null ? undefined : shown ? width : 0,
      height: height == null ? undefined : goal,
      marginLeft: shown ? openMargin : -gapBefore,
      // Closed, it clips in that frame too.
      ...(!shown && !fadesInPlace && { overflow: 'hidden' })
    }
  return (
    <Animated.View
      {...outOfReach}
      testID="slide-slot"
      pointerEvents={shown ? 'auto' : 'none'}
      accessibilityElementsHidden={!shown}
      importantForAccessibility={shown ? 'auto' : 'no-hide-descendants'}
      aria-hidden={!shown}
      style={[{ alignSelf }, style, set.current]}
    >
      <View
        style={[
          { width, height },
          fadesInPlace && !shown && width != null && { marginLeft: -width }
        ]}
      >
        {drawn && children}
      </View>
    </Animated.View>
  )
}
