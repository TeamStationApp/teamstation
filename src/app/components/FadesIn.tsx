import React, { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import {
  type LayoutChangeEvent,
  Platform,
  type View,
  type ViewStyle
} from 'react-native'
import Animated, {
  type AnimatedStyle,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { fromFirstFrame } from './fromFirstFrame'
import { EASE_OUT, landing, MOVE_IN, MOVE_OUT } from './presenceMotion'

const ARRIVE = {
  duration: 160,
  easing: EASE_OUT,
  // It is the motion Reduce Motion asks for.
  reduceMotion: ReduceMotion.Never
}

/** As `FADE_OUT`. */
const LEAVE = { ...ARRIVE, duration: 120 }

/**
 * Starts a view's fade, once, as it is first drawn: on the phones in the
 * layout of that render, with all else that moves in it (`beginTurn`).
 */
export function useFadeStart(start: () => void): void {
  const latest = useRef(start)
  useLayoutEffect(() => {
    if (Platform.OS !== 'web') latest.current()
  }, [])
  useEffect(() => {
    if (Platform.OS === 'web') latest.current()
  }, [])
}

/**
 * Fades in as it is first drawn, as `FADE_IN` does, for what is drawn again
 * at once: on the web a view with an `entering` that is drawn a second time
 * before its first frame stands there whole until the fade starts.
 */
export function FadesIn({
  ref,
  onLayout,
  turns = false,
  lands = false,
  children
}: {
  ref?: React.Ref<React.ComponentRef<typeof View>>
  onLayout?: (event: LayoutChangeEvent) => void
  /** On the phones, comes only once what it takes the place of has faded out. */
  turns?: boolean
  /** Comes with all that its render moves on the phones (`landing`). */
  lands?: boolean
  children: React.ReactNode
}): React.ReactElement {
  const opacity = useSharedValue(0)
  const last = useRef({ turns, lands })
  last.current = { turns, lands }
  useFadeStart(() => {
    if (last.current.lands) {
      opacity.value = landing()
      return
    }
    opacity.value = fromFirstFrame(
      last.current.turns && Platform.OS !== 'web'
        ? withDelay(
            MOVE_OUT.duration,
            withTiming(1, MOVE_IN),
            ReduceMotion.Never
          )
        : withTiming(1, ARRIVE)
    )
  })
  const style = useAnimatedStyle(() => ({ opacity: opacity.value }))
  return (
    <Animated.View ref={ref} onLayout={onLayout} style={style}>
      {children}
    </Animated.View>
  )
}

/**
 * The same for a view that stays as it comes and goes, on the web: `arrive`,
 * in the layout effect of the render that draws it, fades it in, `leave` fades
 * it out and then calls `gone`, and `comeBack` takes a `leave` back. A copy
 * that Reanimated fades (`exiting`) is placed before what holds the view is
 * drawn at its old place (`useMoved`), and would fade elsewhere.
 */
export function useArrival(): {
  style: AnimatedStyle<ViewStyle>
  arrive: (view: React.ComponentRef<typeof View> | null) => void
  leave: (gone: () => void) => void
  comeBack: () => void
} {
  const opacity = useSharedValue(1)
  const style = useAnimatedStyle(() => ({ opacity: opacity.value }))
  const arrive = useCallback(
    (view: React.ComponentRef<typeof View> | null): void => {
      const node = view as unknown as HTMLElement | null
      // What Reanimated is given now, the web draws only in its next frame.
      if (node != null) node.style.opacity = '0'
      opacity.value = 0
      opacity.value = fromFirstFrame(withTiming(1, ARRIVE))
    },
    [opacity]
  )
  const leave = useCallback(
    (gone: () => void): void => {
      opacity.value = fromFirstFrame(
        withTiming(0, LEAVE, done => {
          if (done === true) scheduleOnRN(gone)
        })
      )
    },
    [opacity]
  )
  const comeBack = useCallback((): void => {
    opacity.value = fromFirstFrame(withTiming(1, ARRIVE))
  }, [opacity])
  return { style, arrive, leave, comeBack }
}
