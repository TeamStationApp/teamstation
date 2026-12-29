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
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { MutedText } from '../components/MutedText'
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

interface TickerProps {
  text: string
  style: StyleProp<TextStyle>
  enabled: boolean
  /** Its words' colour, which fades to muted and back as `muted` changes. */
  fade?: { muted: boolean; color: string }
  testID?: string
}

/** A `WordTicker` that follows Reduce Motion by itself. */
export function UndoTicker(props: TickerProps): React.ReactElement {
  // The app's shared answer: a ticker mounting in a list neither asks again
  // nor renders twice for it.
  return <WordTicker {...props} reduced={useMotionPreference(true)} />
}

/**
 * One line that pans when it overflows its width: it waits `startPause`,
 * moves left at a reading pace until its end shows, holds `endPause`, and
 * jumps back to its start (`undoTickerTiming`).
 *
 * When it is no longer `enabled` it stops where it is, and goes on from there
 * once it is again. Other words, other room or Reduce Motion (`reduced`) send
 * it to its start.
 *
 * It moves on Reanimated, on the UI thread, one pass at a time, and only
 * while it is on screen: before each pass it measures its viewport in the
 * window and, when the viewport is off screen, stays where it is and looks
 * again after `startPause`. So a long list mounts any number of tickers, and
 * only those in view move. The pauses are timers, so no frame is drawn for a
 * line that waits. A screen kept covered under the stack's top still
 * lays out where it was, so it measures as on screen: a ticker on a screen
 * not shown (`useSceneShown`) stands down, at its start, and looks again when
 * the screen shows. It stays still under reduced motion, when the text fits,
 * and while not `enabled`.
 *
 * The text's own width comes from a scroll view that lays it out at its
 * natural width: an unseen copy beside it would put the text in the page
 * twice, for the browser's find and copy too.
 */
export function WordTicker({
  text,
  style,
  enabled,
  fade,
  testID,
  reduced
}: TickerProps & { reduced: boolean }): React.ReactElement {
  const [width, setWidth] = useState(0)
  const [contentWidth, setContentWidth] = useState(0)
  /**
   * Whether a pass has started. The animated style is attached only then: one
   * attached at mount writes its transform to the UI thread straight away,
   * which keeps the view in Reanimated's registry, and so in every commit,
   * for the life of a ticker that may never move. Once attached it stays,
   * so sending the words to their start still reaches the view.
   */
  const [moving, setMoving] = useState(false)
  const translateX = useSharedValue(0)
  /** Whether a pass has moved the words since they last stood at their start. */
  const moved = useRef(false)
  const viewport = useRef<React.ComponentRef<typeof View>>(null)
  const shown = useSceneShown()
  const last = useRef({ text, width, contentWidth, enabled, shown })
  useEffect(() => {
    const was = last.current
    last.current = { text, width, contentWidth, enabled, shown }
    // Nothing changed but `enabled`: the words are held, or let go again.
    const stays =
      !reduced &&
      was.enabled !== enabled &&
      was.text === text &&
      was.width === width &&
      was.contentWidth === contentWidth &&
      was.shown === shown
    // Words that never moved are at their start: nothing is written to the
    // UI thread for them.
    if (!stays && moved.current) {
      moved.current = false
      translateX.value = 0
    }
    const timing = undoTickerTiming(width, contentWidth)
    if (!enabled || reduced || !shown || timing == null) return
    const { distance, duration, startPause, endPause } = timing
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const look = (): void => {
      const node = viewport.current
      if (node == null) {
        timer = setTimeout(look, startPause)
        return
      }
      node.measureInWindow((x, y, boxWidth, boxHeight) => {
        if (stopped) return
        // Read now rather than subscribed to, so a resize renders nothing.
        const seen = inWindow(
          { x, y, width: boxWidth, height: boxHeight },
          Dimensions.get('window')
        )
        // The start pause covers the render that attaches the style, which
        // draws the line where the plain style left it: at its start.
        if (seen) setMoving(true)
        timer = setTimeout(seen ? travel : look, startPause)
      })
    }
    const travel = (): void => {
      // Words held part way go on from there, at the same speed.
      const from = moved.current ? translateX.value : 0
      moved.current = true
      translateX.value = withTiming(
        -distance,
        {
          duration: duration * (1 + from / distance),
          easing: Easing.linear,
          reduceMotion: ReduceMotion.Never
        },
        finished => {
          if (finished === true) scheduleOnRN(arrived)
        }
      )
    }
    const arrived = (): void => {
      if (!stopped) timer = setTimeout(restart, endPause)
    }
    const restart = (): void => {
      moved.current = false
      translateX.value = 0
      look()
    }
    look()
    return () => {
      stopped = true
      clearTimeout(timer)
      if (moved.current) cancelAnimation(translateX)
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
          {fade == null ? (
            <Text {...LINE} testID={testID} style={style}>
              {text}
            </Text>
          ) : (
            <MutedText {...LINE} {...fade} fades testID={testID} style={style}>
              {text}
            </MutedText>
          )}
        </Animated.View>
      </ScrollView>
    </View>
  )
}

const LINE = {
  selectable: false,
  numberOfLines: 1,
  ellipsizeMode: 'clip'
} as const

const VIEWPORT = { overflow: 'hidden', minWidth: 0 } as const
