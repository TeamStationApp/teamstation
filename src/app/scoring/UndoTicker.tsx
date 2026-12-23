import React, { useEffect, useRef, useState } from 'react'
import {
  Animated,
  Easing,
  ScrollView,
  type StyleProp,
  Text,
  type TextStyle,
  View
} from 'react-native'

import { useMotionPreference } from '../components/useMotionPreference'
import { undoTickerTiming } from './undoTickerTiming'

interface TickerProps {
  text: string
  style: StyleProp<TextStyle>
  enabled: boolean
  testID?: string
}

/** A `WordTicker` that follows Reduce Motion by itself. */
export function UndoTicker(props: TickerProps): React.ReactElement {
  return <WordTicker {...props} reduced={useMotionPreference()} />
}

/**
 * One line of words, which travels sideways when it is too long for its
 * room. When it is no longer `enabled` it stops where it is, and goes on from
 * there once it is again. Other words, other room or Reduce Motion (`reduced`)
 * send it to its start.
 */
export function WordTicker({
  text,
  style,
  enabled,
  testID,
  reduced
}: TickerProps & { reduced: boolean }): React.ReactElement {
  const [width, setWidth] = useState(0)
  const [contentWidth, setContentWidth] = useState(0)
  const translateX = useRef(new Animated.Value(0)).current
  const last = useRef({ text, width, contentWidth, enabled })
  useEffect(() => {
    const was = last.current
    last.current = { text, width, contentWidth, enabled }
    // Nothing changed but `enabled`: the words are held, or let go again.
    const stays =
      !reduced &&
      was.enabled !== enabled &&
      was.text === text &&
      was.width === width &&
      was.contentWidth === contentWidth
    if (!stays) translateX.setValue(0)
    const timing = undoTickerTiming(width, contentWidth)
    if (!enabled || reduced || timing == null) return
    const { distance, duration, startPause, endPause } = timing
    /** From `from` to the end of the words, a pause, and back to the start. */
    const travel = (from: number): Animated.CompositeAnimation[] => [
      Animated.timing(translateX, {
        toValue: -distance,
        duration: duration * (1 + from / distance),
        easing: value => Easing.linear(value),
        useNativeDriver: true
      }),
      Animated.delay(endPause),
      Animated.timing(translateX, {
        toValue: 0,
        duration: 0,
        useNativeDriver: true
      })
    ]
    const passes = Animated.loop(
      Animated.sequence([Animated.delay(startPause), ...travel(0)])
    )
    if (!stays) {
      passes.start()
      return () => {
        passes.stop()
      }
    }
    // The first pass goes on from where the words were held. With the native
    // driver only the phone's side knows that place, and answers later.
    let held = false
    let running = Animated.delay(startPause)
    running.start(({ finished }) => {
      if (!finished) return
      translateX.stopAnimation(from => {
        if (held) return
        running = Animated.sequence(travel(from))
        running.start(first => {
          if (!first.finished) return
          running = passes
          passes.start()
        })
      })
    })
    return () => {
      held = true
      running.stop()
    }
  }, [text, width, contentWidth, enabled, reduced, translateX])
  return (
    <View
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
          style={{ transform: [{ translateX }] }}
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
