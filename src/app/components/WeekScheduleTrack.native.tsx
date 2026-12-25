import React, { useLayoutEffect, useMemo, useRef } from 'react'
import type { AccessibilityActionEvent, View, ViewProps } from 'react-native'
import {
  GestureDetector,
  GestureStateManager,
  PointerType,
  usePanGesture
} from 'react-native-gesture-handler'
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSequence,
  withTiming
} from 'react-native-reanimated'

import { lightHaptic } from '../scoring/lightHaptic'
import { useTheme } from '../theme/ThemeContext'
import { CAPSULE_TIMING } from './capsuleMotion'
import { START_FRAMES, useDrawnStart } from './drawnStart'
import { paced, standStill } from './pacedMotion'
import { useEasedOpacity } from './presenceMotion'
import { useMotionPreference } from './useMotionPreference'
import type { WeekColumnDay } from './weekScheduleDays'
import {
  type BlockSpan,
  dragStep,
  HOLD_MS,
  POINTER_GRAB,
  shiftedSpan,
  timeOf,
  TOUCH_GRAB,
  TRACK_HEIGHT_REM
} from './weekScheduleGeometry'
import {
  type BlockDrag,
  blockFrame,
  blockName,
  blockTimes,
  getTrackStyles,
  OFF_OPACITY,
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
 * from there however long the finger rests; a tick at the pick-up and at
 * each snap. The block is drawn at a drag's snaps at once, under the finger,
 * and eases to times that change any other way; the track dims as its day
 * turns off. The block is an adjustable element whose increment and
 * decrement move it whole.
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
  const dim = useEasedOpacity(off ? OFF_OPACITY : 1, START_FRAMES)
  const frame = useBlockFrame(
    blockFrame(span, height),
    drag.live != null,
    drag.landed
  )
  const gesture = useTrackPan(drag, () => {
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
      <Animated.View
        ref={track}
        testID={`week-track-${day.key}`}
        style={[styles.track, dim]}
      >
        <TrackLines theme={theme} />
        <Animated.View
          testID={`week-block-${day.key}`}
          style={[styles.block, frame]}
          {...blockAccessibility({
            label,
            day,
            span,
            step: dragStep(minuteStep),
            disabled,
            onAdjust
          })}
        />
      </Animated.View>
    </GestureDetector>
  )
})

/** How far a held finger may stir, in points, before it drags: a snap. */
const STIR = 4

/**
 * More than a finger can drift, in points, before the hold: past 8 on
 * Android and 10 on iOS the pan fails.
 */
const DRIFT = 12

/** With Reduce Motion on, half of the block's fade out and back in. */
const HALF_FADE_MS = 80

/**
 * The block's style at `frame`. While a finger drags it (`held`) each new
 * frame is drawn at once, as is the one it is let go at (`landed`); any other change eases both edges there together,
 * from wherever they are, to a stop, once the commits that brought it are
 * drawn. With Reduce Motion on it fades out where it was and in where it goes,
 * from the middle of an ease too, should it turn on there.
 */
export function useBlockFrame(
  frame: { top: number; height: number },
  held: boolean,
  landed?: React.RefObject<boolean>
): ReturnType<
  typeof useAnimatedStyle<{ top: number; height: number; opacity: number }>
> {
  const reduced = useMotionPreference(true)
  const top = useSharedValue(frame.top)
  // Its two edges, not its height, so that one that stays put never moves.
  const bottom = useSharedValue(frame.top + frame.height)
  const shown = useSharedValue(1)
  const last = useRef(frame)
  const wasReduced = useRef(reduced)
  const start = useDrawnStart()
  useLayoutEffect(() => {
    const dropped = landed?.current === true
    if (landed != null) landed.current = false
    const from = last.current
    const turned = reduced && !wasReduced.current
    wasReduced.current = reduced
    last.current = frame
    const end = frame.top + frame.height
    if (from.top === frame.top && from.height === frame.height) {
      // Reduce Motion turned on over an ease: the block fades the rest of the
      // way.
      if (!turned || (top.value === frame.top && bottom.value === end)) return
    }
    if (held || dropped) {
      start.drop()
      top.value = frame.top
      bottom.value = end
      shown.value = 1
      return
    }
    const move = (): void => {
      if (!reduced) {
        top.value = paced(withTiming(frame.top, CAPSULE_TIMING))
        bottom.value = paced(withTiming(end, CAPSULE_TIMING))
        shown.value = paced(withTiming(1, CAPSULE_TIMING))
        return
      }
      const half = { ...CAPSULE_TIMING, duration: HALF_FADE_MS }
      const jump = { ...CAPSULE_TIMING, duration: 0 }
      // Never reduced themselves: a reduced delay is skipped, and the block
      // would jump before it faded out.
      shown.value = paced(
        withSequence(
          ReduceMotion.Never,
          withTiming(0, half),
          withTiming(1, half)
        )
      )
      top.value = paced(
        withDelay(HALF_FADE_MS, withTiming(frame.top, jump), ReduceMotion.Never)
      )
      bottom.value = paced(
        withDelay(HALF_FADE_MS, withTiming(end, jump), ReduceMotion.Never)
      )
    }
    standStill(top, bottom, shown)
    start.begin(START_FRAMES, move)
  }, [frame, held, landed, reduced, top, bottom, shown, start])
  return useAnimatedStyle(() => ({
    top: top.value,
    height: bottom.value - top.value,
    opacity: shown.value
  }))
}

