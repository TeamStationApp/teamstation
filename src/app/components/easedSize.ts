import { type RefObject, useCallback, useRef, useState } from 'react'
import { Platform, type View, type ViewStyle } from 'react-native'
import {
  type AnimatedStyle,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import { fromFirstFrame } from './fromFirstFrame'
import { EASE_OUT } from './presenceMotion'
import type { WebElement } from './webElement'

/** How a box takes a new size: the time `Reveal` takes to grow. */
export const SIZE = {
  duration: 220,
  easing: EASE_OUT,
  // The viewer's setting already chose this motion (`useMotionPreference`).
  reduceMotion: ReduceMotion.Never
}

/**
 * The width a view has just been laid out at, read in the commit that drew it,
 * before the frame is painted. None for a view not laid out: its layout comes
 * later.
 */
export function widthNow(
  view: React.ComponentRef<typeof View> | null | undefined
): number | undefined {
  const node = view as unknown as WebElement | null | undefined
  if (node?.offsetParent == null) return undefined
  return Platform.OS === 'web'
    ? node.offsetWidth
    : node.getBoundingClientRect().width
}

/** A side left out follows the box's own layout. */
export interface BoxSize {
  width?: number
  height?: number
}

export interface EasedSize {
  /** For the box's `ref`. */
  box: RefObject<React.ComponentRef<typeof View> | null>
  /** For the box, an `Animated.View`. None until it has a size. */
  style: Array<ViewStyle | AnimatedStyle<ViewStyle> | undefined>
  /**
   * Gives the box a size, in a layout effect: its first at once, a later one
   * eased from what it has now, or at once when not `eased`.
   */
  resize: (next: BoxSize, eased: boolean) => void
}

const NONE = -1

/** A box whose size eases to each new one, moving what stands beside it. */
export function useEasedSize(initial?: BoxSize): EasedSize {
  // The size it is first drawn at. Every later one is Reanimated's.
  const [first, setFirst] = useState(initial)
  const target = useRef(initial)
  const box = useRef<React.ComponentRef<typeof View>>(null)
  const width = useSharedValue(initial?.width ?? NONE)
  const height = useSharedValue(initial?.height ?? NONE)
  const animated = useAnimatedStyle(() => {
    const size: { width?: number; height?: number } = {}
    if (width.value !== NONE) size.width = width.value
    if (height.value !== NONE) size.height = height.value
    return size
  })
  const resize = useCallback(
    (next: BoxSize, eased: boolean) => {
      const was = target.current
      if (
        was != null &&
        Math.abs((was.width ?? 0) - (next.width ?? 0)) < 1 &&
        Math.abs((was.height ?? 0) - (next.height ?? 0)) < 1
      )
        return
      target.current = next
      if (was == null) setFirst(next)
      const node = box.current as unknown as WebElement | null
      for (const [side, value] of [
        ['width', width],
        ['height', height]
      ] as const) {
        const to = next[side]
        if (to == null) continue
        const from = eased && value.value !== NONE ? value.value : to
        // What Reanimated is given now, the web draws only in its next frame.
        if (Platform.OS === 'web' && was != null && node != null)
          node.style[side] = `${from}px`
        value.value = from === to ? to : fromFirstFrame(withTiming(to, SIZE))
      }
    },
    [height, width]
  )
  return { box, style: [first, animated], resize }
}
