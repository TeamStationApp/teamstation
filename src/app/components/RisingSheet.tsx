import React, { useEffect, useRef, useState } from 'react'
import {
  Dimensions,
  type LayoutChangeEvent,
  Platform,
  type StyleProp,
  StyleSheet,
  View,
  type ViewStyle
} from 'react-native'
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import {
  easeOutCubic,
  EXIT_MS,
  REDUCED_MS,
  SHEET_ENTER_MS,
  STALL_MS,
  steadyTiming,
  useStateMotion
} from './stateMotion'

/**
 * The longest a sheet on Android waits for its window's full size: past what
 * a phone takes to show the window. Only for a window that keeps clear of
 * the system's bars, whose size never changes.
 */
const PLACE_CAP_MS = 200

/**
 * Whether a sheet is still drawn: while `up`, and after that for its slide
 * down. A browser times that from the frame that starts the slide, which a
 * page busy with the change just confirmed draws late: timed from the tap,
 * the sheet went with half of it still to run. No longer than that, either:
 * it takes the page's clicks until it goes.
 */
export function useSheetPresence(up: boolean): boolean {
  const [present, setPresent] = useState(up)
  useEffect(() => {
    if (up) {
      setPresent(true)
      return
    }
    const gone = (): void => {
      setPresent(false)
    }
    if (Platform.OS !== 'web') {
      const timer = setTimeout(gone, EXIT_MS)
      return () => {
        clearTimeout(timer)
      }
    }
    // A page out of sight draws no frame: it goes by the timer alone.
    let timer = setTimeout(gone, EXIT_MS + STALL_MS)
    const frame = requestAnimationFrame(() => {
      clearTimeout(timer)
      timer = setTimeout(gone, EXIT_MS)
    })
    return () => {
      cancelAnimationFrame(frame)
      clearTimeout(timer)
    }
  }, [up])
  return up || present
}

/**
 * A sheet kept drawn in a transparent `Modal` while it leaves, over the
 * bottom edge of what holds it: it slides up as `up` turns on and back down
 * as it turns off (`ui-state-animation`), on the UI thread; under Reduce
 * Motion it fades. Draw it while `useSheetPresence` says so, so it is seen
 * to leave.
 *
 * It slides by a transform, so it always rests where its layout puts it. An
 * entering animation such as `SlideInDown` moves it to the place it had when
 * it was mounted, and leaves it there: Android lays a modal out first
 * without the height of the system's bars and only then in its whole window,
 * so the sheet came to rest that height above the bottom edge. On Android it
 * waits for that second layout, too, and slides in one move. A browser
 * slides it by a CSS transition, off the page's own thread, which is busy
 * just then drawing what the sheet holds.
 */
export function RisingSheet({
  up,
  style,
  testID,
  accessibilityLabel,
  accessibilityViewIsModal,
  children
}: {
  up: boolean
  style?: StyleProp<ViewStyle>
  testID?: string
  accessibilityLabel?: string
  accessibilityViewIsModal?: boolean
  children: React.ReactNode
}): React.ReactElement {
  const { reducedMotion } = useStateMotion()
  const { placed, onLayout } = usePlaced()
  /** How far up it is: 0 below the edge, 1 at rest on it. */
  const rise = useSharedValue(0)
  /** In a browser, whether it is up, which its style transitions to. */
  const [on, setOn] = useState(false)
  const web = Platform.OS === 'web'
  useEffect(() => {
    if (!web) return
    if (!up) {
      setOn(false)
      return
    }
    // Up only once it has been drawn below the edge, to slide from there.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        setOn(true)
      })
    })
    return () => {
      cancelAnimationFrame(frame)
    }
  }, [web, up])
  useEffect(() => {
    if (!placed || web) return
    // It rises on a steady clock, so the first draw of what it holds uses
    // none of the slide up.
    rise.value = up
      ? steadyTiming(1, {
          duration: reducedMotion ? REDUCED_MS : SHEET_ENTER_MS,
          easing: easeOutCubic
        })
      : withTiming(0, {
          duration: reducedMotion ? REDUCED_MS : EXIT_MS,
          easing: easeOutCubic,
          reduceMotion: ReduceMotion.Never
        })
  }, [up, placed, web, reducedMotion, rise])
  const risen = useAnimatedStyle(() => ({
    opacity: reducedMotion ? rise.value : placed ? 1 : 0,
    transform: [
      { translateY: reducedMotion ? '0%' : `${(1 - rise.value) * 100}%` }
    ]
  }))
  const box: StyleProp<ViewStyle> = [
    style,
    { pointerEvents: up ? 'auto' : 'none' }
  ]
  const props = {
    testID,
    accessibilityLabel,
    accessibilityViewIsModal,
    'aria-hidden': !up,
    accessibilityElementsHidden: !up,
    importantForAccessibility: up ? 'auto' : 'no-hide-descendants'
  } as const
  return (
    <View style={styles.holder} onLayout={onLayout}>
      {web ? (
        <View {...props} style={[box, slideOnWeb(up && on, reducedMotion)]}>
          {children}
        </View>
      ) : (
        <Animated.View {...props} style={[box, risen]}>
          {children}
        </Animated.View>
      )}
    </View>
  )
}

/** The sheet's place in a browser, and how it gets there. */
function slideOnWeb(on: boolean, reducedMotion: boolean): ViewStyle {
  const ms = reducedMotion ? REDUCED_MS : on ? SHEET_ENTER_MS : EXIT_MS
  // React Native's own styles name no transition; React Native Web's do.
  const css: Record<string, unknown> = {
    opacity: reducedMotion && !on ? 0 : 1,
    transform: [{ translateY: reducedMotion || on ? '0%' : '100%' }],
    transitionProperty: 'transform, opacity',
    transitionDuration: ms + 'ms',
    // `easeOutCubic`, as CSS says it.
    transitionTimingFunction: 'cubic-bezier(0.33, 1, 0.68, 1)'
  }
  return css
}

/**
 * Whether the window around a modal's content has its full size: from the
 * start but on Android, where it comes with the second layout.
 */
function usePlaced(): {
  placed: boolean
  onLayout?: (event: LayoutChangeEvent) => void
} {
  const [placed, setPlaced] = useState(Platform.OS !== 'android')
  const height = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (placed) return
    const cap = setTimeout(() => {
      setPlaced(true)
    }, PLACE_CAP_MS)
    return () => {
      clearTimeout(cap)
    }
  }, [placed])
  if (placed) return { placed }
  return {
    placed,
    onLayout: event => {
      const was = height.current
      const now = event.nativeEvent.layout.height
      height.current = now
      const grown = was != null && now !== was
      if (grown || now >= Dimensions.get('screen').height - 1) setPlaced(true)
    }
  }
}

const styles = StyleSheet.create({
  holder: { flex: 1, justifyContent: 'flex-end', pointerEvents: 'box-none' }
})
