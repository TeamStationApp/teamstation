import React, { useEffect, useRef, useState } from 'react'
import { type StyleProp, Text, type TextStyle } from 'react-native'
import Animated, {
  useAnimatedStyle,
  useSharedValue
} from 'react-native-reanimated'

import { ENTER_MS, STALL_MS, useStateMotion } from './stateMotion'

/**
 * A text in a table whose words cross-fade where they stand when they change,
 * and which is a plain `Text` the rest of the time: a table draws hundreds,
 * and a read changes a few.
 *
 * `scope` is what the table shows as a whole (its order, its columns). Words
 * that change with it do so at once: the table fades itself then.
 */
export function ChangingText({
  text,
  scope,
  style,
  numberOfLines
}: {
  text: string
  scope?: string
  style?: StyleProp<TextStyle>
  numberOfLines?: number
}): React.ReactElement {
  const held = useRef({ text, scope, from: text, change: 0, still: 0 })
  const was = held.current
  if (was.scope !== scope)
    held.current = { ...was, text, scope, still: was.change }
  else if (was.text !== text)
    held.current = { ...was, text, from: was.text, change: was.change + 1 }
  const { from, change, still } = held.current
  /** The last change whose fade has ended. */
  const [ended, setEnded] = useState(0)
  if (change <= Math.max(ended, still))
    return (
      <Text style={style} numberOfLines={numberOfLines}>
        {text}
      </Text>
    )
  return (
    <TextChange
      key={change}
      from={from}
      to={text}
      style={style}
      numberOfLines={numberOfLines}
      onEnd={() => {
        setEnded(change)
      }}
    />
  )
}

/**
 * One change: `from` fades out over `to`, which fades in where it lies, and
 * the height eases from the one's to the other's, with what is below it.
 */
function TextChange({
  from,
  to,
  style,
  numberOfLines,
  onEnd
}: {
  from: string
  to: string
  style?: StyleProp<TextStyle>
  numberOfLines?: number
  onEnd: () => void
}): React.ReactElement {
  const motion = useStateMotion()
  const shown = useSharedValue(0)
  useEffect(() => {
    shown.value = motion.timing(1)
  }, [motion, shown])
  const end = useRef(onEnd)
  end.current = onEnd
  // Both have reached their ends by then, so the plain text takes their
  // place unseen.
  useEffect(() => {
    const timer = setTimeout(() => {
      end.current()
    }, ENTER_MS + STALL_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [])
  // The old words hold the height until the new ones have been measured.
  const heights = useRef<{ from?: number; to?: number }>({})
  const height = useSharedValue(-1)
  /** Whether the height eases: a read of `height` here waits for the UI thread. */
  const started = useRef(false)
  const measured = (which: 'from' | 'to', value: number): void => {
    heights.current[which] ??= value
    const { from: start, to: finish } = heights.current
    if (started.current || start == null || finish == null) return
    started.current = true
    height.value = start
    height.value = motion.timing(finish)
  }
  const coming = useAnimatedStyle(() => ({ opacity: shown.value }))
  const going = useAnimatedStyle(() => ({ opacity: 1 - shown.value }))
  const box = useAnimatedStyle(() =>
    height.value < 0 ? {} : { height: height.value }
  )
  return (
    <Animated.View style={[styles.box, box]}>
      <Animated.View
        aria-hidden
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={going}
        onLayout={event => {
          measured('from', event.nativeEvent.layout.height)
        }}
      >
        <Text style={style} numberOfLines={numberOfLines}>
          {from}
        </Text>
      </Animated.View>
      <Animated.View
        style={[styles.over, coming]}
        onLayout={event => {
          measured('to', event.nativeEvent.layout.height)
        }}
      >
        <Text style={style} numberOfLines={numberOfLines}>
          {to}
        </Text>
      </Animated.View>
    </Animated.View>
  )
}

const styles = {
  box: { alignSelf: 'stretch' as const, overflow: 'hidden' as const },
  over: {
    position: 'absolute' as const,
    top: 0,
    left: 0,
    right: 0
  }
}
