import React, { useEffect, useMemo, useRef, useState } from 'react'
import { View, type ViewStyle } from 'react-native'

import { clockLabel } from '../../common/clockText'
import { cacheStyles, type Theme } from '../theme/ThemeContext'
import type { WeekColumnDay } from './weekScheduleDays'
import {
  type BlockGrab,
  type BlockSpan,
  DAY_MINUTES,
  draggedSpan,
  dragStep,
  grabAt,
  minutesFor,
  minutesOf,
  pointsAt,
  timeOf,
  TRACK_HEIGHT_REM
} from './weekScheduleGeometry'

/** The track's props, the same on the web and the phone. */
export interface WeekScheduleTrackProps {
  day: WeekColumnDay
  /** The week's label, for the block's accessible name `<label>: Monday, 9:00 AM to 5:00 PM`. */
  label: string
  /** "HH:MM", 00:00 to 23:55 (23:30 on practice hours). */
  start: string
  /** "HH:MM", after `start`; "24:00" is midnight at the day's end. */
  end: string
  /** The day is off: the track and block are greyed and take no press. */
  off: boolean
  /** No drag and no adjustable actions. */
  readOnly: boolean
  /** The editor's step: drags snap to 15 minutes, or 30 when this is 30. */
  minuteStep: 5 | 30
  /** A drag has picked the block up (after the hold on touch, at once for a mouse or pen). */
  onDragStart: () => void
  /** Each snapped step of a drag, so the fields follow it. */
  onDragMove: (start: string, end: string) => void
  /** The drag let go, with its final times; nothing moved when they equal the times it started from. */
  onDragEnd: (start: string, end: string) => void
  /**
   * The drag let go because its day turned off or the week turned read-only:
   * a cancel, which keeps nothing and starts no change of its own.
   */
  onDragCancel: () => void
  /** An adjustable increment or decrement on native: the whole block moved one step. */
  onAdjust: (start: string, end: string) => void
}

/** What the web's and the phone's tracks share of their props. */
export interface BlockDragOptions {
  start: string
  end: string
  minuteStep: 5 | 30
  /** The track's height in points. */
  height: number
  /** The day is off or the week read-only: a drag in progress lets go. */
  disabled: boolean
  onDragStart: () => void
  onDragMove: (start: string, end: string) => void
  onDragEnd: (start: string, end: string) => void
  onDragCancel: () => void
}

export interface BlockDrag {
  /**
   * A press `y` points down the track, its edges' areas `area` points tall:
   * whether it landed on an edge or the middle.
   */
  press: (y: number, area: number) => boolean
  /** The hold, or a mouse at once, picks up what was pressed: whether it did. */
  begin: () => boolean
  /**
   * The pointer has travelled `points` down the track since the press: the
   * block's new times when that changed them, after `onDragMove`.
   */
  move: (points: number) => BlockSpan | undefined
  /** Let go: a drag that began ends, once; a press that did not is forgotten. */
  release: () => void
  /**
   * Let go because the track can no longer drag: a drag that began is
   * cancelled, once, without ending; a press that did not is forgotten.
   */
  cancel: () => void
  /** What the drag in progress has picked up. */
  grab: BlockGrab | undefined
  /** The block's times while a drag has moved it. */
  live: BlockSpan | undefined
  /**
   * Whether the render to come draws the times a drag was let go at, the
   * ones it was picked up at included: true from the let-go until its reader
   * sets it back.
   */
  landed: React.RefObject<boolean>
}

/**
 * The drag the web's pointer handlers and the phone's pan share: where a
 * press lands, the pick-up, each snapped change and the one let-go (a
 * cancel, when it lets go at the times it picked up). The
 * moving edge follows the pointer's travel from where the press landed,
 * from the times the block had then.
 */
