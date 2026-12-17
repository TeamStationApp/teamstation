import React, { useEffect, useReducer, useRef, useState } from 'react'
import { type StyleProp, View, type ViewStyle } from 'react-native'
import Animated, {
  Easing,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import {
  ENTER_MS,
  EXIT_MS,
  REDUCED_MS,
  usePresence,
  useStateMotion
} from './stateMotion'

const easeOut = Easing.out(Easing.cubic)

/**
 * A row, a line or a section that grows open from no height and collapses
 * back, fading as it goes, so what sits below it moves with its height
 * rather than jumping (`ui-state-animation`, expand and collapse). Height
 * and opacity ease on the UI thread. The content lays out at its own height
 * inside and is clipped only while the view is shorter than it, so a drag
 * inside a settled one is never cut off. Under Reduce Motion the change is a
 * short cross-fade whose height eases with it, so nothing below snaps.
 *
 * It stays drawn while it collapses, showing what it last showed, and draws
 * nothing once shut. A size change of its own pushes its siblings through
 * layout on every frame, never through a scale, so on the web nothing it
 * holds is stretched or squashed while it moves.
 */
export function Expanding({
  open,
  appear = false,
  gap = 0,
  style,
  testID,
  children
}: {
  /** Whether it is open; shut, it collapses and then draws nothing. */
  open: boolean
  /**
   * Whether it grows in when it is first drawn open: on for a row added to
   * a list on screen, off for what the screen draws with it.
   */
  appear?: boolean
  /**
   * The gap its container puts between children, which it takes up only
   * as it opens, so that gap does not snap in or out either.
   */
  gap?: number
  style?: StyleProp<ViewStyle>
  testID?: string
  children?: React.ReactNode
}): React.ReactElement | null {
  const motion = useStateMotion()
  const enterMs = motion.reducedMotion ? REDUCED_MS : ENTER_MS
  const exitMs = motion.reducedMotion ? REDUCED_MS : EXIT_MS
  const drawn = usePresence(open, exitMs)
  const shown = useRef(children)
  if (open) shown.current = children
  /** The content's own height, once laid out. */
  const natural = useSharedValue(0)
  /** How far open it is: 0 shut, 1 open. */
  const progress = useSharedValue(open && !appear ? 1 : 0)
  const [clipped, setClipped] = useState(open && appear)
  const first = useRef(true)
  useEffect(() => {
    const opening = first.current ? open && appear : true
    first.current = false
    if (!opening) return
    setClipped(true)
    progress.value = withTiming(open ? 1 : 0, {
      duration: open ? enterMs : exitMs,
      easing: easeOut,
      reduceMotion: ReduceMotion.Never
    })
    if (!open) return
    const timer = setTimeout(() => {
      setClipped(false)
    }, enterMs)
    return () => {
      clearTimeout(timer)
    }
    // Only a change of `open` moves it; `appear` counts at the first draw.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])
  const sized = useAnimatedStyle(() => ({
    height: progress.value >= 1 ? 'auto' : natural.value * progress.value,
    opacity: progress.value,
    marginTop: -gap * (1 - progress.value)
  }))
  if (!drawn) return null
  return (
    <Animated.View
      testID={testID}
      style={[style, clipped && { overflow: 'hidden' }, sized]}
    >
      <View
        onLayout={event => {
          natural.value = event.nativeEvent.layout.height
        }}
      >
        {shown.current}
      </View>
    </Animated.View>
  )
}

/** One item of `useKept`: shut while it collapses after it was taken away. */
export interface Kept<T> {
  key: string
  item: T
  open: boolean
  /** Added after the list was first drawn, so it grows in. */
  appear: boolean
}

/**
 * `items`, with each one just taken away kept in its place, shut, for as
 * long as an `Expanding` takes to collapse it; an item that comes back
 * before then opens again where it is.
 */
export function useKept<T>(
  items: readonly T[],
  keyOf: (item: T) => string
): Array<Kept<T>> {
  const motion = useStateMotion()
  const exitMs = motion.reducedMotion ? REDUCED_MS : EXIT_MS
  const initial = useRef<Set<string> | null>(null)
  const drawn = useRef<Array<Kept<T>>>([])
  const gone = useRef(new Set<string>())
  const [, redraw] = useReducer((n: number) => n + 1, 0)
  const current = items.map(item => ({ key: keyOf(item), item }))
  initial.current ??= new Set(current.map(one => one.key))
  const first = initial.current
  const now = new Set(current.map(one => one.key))
  const result: Array<Kept<T>> = current.map(one => ({
    ...one,
    open: true,
    appear: !first.has(one.key)
  }))
  // Each one that has left goes back after the nearest one that was above
  // it and is still drawn, or first.
  drawn.current.forEach((was, index) => {
    if (now.has(was.key) || gone.current.has(was.key)) return
    let at = 0
    for (let above = index - 1; above >= 0; above--) {
      const found = result.findIndex(
        one => one.key === drawn.current[above].key
      )
      if (found >= 0) {
        at = found + 1
        break
      }
    }
    result.splice(at, 0, { ...was, open: false })
  })
  for (const key of now) gone.current.delete(key)
  drawn.current = result
  const leaving = result
    .filter(one => !one.open)
    .map(one => one.key)
    .join('\n')
  useEffect(() => {
    if (leaving === '') return
    const keys = leaving.split('\n')
    const timer = setTimeout(() => {
      for (const key of keys) gone.current.add(key)
      redraw()
    }, exitMs)
    return () => {
      clearTimeout(timer)
    }
  }, [leaving, exitMs])
  return result
}

/** `children` by key, as `useKept` keeps them. */
export function useKeptChildren(
  children: React.ReactNode
): Array<Kept<React.ReactNode>> {
  const rows = React.Children.toArray(children)
  return useKept(rows, row =>
    React.isValidElement(row) ? String(row.key) : String(rows.indexOf(row))
  )
}
