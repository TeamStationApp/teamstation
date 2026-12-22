import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Pressable, View } from 'react-native'
import {
  GestureDetector,
  type PanGestureConfig,
  usePanGesture
} from 'react-native-gesture-handler'
import Animated, {
  interpolateColor,
  ReduceMotion,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { EASE_OUT } from './presenceMotion'
import { useMotionPreference } from './useMotionPreference'

/** One end of a vertical toggle: the value it stands for and its label. */
export interface VerticalToggleOption<T extends string> {
  value: T
  label: string
}

/** How far a drag must travel, in points, to move the toggle. */
const DRAG_POINTS = 6

/** The thumb's way to its end; its preference is read here, not by Reanimated. */
const TRAVEL = {
  duration: 160,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}

/** Where a drag of `moved` points has the thumb: 0 at the top, 1 at the bottom. */
export function thumbAt(from: number, moved: number, travel: number): number {
  'worklet'
  return Math.min(1, Math.max(0, from + moved / travel))
}

/**
 * A two-way switch stood on end: the first option at the top, the second at
 * the bottom, and a thumb over the one chosen with its label written inside
 * it. A tap sends it to the other end, and so does a drag up or down, which it
 * follows. An end that is `locked` can't be chosen; with one end locked the
 * toggle sits at the other, greyed out, and doesn't move.
 */
export function VerticalToggle<T extends string>({
  label,
  options,
  value,
  locked,
  disabled = false,
  onChange
}: {
  /** What a screen reader hears before the choice, e.g. "Preferred days". */
  label: string
  options: readonly [VerticalToggleOption<T>, VerticalToggleOption<T>]
  value: T
  /** An option that can't be chosen, when there is one. */
  locked?: T
  disabled?: boolean
  /**
   * With a promise, the toggle stands at the new end until it settles, and
   * then at `value`.
   */
  onChange: (value: T) => unknown
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const [top, bottom] = options
  /** Chosen here, and still being saved. */
  const [pending, setPending] = useState<T>()
  // A locked end leaves the other as the only choice, whatever is stored.
  const shown =
    locked === top.value
      ? bottom.value
      : locked === bottom.value
        ? top.value
        : (pending ?? value)
  const frozen = disabled || locked != null
  const choose = (next: T): void => {
    if (frozen || next === shown) return
    const saved = onChange(next)
    if (!(saved instanceof Promise)) return
    setPending(next)
    const settle = (): void => {
      setPending(now => (now === next ? undefined : now))
    }
    saved.then(settle, settle)
  }
  const reduced = useMotionPreference(true)
  const end = shown === bottom.value ? 1 : 0
  const progress = useSharedValue(end)
  const start = useSharedValue(end)
  // Set by a drag, so the browser's click that ends it isn't also a tap.
  const dragged = useRef(false)
  /** Counts the drags that ended, each of which leaves the thumb to settle. */
  const [drags, setDrags] = useState(0)
  useEffect(() => {
    progress.value = withTiming(end, TRAVEL)
  }, [end, drags, progress])
  const latest = useRef({ choose, top: top.value, bottom: bottom.value })
  latest.current = { choose, top: top.value, bottom: bottom.value }
  const began = useCallback(() => {
    dragged.current = true
  }, [])
  const ended = useCallback((moved: number) => {
    const { choose, top, bottom } = latest.current
    if (moved > DRAG_POINTS) choose(bottom)
    else if (moved < -DRAG_POINTS) choose(top)
    setDrags(count => count + 1)
  }, [])
  const travel = theme.rem(END_REM)
  // Kept between draws: a new configuration has the gesture taken down, sent
  // to the native side whole and set up again.
  const pan = useMemo<PanGestureConfig>(
    () => ({
      enabled: !frozen,
      // Kept from the page's scroll once it is a drag, and left to the table's
      // when it goes sideways.
      activeOffsetY: [-DRAG_POINTS, DRAG_POINTS],
      failOffsetX: [-2 * DRAG_POINTS, 2 * DRAG_POINTS],
      shouldCancelWhenOutside: false,
      onActivate: () => {
        'worklet'
        start.value = progress.value
        scheduleOnRN(began)
      },
      onUpdate: event => {
        'worklet'
        progress.value = thumbAt(start.value, event.translationY, travel)
      },
      onDeactivate: event => {
        'worklet'
        scheduleOnRN(ended, event.canceled ? 0 : event.translationY)
      }
    }),
    [frozen, travel, began, ended, progress, start]
  )
  const drag = usePanGesture(pan)
  // With Reduce Motion on, a thumb at each end, one fading into the other.
  const thumb = useAnimatedStyle(() =>
    reduced
      ? { opacity: 1 - progress.value, transform: [{ translateY: 0 }] }
      : { opacity: 1, transform: [{ translateY: progress.value * travel }] }
  )
  const other = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [{ translateY: travel }]
  }))
  const chosen = shown === top.value ? top : bottom
  return (
    <GestureDetector gesture={drag} touchAction="pan-x">
      <View collapsable={false}>
        <Pressable
          accessibilityRole="switch"
          accessibilityLabel={`${label}: ${chosen.label}`}
          accessibilityState={{
            checked: shown === bottom.value,
            disabled: frozen
          }}
          // react-native-web does not render `aria-checked` from the state above.
          aria-checked={shown === bottom.value}
          aria-disabled={frozen}
          accessibilityHint={
            frozen
              ? undefined
              : `Changes to ${(shown === top.value ? bottom : top).label}`
          }
          disabled={frozen}
          onPressIn={() => {
            dragged.current = false
          }}
          onPress={() => {
            if (dragged.current) return
            choose(shown === top.value ? bottom.value : top.value)
          }}
          style={[styles.track, frozen && styles.frozen]}
        >
          <Animated.View
            testID="vertical-toggle-thumb"
            style={[styles.thumb, thumb]}
          />
          {reduced && <Animated.View style={[styles.thumb, other]} />}
          <EndLabel label={top.label} progress={progress} at={0} />
          <EndLabel label={bottom.label} progress={progress} at={1} />
        </Pressable>
      </View>
    </GestureDetector>
  )
}

