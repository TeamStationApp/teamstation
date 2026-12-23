import { useCallback, useMemo, useRef } from 'react'
import { Platform, type View } from 'react-native'
import {
  cancelAnimation,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { eased } from './chatMotion'

export interface HistoryMotion {
  /** For the view around the whole history, with `ref`. */
  style: ReturnType<typeof useAnimatedStyle>
  ref: React.RefObject<React.ComponentRef<typeof View> | null>
  /**
   * Draws the history `from` points off where it is drawn, which a change of
   * its layout has just moved, and eases it to its place.
   */
  slide: (from: number) => void
  /**
   * Fades the rows out, makes a change unseen, and fades them in. History
   * rows hold no glass, so they may fade.
   */
  crossfade: (change: () => void) => void
  /** Eases the scroll offset between two places, a step a frame. */
  easeOffset: (
    from: number,
    to: number,
    step: (offset: number) => void,
    done: () => void
  ) => void
  /** Leaves the offset where it is. */
  stop: () => void
}

/** The motions of a conversation's history as a whole. */
export function useHistoryMotion(): HistoryMotion {
  const ref = useRef<React.ComponentRef<typeof View>>(null)
  const shift = useSharedValue(0)
  const opacity = useSharedValue(1)
  const offset = useSharedValue(0)
  const style = useAnimatedStyle(() => ({
    opacity: opacity.value,
    transform: [{ translateY: shift.value }]
  }))
  const easing = useRef<
    { to: number; step: (offset: number) => void; done: () => void } | undefined
  >(undefined)
  const step = useCallback((at: number): void => {
    easing.current?.step(at)
  }, [])
  const done = useCallback((): void => {
    const ended = easing.current
    easing.current = undefined
    // The last step can report after the ease's own end does.
    ended?.step(ended.to)
    ended?.done()
  }, [])
  useAnimatedReaction(
    () => offset.value,
    (at, before) => {
      if (before != null && at !== before) scheduleOnRN(step, at)
    }
  )
  const changing = useRef<(() => void) | undefined>(undefined)
  const change = useCallback((): void => {
    changing.current?.()
    changing.current = undefined
    // The change is laid out before the rows show again.
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        opacity.value = withTiming(1, eased(75))
      })
    })
  }, [opacity])
  return useMemo(
    () => ({
      ref,
      style,
      slide: from => {
        const node = ref.current as unknown as HTMLElement | null
        // What is left of a slide under way goes on in this one.
        const at = shift.value + from
        // What the shared value holds is drawn only in the next frame.
        if (Platform.OS === 'web' && node != null)
          node.style.transform = `translateY(${at}px)`
        shift.value = at
        shift.value = withTiming(0, eased(220))
      },
      crossfade: next => {
        // One that comes while the rows are fading out joins that change.
        const earlier = changing.current
        changing.current = () => {
          earlier?.()
          next()
        }
        if (earlier != null) return
        opacity.value = withTiming(0, eased(75), () => {
          scheduleOnRN(change)
        })
      },
      easeOffset: (from, to, onStep, onDone) => {
        easing.current = { to, step: onStep, done: onDone }
        offset.value = from
        offset.value = withTiming(to, eased(220), finished => {
          if (finished === true) scheduleOnRN(done)
        })
      },
      stop: () => {
        easing.current = undefined
        cancelAnimation(offset)
      }
    }),
    [style, shift, opacity, offset, change, done]
  )
}
