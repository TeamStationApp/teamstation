import { useCallback, useMemo, useRef } from 'react'
import { Platform, type View } from 'react-native'
import {
  cancelAnimation,
  measure,
  scrollTo,
  useAnimatedReaction,
  useAnimatedRef,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets'

import { afterDrawn } from '../components/presenceMotion'
import { eased, easedOn } from './chatMotion'

type HostView = React.ComponentRef<typeof View>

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
  /**
   * The same, on from where it is if it is on its way. A phone's list is
   * scrolled on the UI thread itself, from where it is drawn there: `step`
   * then only says where it is. No other clock may move the rows meanwhile.
   */
  rideOffset: (
    phone: { list: HostView; content: HostView } | undefined,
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
  const list = useAnimatedRef<View>()
  const inner = useAnimatedRef<View>()
  // Whether the UI thread is scrolling the list to `offset`.
  const rides = useSharedValue(false)
  // The ease asked for last, on both threads: none once it is stopped.
  const asked = useRef(0)
  const turn = useSharedValue(0)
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
  const done = useCallback((own: number): void => {
    // Another has gone on from it by now.
    if (own !== asked.current) return
    const ended = easing.current
    easing.current = undefined
    // The last step can report after the ease's own end does.
    ended?.step(ended.to)
    ended?.done()
  }, [])
  useAnimatedReaction(
    () => offset.value,
    (at, before) => {
      if (before == null || at === before) return
      if (rides.value) scrollTo(list, 0, at, false)
      scheduleOnRN(step, at)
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
        const own = ++asked.current
        turn.value = own
        rides.value = false
        offset.value = from
        offset.value = withTiming(to, eased(220), finished => {
          if (finished === true) scheduleOnRN(done, own)
        })
      },
      rideOffset: (phone, from, to, onStep, onDone) => {
        const underWay = easing.current != null
        easing.current = { to, step: onStep, done: onDone }
        const own = ++asked.current
        turn.value = own
        const ended = (finished?: boolean): void => {
          'worklet'
          if (finished !== true) return
          // The last step is told of only after this.
          if (rides.value) scrollTo(list, 0, to, false)
          rides.value = false
          scheduleOnRN(done, own)
        }
        const [begins, goesOn] = [eased(220), easedOn(220)]
        if (phone == null) {
          // What JavaScript last heard of one on its way is where it was.
          if (!underWay) offset.value = from
          // A browser's next frame can be told an earlier time than this: one
          // begun a frame in would step back in it.
          offset.value = withTiming(to, begins, ended)
          return
        }
        list(phone.list)
        inner(phone.content)
        const start = (): void => {
          'worklet'
          const goingOn = rides.value
          if (!goingOn) {
            const [pane, rows] = [measure(list), measure(inner)]
            offset.value =
              pane == null || rows == null ? from : pane.pageY - rows.pageY
          }
          rides.value = true
          offset.value = withTiming(to, goingOn ? goesOn : begins, ended)
        }
        const holds = (): boolean => {
          'worklet'
          return turn.value === own
        }
        // The row it rides to is new: Android draws that first, for a tall one
        // through a good part of the ride.
        if (Platform.OS === 'android' && !underWay) afterDrawn(holds, start)
        else
          scheduleOnUI(() => {
            'worklet'
            if (holds()) start()
          })
      },
      stop: () => {
        easing.current = undefined
        asked.current++
        turn.value = 0
        rides.value = false
        cancelAnimation(offset)
      }
    }),
    [style, shift, opacity, offset, list, inner, rides, turn, change, done]
  )
}