/** One end's label, in the thumb's text colour while the thumb is under it. */
function EndLabel({
  label,
  progress,
  at
}: {
  label: string
  progress: SharedValue<number>
  at: 0 | 1
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const on = theme.buttonTextColor
  const off = theme.secondaryTextColor
  const colour = useAnimatedStyle(() => ({
    color: interpolateColor(
      progress.value,
      [0, 1],
      at === 0 ? [on, off] : [off, on]
    )
  }))
  return (
    <View style={styles.end}>
      <Animated.Text
        numberOfLines={1}
        // A mouse drag would select the label, and a selection ends the drag
        // on the web.
        selectable={false}
        style={[styles.text, colour]}
      >
        {label}
      </Animated.Text>
    </View>
  )
}

/** An end's height, which is how far the thumb travels. */
const END_REM = 1.375
const PAD_REM = 0.125

const getStyles = cacheStyles((theme: Theme) => ({
  // About the height of a grid row's cell, so the row doesn't grow.
  track: {
    width: theme.rem(5.5),
    padding: theme.rem(PAD_REM),
    borderRadius: theme.rem(0.75),
    backgroundColor: theme.defaultBorderColor
  },
  frozen: { opacity: 0.4 },
  end: {
    height: theme.rem(END_REM),
    alignItems: 'center' as const,
    justifyContent: 'center' as const
  },
  thumb: {
    position: 'absolute' as const,
    top: theme.rem(PAD_REM),
    left: theme.rem(PAD_REM),
    right: theme.rem(PAD_REM),
    height: theme.rem(END_REM),
    borderRadius: theme.rem(0.625),
    backgroundColor: theme.primaryButtonColor
  },
  // The size of the game page's Score, DJ and Coach buttons.
  text: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.875),
    fontWeight: '600' as const
  }
}))
