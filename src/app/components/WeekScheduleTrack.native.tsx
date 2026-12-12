import React, { useEffect, useMemo, useRef } from 'react'
import {
  type AccessibilityActionEvent,
  View,
  type ViewProps
} from 'react-native'
import {
  GestureDetector,
  GestureStateManager,
  PointerType,
  usePanGesture
} from 'react-native-gesture-handler'
import Animated, {
  type SharedValue,
  useAnimatedStyle,
  useSharedValue
} from 'react-native-reanimated'

import { lightHaptic } from '../scoring/lightHaptic'
import { useTheme } from '../theme/ThemeContext'
import type { WeekColumnDay } from './weekScheduleDays'
import {
  type BlockSpan,
  dragStep,
  HOLD_MS,
  POINTER_GRAB,
  pointsAt,
  shiftedSpan,
  timeOf,
  TOUCH_GRAB,
  TRACK_HEIGHT_REM
} from './weekScheduleGeometry'
import {
  type BlockDrag,
  blockName,
  blockTimes,
  getTrackStyles,
  shownSpan,
  TrackLines,
  useBlockDrag,
  type WeekScheduleTrackProps
} from './weekScheduleTrackParts'

export type { WeekScheduleTrackProps } from './weekScheduleTrackParts'

/**
 * One day's track, midnight to midnight at 1 rem an hour, with its schedule
 * block from `start` to `end`, dragged by its edges and middle.
 *
 * The phone's: a pan that a 250 ms hold activates, so a finger that moves
 * sooner fails it and the screen (or the week, sideways) scrolls; a press
 * off the block and its grab areas fails it at once, so the screen scrolls
 * from there however long the finger rests; the moving edge in shared
 * values; a tick at the pick-up and at each snap. The block is an adjustable
 * element whose increment and decrement move it whole.
 */
export const WeekScheduleTrack = React.memo(function WeekScheduleTrack({
  day,
  label,
  start,
  end,
  off,
  readOnly,
  minuteStep,
  onDragStart,
  onDragMove,
  onDragEnd,
  onDragCancel,
  onAdjust
}: WeekScheduleTrackProps): React.ReactElement {
  const theme = useTheme()
  const styles = getTrackStyles(theme)
  const height = theme.rem(TRACK_HEIGHT_REM)
  const disabled = off || readOnly
  const drag = useBlockDrag({
    start,
    end,
    minuteStep,
    height,
    disabled,
    onDragStart,
    onDragMove,
    onDragEnd,
    onDragCancel
  })
  const track = useRef<React.ComponentRef<typeof View>>(null)
  const span = shownSpan(drag.live, start, end)
  const top = useSharedValue(pointsAt(span.start, height))
  const bottom = useSharedValue(pointsAt(span.end, height))
  useEffect(() => {
    top.value = pointsAt(span.start, height)
    bottom.value = pointsAt(span.end, height)
  }, [span.start, span.end, height, top, bottom])
  const placed = useAnimatedStyle(() => ({
    top: top.value,
    height: bottom.value - top.value
  }))
  const gesture = useTrackPan(drag, { top, bottom, height }, () => {
    lightHaptic(track.current)
  })
  // Each callback written out: the worklets Babel plugin refuses a spread
  // in a gesture hook's options. Kept while the day's on or off state and
  // the week's read-only state hold, as React Native Gesture Handler
  // reconfigures the gesture whenever its options change: a render of the
  // week, each snap of a drag, reconfigures none of its seven.
  const options = useMemo(
    () => ({
      runOnJS: true,
      enabled: !disabled,
      activateAfterLongPress: HOLD_MS,
      shouldCancelWhenOutside: false,
      onBegin: gesture.onBegin,
      onActivate: gesture.onActivate,
      onUpdate: gesture.onUpdate,
      onDeactivate: gesture.onDeactivate,
      onFinalize: gesture.onFinalize
    }),
    [disabled, gesture]
  )
  const pan = usePanGesture(options)
  return (
    <GestureDetector gesture={pan}>
      <View
        ref={track}
        testID={`week-track-${day.key}`}
        style={[styles.track, off && styles.off]}
      >
        <TrackLines theme={theme} />
        <Animated.View
          testID={`week-block-${day.key}`}
          style={[styles.block, placed]}
          {...blockAccessibility({
            label,
            day,
            span,
            step: dragStep(minuteStep),
            disabled,
            onAdjust
          })}
        />
      </View>
    </GestureDetector>
  )
})