/** Where a pan event is; with more fingers down, their average. */
export interface TrackTouch {
  /** Points down the track. */
  y: number
  /** Points down the window. */
  absoluteY: number
  /** None, on iOS, once the last finger has lifted. */
  numberOfPointers: number
}

/** The pan's callbacks, as the track gives them to `usePanGesture`. */
export interface TrackPan {
  onBegin: (
    event: TrackTouch & { handlerTag: number; pointerType: PointerType }
  ) => void
  onActivate: (event: TrackTouch) => void
  onUpdate: (event: TrackTouch) => void
  onDeactivate: (event: TrackTouch & { canceled: boolean }) => void
  onFinalize: () => void
}

/**
 * The pan over a track: the press goes to an edge or the middle by where it
 * lands, a finger's edges twice a mouse's, and one that lands on neither
 * fails the pan through `fail`, so the scroll view keeps the touch; the
 * hold picks it up with a tick; each snapped change (which the drag's
 * `live` times draw) ticks; the let-go ends the drag once.
 *
 * The drag's travel is the finger's own in the window, where the page may
 * move the track under it, and from the press: on iOS the pan's
 * `translationY` leaves out the first of it. None of it counts until the
 * finger leaves where the hold picked the block up, so that a hold and a
 * let-go change nothing. The let-go's place counts too: a drag quick and
 * short enough gives no update before it. A finger that joins or leaves
 * moves the average, and not the drag.
 */
export function useTrackPan(
  drag: BlockDrag,
  tick: () => void,
  fail: (handlerTag: number) => void = GestureStateManager.fail.bind(
    GestureStateManager
  )
): TrackPan {
  const latest = useRef({ drag, tick, fail })
  latest.current = { drag, tick, fail }
  const finger = useRef({ at: 0, numberOfPointers: 1, travel: 0 })
  // The travel at which the hold picked the block up, until the finger
  // leaves there.
  const rest = useRef<number | undefined>(undefined)
  return useMemo(() => {
    const travelTo = (at: number, numberOfPointers: number): number => {
      const last = finger.current
      const same = numberOfPointers === last.numberOfPointers
      const travel = same ? last.travel + at - last.at : last.travel
      finger.current = { at, numberOfPointers, travel }
      return travel
    }
    const follow = (at: number, numberOfPointers: number): void => {
      const travel = travelTo(at, numberOfPointers)
      if (rest.current != null) {
        if (Math.abs(travel - rest.current) < STIR) return
        rest.current = undefined
      }
      if (latest.current.drag.move(travel) != null) latest.current.tick()
    }
    return {
      onBegin: event => {
        const pointer =
          event.pointerType === PointerType.MOUSE ||
          event.pointerType === PointerType.STYLUS
        const area = pointer ? POINTER_GRAB : TOUCH_GRAB
        const { y, absoluteY, numberOfPointers } = event
        finger.current = { at: absoluteY, numberOfPointers, travel: 0 }
        // Off the block and its grab areas the pan fails now, not at the
        // hold, so a finger that rests there and then moves scrolls.
        if (!latest.current.drag.press(y, area))
          latest.current.fail(event.handlerTag)
      },
      onActivate: ({ absoluteY, numberOfPointers }) => {
        const drift = travelTo(absoluteY, numberOfPointers)
        // Further is another finger in the first one's place.
        if (Math.abs(drift) > DRIFT) finger.current.travel = 0
        rest.current = finger.current.travel
        if (latest.current.drag.begin()) latest.current.tick()
      },
      onUpdate: ({ absoluteY, numberOfPointers }) => {
        follow(absoluteY, numberOfPointers)
      },
      onDeactivate: ({ absoluteY, numberOfPointers, canceled }) => {
        if (!canceled) follow(absoluteY, Math.max(numberOfPointers, 1))
        latest.current.drag.release()
      },
      onFinalize: () => {
        latest.current.drag.release()
      }
    }
  }, [])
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