export function useBlockDrag(options: BlockDragOptions): BlockDrag {
  const latest = useRef(options)
  latest.current = options
  const pressed = useRef<{ grab: BlockGrab; from: BlockSpan } | undefined>(
    undefined
  )
  const last = useRef<BlockSpan | undefined>(undefined)
  const landed = useRef(false)
  const [grab, setGrab] = useState<BlockGrab>()
  const [live, setLive] = useState<BlockSpan>()
  const drag = useMemo(() => {
    /** Forgets the press and the drag: the drag's last times, if it began. */
    const drop = (): BlockSpan | undefined => {
      const held = last.current
      pressed.current = undefined
      last.current = undefined
      if (held != null) {
        setGrab(undefined)
        setLive(undefined)
      }
      return held
    }
    // A drag let go at the times it was picked up from changes nothing, so
    // it ends as a cancel does: the day keeps what it has, and a time typed,
    // or the host's change, during a still hold stands.
    const release = (): void => {
      const from = pressed.current?.from
      const still =
        from != null &&
        last.current?.start === from.start &&
        last.current.end === from.end
      const ended = drop()
      if (ended == null) return
      landed.current = true
      if (still) latest.current.onDragCancel()
      else latest.current.onDragEnd(timeOf(ended.start), timeOf(ended.end))
    }
    const cancel = (): void => {
      if (drop() != null) latest.current.onDragCancel()
    }
    return {
      press: (y: number, area: number): boolean => {
        if (last.current != null) return false
        const { start, end, height } = latest.current
        const from = { start: minutesOf(start), end: minutesOf(end) }
        const taken = grabAt(y, {
          top: pointsAt(from.start, height),
          bottom: pointsAt(from.end, height),
          height,
          area
        })
        pressed.current = taken == null ? undefined : { grab: taken, from }
        return taken != null
      },
      begin: (): boolean => {
        const press = pressed.current
        if (press == null || last.current != null) return false
        last.current = press.from
        setGrab(press.grab)
        latest.current.onDragStart()
        return true
      },
      move: (points: number): BlockSpan | undefined => {
        const press = pressed.current
        const before = last.current
        if (press == null || before == null) return undefined
        const { height, minuteStep } = latest.current
        const next = draggedSpan(
          press.grab,
          press.from,
          minutesFor(points, height),
          dragStep(minuteStep)
        )
        if (next.start === before.start && next.end === before.end)
          return undefined
        last.current = next
        setLive(next)
        latest.current.onDragMove(timeOf(next.start), timeOf(next.end))
        return next
      },
      release,
      cancel
    }
  }, [])
  // An off day or a read-only week takes no drag, so one in progress when
  // the day turns off, or the week turns read-only, is cancelled: the day's
  // times are not put back, nor a change the host refused saved again.
  useEffect(() => {
    if (options.disabled) drag.cancel()
  }, [options.disabled, drag])
  return { ...drag, grab, live, landed }
}

/** The block's accessible name: `Hours: Monday, 9:00 AM to 5:00 PM`. */
export function blockName(
  label: string,
  day: WeekColumnDay,
  start: string,
  end: string
): string {
  return `${label}: ${day.name}, ${blockTimes(start, end)}`
}

/** The block's times as a screen reader reads them. */
export function blockTimes(start: string, end: string): string {
  return `${clockLabel(start)} to ${clockLabel(end)}`
}

/**
 * The half hours down a day: each starts a box down to the hour after it,
 * so 24 boxes draw the day's 47 lines (all but midnight, at the track's top
 * and foot).
 */
const HALF_HOURS = Array.from({ length: 24 }, (_, index) => index * 60 + 30)

/**
 * Each box's place down a track and its height, by its half hour's minutes:
 * one sheet per theme. A box is one point taller than its half hour, so its
 * bottom border lies on the hour's row. 11:30 PM's has no hour below it, and
 * its line crosses the track's rounded foot, so it is one point of the line
 * colour at half opacity, as every line was: the corners clip it to the same
 * pixels.
 */
