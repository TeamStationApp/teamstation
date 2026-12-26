import React, { useEffect } from 'react'
import { Pressable, StyleSheet } from 'react-native'
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import { ButtonIcon } from './ButtonIcon'
import {
  easeOutCubic,
  ENTER_MS,
  EXIT_MS,
  REDUCED_MS,
  usePresence,
  useStateMotion
} from './stateMotion'

/** The gap a search field keeps between its parts, this one's included. */
export const CLEAR_GAP = 8
const WIDTH = 44

/**
 * A search field's clear button, last in its row: it fades in as its room
 * opens beside the input, and back out as the room closes, taking no press
 * from the first frame of that.
 */
export function ClearButton({
  shown,
  color,
  onPress
}: {
  shown: boolean
  color: string
  onPress: () => void
}): React.ReactElement | null {
  const { reducedMotion } = useStateMotion()
  const enterMs = reducedMotion ? REDUCED_MS : ENTER_MS
  const exitMs = reducedMotion ? REDUCED_MS : EXIT_MS
  const present = usePresence(shown, exitMs)
  const progress = useSharedValue(shown ? 1 : 0)
  useEffect(() => {
    progress.value = withTiming(shown ? 1 : 0, {
      duration: shown ? enterMs : exitMs,
      easing: easeOutCubic,
      reduceMotion: ReduceMotion.Never
    })
  }, [shown, enterMs, exitMs, progress])
  const room = useAnimatedStyle(() => ({
    width: WIDTH * progress.value,
    marginLeft: -CLEAR_GAP * (1 - progress.value),
    opacity: progress.value
  }))
  if (!present) return null
  return (
    <Animated.View
      aria-hidden={shown ? undefined : true}
      style={[!shown && styles.leaving, room]}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Clear search"
        disabled={!shown}
        onPress={onPress}
        style={styles.button}
      >
        <ButtonIcon name="close" size={1.125} color={color} />
      </Pressable>
    </Animated.View>
  )
}

const styles = StyleSheet.create({
  leaving: { pointerEvents: 'none' },
  button: {
    width: WIDTH,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center'
  }
})
