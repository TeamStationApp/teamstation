import React, { useEffect, useRef, useState } from 'react'
import {
  Dimensions,
  ScrollView,
  type StyleProp,
  Text,
  type TextStyle,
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

import { useSceneShown } from '../components/sceneShown'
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
 * only those in view move. A screen kept covered under the stack's top still
 * lays out where it was, so it measures as on screen: a ticker on a screen
 * not shown (`useSceneShown`) stands down, at its start, and looks again when
 * the screen shows. It stays still under reduced motion, when the text fits,
 * and while not `enabled`.
 *
 * The text's own width comes from a scroll view that lays it out at its
 * natural width: an unseen copy beside it would put the text in the page
 * twice, for the browser's find and copy too.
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
  /**
   * Whether a pass has started. The animated style is attached only then: one
   * attached at mount writes its transform to the UI thread straight away,
   * which keeps the view in Reanimated's registry, and so in every commit,
   * for the life of a ticker that may never move. Once attached it stays,
   * so the cleanup's reset to the start still reaches the view.
   */
  const [moving, setMoving] = useState(false)
  const translateX = useSharedValue(0)
  const viewport = useRef<React.ComponentRef<typeof View>>(null)
  // The app's shared answer: a ticker mounting in a list neither asks again
  // nor renders twice for it.
  const reduced = useMotionPreference(true)
  const shown = useSceneShown()
  useEffect(() => {
    const timing = undoTickerTiming(width, contentWidth)
    // A run that passes nothing leaves the line where the last run's
    // cleanup put it, at its start, and writes nothing to the UI thread.
    if (!enabled || reduced || !shown || timing == null) return
    let stopped = false
    let moved = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const later = (): void => {
      timer = setTimeout(check, timing.startPause)
    }
    const passEnded = (): void => {
      if (!stopped) check()
    }
    const pass = (): void => {
      moved = true
      // The start pause covers the render that attaches the style, which
      // draws the line where the plain style left it: at its start.
      setMoving(true)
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
        // Read now rather than subscribed to, so a resize renders nothing.
        if (
          inWindow(
            { x, y, width: boxWidth, height: boxHeight },
            Dimensions.get('window')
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
      if (!moved) return
      cancelAnimation(translateX)
      translateX.value = 0
    }
  }, [text, width, contentWidth, enabled, reduced, shown, translateX])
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
      style={VIEWPORT}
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
          style={moving ? motion : undefined}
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

const VIEWPORT = { overflow: 'hidden', minWidth: 0 } as const