const getLineBoxes = cacheStyles((theme: Theme) => {
  const height = theme.rem(TRACK_HEIGHT_REM)
  return Object.fromEntries(
    HALF_HOURS.map(minutes => {
      const top = pointsAt(minutes, height)
      return [
        String(minutes),
        minutes + 30 < DAY_MINUTES
          ? { top, height: pointsAt(minutes + 30, height) - top + 1 }
          : {
              top,
              height: 1,
              borderTopWidth: 0,
              borderBottomWidth: 0,
              backgroundColor: theme.inputBorderColor,
              opacity: 0.5
            }
      ]
    })
  )
})

/**
 * `#RRGGBB` at half its alpha: a line in it shows as one in the colour at
 * `opacity: 0.5` did. Any other form is returned as it is.
 */
export function halfAlpha(color: string): string {
  const hex = /^#([0-9A-Fa-f]{2})([0-9A-Fa-f]{2})([0-9A-Fa-f]{2})$/.exec(color)
  if (hex == null) return color
  const [red, green, blue] = hex.slice(1).map(part => parseInt(part, 16))
  return `rgba(${red}, ${green}, ${blue}, 0.5)`
}

/**
 * A line across the track at each hour and, fainter, each half hour, over
 * the track and under the block: each a one-point border on a whole point,
 * the half hour's the top of its box and the hour's the bottom. They depend
 * on the theme alone, so a track's render (each snap of a drag, each
 * keystroke in the week) draws none of them again.
 */
export const TrackLines = React.memo(function TrackLines({
  theme
}: {
  theme: Theme
}): React.ReactElement {
  const styles = getTrackStyles(theme)
  const boxes = getLineBoxes(theme)
  return (
    <>
      {HALF_HOURS.map(minutes => (
        <View key={minutes} style={[styles.line, boxes[String(minutes)]]} />
      ))}
    </>
  )
})

/** The block's top and height in points on a track `height` tall. */
export function blockFrame(
  span: BlockSpan,
  height: number
): { top: number; height: number } {
  const top = pointsAt(span.start, height)
  return { top, height: pointsAt(span.end, height) - top }
}

/** The times the block shows: the drag's while it moves them, else its own. */
export function shownSpan(
  live: BlockSpan | undefined,
  start: string,
  end: string
): BlockSpan {
  return live ?? { start: minutesOf(start), end: minutesOf(end) }
}

/** A day of 24 hours at 1 rem an hour. */
export const DAY_HOURS = DAY_MINUTES / 60

/** How an off day's track and fields are drawn: `Button`'s `inert`. */
export const OFF_OPACITY = 0.5

export const getTrackStyles = cacheStyles((theme: Theme) => ({
  track: {
    height: theme.rem(DAY_HOURS),
    alignSelf: 'stretch' as const,
    backgroundColor: theme.defaultBorderColor,
    borderRadius: theme.rem(theme.radiusRem),
    overflow: 'hidden' as const
  },
  // An off day's track and block, greyed.
  off: { opacity: OFF_OPACITY },
  // A box from a half hour to the hour after it (`getLineBoxes`).
  line: {
    position: 'absolute' as const,
    pointerEvents: 'none' as const,
    left: 0,
    right: 0,
    borderTopWidth: 1,
    borderTopColor: halfAlpha(theme.inputBorderColor),
    borderBottomWidth: 1,
    borderBottomColor: theme.inputBorderColor
  },
  block: {
    position: 'absolute' as const,
    left: 0,
    right: 0,
    backgroundColor: theme.scoreActionColor,
    borderRadius: theme.rem(theme.radiusSmallRem)
  },
  // The web's: a flick that starts on the track scrolls the page or the
  // week, and a drag selects no text.
  pans: {
    touchAction: 'pan-x pan-y',
    userSelect: 'none'
  } as unknown as ViewStyle,
  zone: {
    position: 'absolute' as const,
    left: 0,
    right: 0,
    cursor: 'row-resize'
  } as unknown as ViewStyle
}))