/** The pan's callbacks, as the track gives them to `usePanGesture`. */
export interface TrackPan {
  onBegin: (event: {
    handlerTag: number
    y: number
    pointerType: PointerType
  }) => void
  onActivate: () => void
  onUpdate: (event: { translationY: number }) => void
  onDeactivate: () => void
  onFinalize: () => void
}

/**
 * The pan over a track: the press goes to an edge or the middle by where it
 * lands, a finger's edges twice a mouse's, and one that lands on neither
 * fails the pan through `fail`, so the scroll view keeps the touch; the
 * hold picks it up with a tick; each snapped change moves the block's
 * shared values and ticks; the let-go ends the drag once.
 */
export function useTrackPan(
  drag: BlockDrag,
  block: {
    top: SharedValue<number>
    bottom: SharedValue<number>
    height: number
  },
  tick: () => void,
  fail: (handlerTag: number) => void = GestureStateManager.fail.bind(
    GestureStateManager
  )
): TrackPan {
  const latest = useRef({ drag, block, tick, fail })
  latest.current = { drag, block, tick, fail }
  return useMemo(
    () => ({
      onBegin: event => {
        const pointer =
          event.pointerType === PointerType.MOUSE ||
          event.pointerType === PointerType.STYLUS
        const area = pointer ? POINTER_GRAB : TOUCH_GRAB
        // Off the block and its grab areas the pan fails now, not at the
        // hold, so a finger that rests there and then moves scrolls.
        if (!latest.current.drag.press(event.y, area))
          latest.current.fail(event.handlerTag)
      },
      onActivate: () => {
        if (latest.current.drag.begin()) latest.current.tick()
      },
      onUpdate: event => {
        const { drag: current, block: moving, tick: tickNow } = latest.current
        const next = current.move(event.translationY)
        if (next == null) return
        moving.top.value = pointsAt(next.start, moving.height)
        moving.bottom.value = pointsAt(next.end, moving.height)
        tickNow()
      },
      onDeactivate: () => {
        latest.current.drag.release()
      },
      onFinalize: () => {
        latest.current.drag.release()
      }
    }),
    []
  )
}

/** The block's props for a screen reader. */
export type BlockAccessibility = Pick<
  ViewProps,
  | 'accessible'
  | 'accessibilityRole'
  | 'accessibilityLabel'
  | 'accessibilityValue'
  | 'accessibilityActions'
  | 'onAccessibilityAction'
>

/**
 * The block for a screen reader: an adjustable element named
 * `<label>: Monday, 9:00 AM to 5:00 PM` whose increment and decrement move
 * it whole by `step`, or, on an off day or a read-only week, that named
 * image with no actions.
 */
export function blockAccessibility({
  label,
  day,
  span,
  step,
  disabled,
  onAdjust
}: {
  label: string
  day: WeekColumnDay
  span: BlockSpan
  step: number
  disabled: boolean
  onAdjust: (start: string, end: string) => void
}): BlockAccessibility {
  const start = timeOf(span.start)
  const end = timeOf(span.end)
  const name = blockName(label, day, start, end)
  if (disabled)
    return {
      accessible: true,
      accessibilityRole: 'image',
      accessibilityLabel: name
    }
  return {
    accessible: true,
    accessibilityRole: 'adjustable',
    accessibilityLabel: name,
    accessibilityValue: { text: blockTimes(start, end) },
    accessibilityActions: [{ name: 'increment' }, { name: 'decrement' }],
    onAccessibilityAction: (event: AccessibilityActionEvent) => {
      const steps = event.nativeEvent.actionName === 'increment' ? 1 : -1
      const next = shiftedSpan(span, steps, step)
      if (next.start === span.start) return
      onAdjust(timeOf(next.start), timeOf(next.end))
    }
  }
}
