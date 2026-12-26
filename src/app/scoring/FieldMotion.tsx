import React, { useEffect, useRef } from 'react'
import type { StyleProp, ViewProps, ViewStyle } from 'react-native'
import Animated, {
  type AnimatedStyle,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import { useKept } from '../components/Expanding'
import {
  easeOutCubic,
  ENTER_MS,
  EXIT_MS,
  REDUCED_MS,
  usePresence,
  useStateMotion
} from '../components/stateMotion'

/** The size a view with a place on the field comes in from and leaves at. */
export const FIELD_SCALE = 0.9
/** A menu or a dialog's card grows from nothing, where it meets its button. */
export const FROM_NOTHING = 0

export interface FieldMotionProps extends Omit<ViewProps, 'style'> {
  open: boolean
  style?: StyleProp<AnimatedStyle<ViewStyle>>
  /** The size it grows from as it fades in; without it, it only fades. */
  from?: number
  /** Where it grows from, its own centre by default. */
  origin?: ViewStyle['transformOrigin']
  /** Whether it comes in when it is first drawn open. */
  appear?: boolean
}

/**
 * A view drawn over the field, which fades in and out as `open` changes, and
 * with `from` grows as it does. The caller keeps it mounted and passes
 * `open`: it stays drawn while it leaves, showing what it last showed, then
 * draws nothing.
 *
 * It takes a press from its first frame. From the first frame of its exit it
 * takes none, lets touches through to the field, and is hidden from
 * assistive technology, so its motion never costs the scorer a tap.
 */
export function FieldMotion({
  open,
  from = 1,
  origin,
  appear = true,
  pointerEvents = 'box-none',
  style,
  children,
  ...rest
}: FieldMotionProps): React.ReactElement | null {
  const { reducedMotion } = useStateMotion()
  const enterMs = reducedMotion ? REDUCED_MS : ENTER_MS
  const exitMs = reducedMotion ? REDUCED_MS : EXIT_MS
  const present = usePresence(open, exitMs)
  const shown = useRef({ style, children, rest })
  if (open) shown.current = { style, children, rest }
  const progress = useSharedValue(open && !appear ? 1 : 0)
  useEffect(() => {
    progress.value = withTiming(open ? 1 : 0, {
      duration: open ? enterMs : exitMs,
      easing: easeOutCubic,
      reduceMotion: ReduceMotion.Never
    })
  }, [open, enterMs, exitMs, progress])
  const small = reducedMotion ? 1 : from
  const moving = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [{ scale: small + (1 - small) * progress.value }]
  }))
  if (!present) return null
  return (
    <Animated.View
      {...shown.current.rest}
      {...(open
        ? {}
        : {
            'aria-hidden': true,
            accessibilityElementsHidden: true,
            importantForAccessibility: 'no-hide-descendants'
          })}
      pointerEvents={open ? pointerEvents : 'none'}
      style={[
        shown.current.style,
        origin == null ? undefined : { transformOrigin: origin },
        moving
      ]}
    >
      {shown.current.children}
    </Animated.View>
  )
}

/** One of the views a `FieldMotions` draws. */
export interface FieldView extends Omit<FieldMotionProps, 'open' | 'appear'> {
  key: string
}

/**
 * Views over the field that come and go one by one, each by its key, in a
 * `FieldMotion` of its own: one that goes moves no other.
 */
export function FieldMotions({
  views
}: {
  views: readonly FieldView[]
}): React.ReactElement {
  return (
    <>
      {useKept(views, view => view.key).map(({ key, item, open }) => (
        <FieldMotion {...item} key={key} open={open} />
      ))}
    </>
  )
}
