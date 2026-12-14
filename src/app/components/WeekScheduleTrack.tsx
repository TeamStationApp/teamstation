import React, { useEffect, useRef } from 'react'
import { View, type ViewStyle } from 'react-native'

import { useTheme } from '../theme/ThemeContext'
import {
  HOLD_MS,
  HOLD_TOLERANCE,
  POINTER_GRAB,
  resizeZones,
  timeOf,
  TOUCH_GRAB,
  TRACK_HEIGHT_REM
} from './weekScheduleGeometry'
import {
  blockFrame,
  blockName,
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
 * The web's: no gesture handler, whose view would refuse the browser's
 * scroll, but pointer events followed on the window, as the Tess divider
 * follows its drag. A mouse or pen drags at once; a finger after a 250 ms
 * hold that strays no more than 10 points, so a flick over the week still
 * scrolls it. The block is a named image, and the fields make every edit by
 * keyboard. `.native.tsx` drags with a pan.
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
  onDragCancel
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
  /** Stops following the press: a let-go, or a cancel when `cancel`. */
  const stop = useRef<((cancel?: boolean) => void) | undefined>(undefined)
  useEffect(() => () => stop.current?.(), [])
  useEffect(() => {
    if (disabled) stop.current?.(true)
  }, [disabled])

  // A finger's press stays on the track, and once a hold has picked the block
  // up the finger drags it rather than scrolling the page. A click listener of
  // its own makes the track a tap target to Chrome's touch adjustment, which
  // otherwise moves a press near the time field under or over the track onto
  // the field: an edge at midnight could not be taken. Its `touchmove`
  // listener blocks from the moment the track can drag, as a browser may
  // settle at a touch's start whether its moves can be cancelled, and cancels
  // one only while held. An off day's track, or a read-only week's, has none,
  // so a flick that starts on it scrolls at once, without waiting on the page.
  const node = useRef<React.ComponentRef<typeof View>>(null)
  const holding = useRef(false)
  useEffect(() => {
    const track = node.current as unknown as HTMLElement
    const tap = (): void => {
      // The pointer handler takes the press.
    }
    track.addEventListener('click', tap)
    return () => {
      track.removeEventListener('click', tap)
    }
  }, [])
  useEffect(() => {
    if (disabled) return
    const track = node.current as unknown as HTMLElement
    const keep = (moved: TouchEvent): void => {
      if (holding.current && moved.cancelable) moved.preventDefault()
    }
    track.addEventListener('touchmove', keep, { passive: false })
    return () => {
      track.removeEventListener('touchmove', keep)
    }
  }, [disabled])

  /** A press at `x`, `y` in the window, followed there until it lets go. */
  const follow = (x: number, y: number, touch: boolean): void => {
    stop.current?.()
    let held = !touch
    const move = (moved: PointerEvent): void => {
      if (held) drag.move(moved.clientY - y)
      // A resting finger sends small moves; a flick goes further.
      else if (
        Math.hypot(moved.clientX - x, moved.clientY - y) > HOLD_TOLERANCE
      )
        cleanUp(false)
    }
    const letGo = (): void => {
      cleanUp(false)
    }
    const pickUp = (): void => {
      held = true
      holding.current = touch
      drag.begin()
    }
    const timer = touch ? setTimeout(pickUp, HOLD_MS) : undefined
    const cleanUp = (cancel = false): void => {
      clearTimeout(timer)
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', letGo)
      window.removeEventListener('pointercancel', letGo)
      holding.current = false
      stop.current = undefined
      if (cancel) drag.cancel()
      else drag.release()
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', letGo)
    window.addEventListener('pointercancel', letGo)
    stop.current = cleanUp
    if (!touch) pickUp()
  }

  const span = shownSpan(drag.live, start, end)
  const frame = blockFrame(span, height)
  const zones = resizeZones({
    top: frame.top,
    bottom: frame.top + frame.height,
    height
  })
  const cursor: ViewStyle | undefined = disabled
    ? undefined
    : ({
        cursor: drag.grab === 'middle' ? 'grabbing' : 'grab'
      } as unknown as ViewStyle)
  return (
    <View
      ref={node}
      testID={`week-track-${day.key}`}
      style={[styles.track, styles.pans, off && styles.off]}
      onPointerDown={event => {
        if (disabled) return
        const { button, isPrimary, pointerType, clientX, clientY } =
          event.nativeEvent as unknown as {
            button?: number
            isPrimary?: boolean
            pointerType?: string
            clientX: number
            clientY: number
          }
        // The primary button, a finger or a pen, and not a second finger.
        if (button !== 0 || isPrimary === false) return
        const touch = pointerType === 'touch'
        const top = (
          event.currentTarget as unknown as HTMLElement
        ).getBoundingClientRect().top
        if (!drag.press(clientY - top, touch ? TOUCH_GRAB : POINTER_GRAB))
          return
        // No text selected while a mouse drags; a finger keeps its scroll
        // until the hold picks the block up.
        if (!touch) event.preventDefault()
        follow(clientX, clientY, touch)
      }}
    >
      <TrackLines theme={theme} />
      <View
        testID={`week-block-${day.key}`}
        role="img"
        aria-label={blockName(label, day, timeOf(span.start), timeOf(span.end))}
        style={[styles.block, styles.pans, frame, cursor]}
      />
      {!disabled && (
        <>
          <View style={[styles.zone, styles.pans, zones.top]} />
          <View style={[styles.zone, styles.pans, zones.bottom]} />
        </>
      )}
    </View>
  )
})
