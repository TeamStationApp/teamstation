import React, { useMemo, useRef } from 'react'
import {
  type LayoutChangeEvent,
  type StyleProp,
  View,
  type ViewStyle
} from 'react-native'
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import { useMotionPreference } from '../components/useMotionPreference'
import {
  FADE,
  MOVE,
  SettledListContext,
  useSettledCards
} from './useSettledCards'

/**
 * Around the cards of a scrolled list, inside the scroller's content: they
 * ease to their places as the list changes (`useSettledCards`), told from
 * the content's own corner, so that a scroll moves none.
 */
export function SettledList({
  atOnce = false,
  children
}: {
  /** This change settles at once: a drop. */
  atOnce?: boolean
  children: React.ReactNode
}): React.ReactElement {
  const list = useRef<React.ComponentRef<typeof View>>(null)
  const settled = useMemo(() => ({ list, atOnce }), [atOnce])
  return (
    <>
      <View
        ref={list}
        collapsable={false}
        pointerEvents="none"
        style={{ position: 'absolute', top: 0, left: 0, width: 1, height: 1 }}
      />
      <SettledListContext.Provider value={settled}>
        {children}
      </SettledListContext.Provider>
    </>
  )
}

/** One item of a `SettledList` that holds no `RosterCardSlot`: it eases alike. */
export function SettledItem({
  style,
  testID,
  children
}: {
  style?: StyleProp<ViewStyle>
  testID?: string
  children: React.ReactNode
}): React.ReactElement {
  const { measured, style: settling } = useSettledCards()
  return (
    <Animated.View
      ref={measured}
      collapsable={false}
      testID={testID}
      style={[style, settling]}
    >
      {children}
    </Animated.View>
  )
}

/** The width of contents not laid out yet: all of the room they are given. */
const ALL = -1

/**
 * Contents as wide as the room they are given, which ease to a new width when
 * a new `arrangement` gives them one: they are laid out anew in each frame,
 * so their words keep their shape. Any other change of the room, as of the
 * window, sets it at once. With Reduce Motion on they take it at once too,
 * and fade in.
 */
export function SettledWidth({
  arrangement,
  children
}: {
  arrangement: string
  children: React.ReactNode
}): React.ReactElement {
  const reduced = useMotionPreference(true)
  const width = useSharedValue(ALL)
  const opacity = useSharedValue(1)
  const last = useRef<{ arrangement: string; room: number }>(undefined)
  const onLayout = (event: LayoutChangeEvent): void => {
    const room = event.nativeEvent.layout.width
    const was = last.current
    // Only the contents' height changed (captions going, say).
    if (was?.arrangement === arrangement && was.room === room) return
    const eases = was != null && was.arrangement !== arrangement
    last.current = { arrangement, room }
    if (eases && !reduced) {
      width.value = withTiming(room, MOVE)
      return
    }
    width.value = room
    if (!eases) return
    opacity.value = 0
    opacity.value = withTiming(1, FADE)
  }
  const eased = useAnimatedStyle(() => ({
    width: width.value === ALL ? '100%' : width.value,
    opacity: opacity.value
  }))
  return (
    <View onLayout={onLayout}>
      <Animated.View style={eased}>{children}</Animated.View>
    </View>
  )
}
