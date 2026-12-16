import React, { useEffect, useRef, useState } from 'react'
import {
  ScrollView,
  type StyleProp,
  Text,
  type TextStyle,
  useWindowDimensions,
  View
} from 'react-native'
import Animated, {
  cancelAnimation,
  Easing,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSequence,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { useMotionPreference } from '../components/useMotionPreference'
import { undoTickerTiming } from './undoTickerTiming'

/** Whether a box measured in the window overlaps a window of this size. */
export function inWindow(
  box: { x: number; y: number; width: number; height: number },
  window: { width: number; height: number }
): boolean {
  return (
    box.x < window.width &&
    box.x + box.width > 0 &&
    box.y < window.height &&
    box.y + box.height > 0
  )
}

/**
 * One line that pans when it overflows its width: it waits `startPause`,
 * moves left at a reading pace until its end shows, holds `endPause`, and
 * jumps back to its start (`undoTickerTiming`).
 *
 * It runs on Reanimated, on the UI thread, one pass at a time, and only
 * while it is on screen: before each pass it measures its viewport in the
 * window and, when the viewport is off screen, stays at its start and looks
 * again after `startPause`. So a long list mounts any number of tickers, and
 * only those in view move. It stays still under reduced motion, when the
 * text fits, and while not `enabled`.
 */
export function UndoTicker({
  text,
  style,
  enabled,
  testID
}: {
  text: string
  style: StyleProp<TextStyle>
  enabled: boolean
  testID?: string
}): React.ReactElement {
  const [width, setWidth] = useState(0)
  const [contentWidth, setContentWidth] = useState(0)
  const translateX = useSharedValue(0)
  const viewport = useRef<React.ComponentRef<typeof View>>(null)
  const window = useWindowDimensions()
  // Read at each check, so a resize does not restart a pass.
  const windowSize = useRef(window)
  windowSize.current = window
  const reduced = useMotionPreference()
  useEffect(() => {
    cancelAnimation(translateX)
    translateX.value = 0
    const timing = undoTickerTiming(width, contentWidth)
    if (!enabled || reduced || timing == null) return
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const later = (): void => {
      timer = setTimeout(check, timing.startPause)
    }
    const passEnded = (): void => {
      if (!stopped) check()
    }
    const pass = (): void => {
      const config = { reduceMotion: ReduceMotion.Never }
      translateX.value = withSequence(
        withDelay(
          timing.startPause,
          withTiming(-timing.distance, {
            ...config,
            duration: timing.duration,
            easing: Easing.linear
          }),
          ReduceMotion.Never
        ),
        withDelay(
          timing.endPause,
          withTiming(0, { ...config, duration: 0 }, finished => {
            if (finished === true) scheduleOnRN(passEnded)
          }),
          ReduceMotion.Never
        )
      )
    }
    function check(): void {
      timer = undefined
      if (stopped) return
      const node = viewport.current
      if (node == null) {
        later()
        return
      }
      node.measureInWindow((x, y, boxWidth, boxHeight) => {
        if (stopped) return
        if (
          inWindow(
            { x, y, width: boxWidth, height: boxHeight },
            windowSize.current
          )
        )
          pass()
        else later()
      })
    }
    check()
    return () => {
      stopped = true
      if (timer != null) clearTimeout(timer)
      cancelAnimation(translateX)
      translateX.value = 0
    }
  }, [text, width, contentWidth, enabled, reduced, translateX])
  const motion = useAnimatedStyle(() => ({
    transform: [{ translateX: translateX.value }]
  }))
  return (
    <View
      ref={viewport}
      testID={testID == null ? undefined : `${testID}-viewport`}
      onLayout={event => {
        setWidth(event.nativeEvent.layout.width)
      }}
      style={{ overflow: 'hidden', minWidth: 0 }}
    >
      <ScrollView
        horizontal
        scrollEnabled={false}
        showsHorizontalScrollIndicator={false}
        showsVerticalScrollIndicator={false}
        onContentSizeChange={setContentWidth}
      >
        <Animated.View
          testID={testID == null ? undefined : `${testID}-motion`}
          style={motion}
        >
          <Text
            testID={testID}
            selectable={false}
            numberOfLines={1}
            ellipsizeMode="clip"
            style={style}
          >
            {text}
          </Text>
        </Animated.View>
      </ScrollView>
    </View>
  )
}
