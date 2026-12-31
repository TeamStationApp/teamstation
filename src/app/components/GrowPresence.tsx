import React, { useCallback, useLayoutEffect, useRef, useState } from 'react'
import {
  type AccessibilityRole,
  type LayoutChangeEvent,
  type StyleProp,
  View,
  type ViewStyle
} from 'react-native'
import Animated, {
  type AnimatedStyle,
  Easing,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets'

import { EASE_OUT, GROW_FROM, GROW_IN_MS, GROW_OUT_MS } from './presenceMotion'
import { useMotionPreference } from './useMotionPreference'

// The motion picks itself from the viewer's setting (`useMotionPreference`),
// so Reanimated's own reading of it must not skip the motion as well.
const COME = {
  duration: GROW_IN_MS,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}
const GO = { ...COME, duration: GROW_OUT_MS }
// Most of the shrink is in its first two frames. A fade that kept its pace
// would leave nothing to see of the rest, and on a phone that drops a frame
// there the menu would just vanish: it fades evenly over the whole shrink.
const FADE = { ...GO, easing: Easing.linear }

/** A point in the view: points from its top left, or shares of its size. */
export type GrowOrigin = readonly [x: number | string, y: number | string]

export interface GrowPresenceProps {
  /**
   * Whether its children are on show. Turned off, they shrink away as they
   * last were; on again before they have gone, they turn back from there.
   */
  shown: boolean
  /** The point it grows from and shrinks to, inside it or not. */
  origin: GrowOrigin
  /** Once it has gone, after `shown` turned off. */
  onGone?: () => void
  /** Where it floats: its place and size, which the motion never changes. */
  style?: StyleProp<ViewStyle>
  /** The look that grows and shrinks: background, border and padding. */
  contentStyle?: StyleProp<AnimatedStyle<ViewStyle>>
  /** The view that stays at the settled place and size, to measure. */
  viewRef?: React.Ref<React.ComponentRef<typeof View>>
  onLayout?: (event: LayoutChangeEvent) => void
  accessibilityLabel?: string
  accessibilityRole?: AccessibilityRole
  testID?: string
  children?: React.ReactNode
}

/**
 * Something that floats over a screen, a menu's panel or a pop-up, growing
 * from the control or place it belongs to as it fades in, and shrinking back
 * there, quicker, as it fades out. With Reduce Motion on it only fades. While
 * it goes it takes no touches and is hidden from accessibility.
 */
export function GrowPresence({
  shown,
  origin,
  onGone,
  style,
  contentStyle,
  viewRef,
  onLayout,
  accessibilityLabel,
  accessibilityRole,
  testID,
  children
}: GrowPresenceProps): React.ReactElement | null {
  const reduced = useMotionPreference(true)
  const [out, setOut] = useState(!shown)
  if (shown && out) setOut(false)
  // What it draws while it goes: itself as it last was on show.
  const kept = useRef({ origin, style, contentStyle, children })
  if (shown) kept.current = { origin, style, contentStyle, children }
  const look = kept.current
  const showing = useRef(shown)
  showing.current = shown
  const ended = useRef(onGone)
  ended.current = onGone
  const progress = useSharedValue(0)
  const opacity = useSharedValue(0)
  const leaving = useSharedValue(false)
  const gone = useCallback(() => {
    // On again in the frame its going ended.
    if (showing.current) return
    setOut(true)
    ended.current?.()
  }, [])
  const drawn = shown || !out
  useLayoutEffect(() => {
    leaving.value = !shown && drawn
    if (shown) {
      progress.value = withTiming(1, COME)
      opacity.value = withTiming(1, COME)
    } else if (drawn)
      // The choice that closes a menu redraws the field in the same commit,
      // which can hold a phone's frames up for longer than the shrink lasts.
      // Its clock starts once frames are drawn again, or none of it is seen.
      scheduleOnUI(() => {
        'worklet'
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            // On again, or unmounted, before it began to go.
            if (!leaving.value) return
            opacity.value = withTiming(0, FADE)
            progress.value = withTiming(0, GO, done => {
              if (done === true) scheduleOnRN(gone)
            })
          })
        })
      })
    return () => {
      leaving.value = false
    }
  }, [shown, drawn, progress, opacity, leaving, gone])
  const animated = useAnimatedStyle(
    () => ({
      opacity: opacity.value,
      transform: [
        { scale: reduced ? 1 : GROW_FROM + (1 - GROW_FROM) * progress.value }
      ]
    }),
    [progress, opacity, reduced]
  )
  if (!drawn) return null
  return (
    <View
      ref={viewRef}
      collapsable={false}
      testID={testID}
      accessibilityLabel={accessibilityLabel}
      accessibilityRole={shown ? accessibilityRole : undefined}
      aria-hidden={!shown}
      style={[look.style, { pointerEvents: shown ? 'box-none' : 'none' }]}
      onLayout={onLayout}
    >
      <Animated.View
        style={[
          { flexShrink: 1 },
          look.contentStyle,
          { transformOrigin: [...look.origin, 0] },
          animated
        ]}
      >
        {look.children}
      </Animated.View>
    </View>
  )
}
