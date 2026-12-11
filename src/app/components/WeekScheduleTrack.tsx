/* eslint-disable react/no-unused-prop-types -- a lane scaffold: lane B's body uses every prop */
import React from 'react'
import { View } from 'react-native'

import type { WeekColumnDay } from './weekScheduleDays'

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
  /** An adjustable increment or decrement on native: the whole block moved one step. */
  onAdjust: (start: string, end: string) => void
}

/**
 * One day's track, midnight to midnight at 1 rem an hour, with its schedule
 * block from `start` to `end`, dragged by its edges and middle.
 *
 * Scaffold for the lanes of Practice Scheduling 2: lane B replaces this body
 * (lines, block, grab areas, drag, snapping, feedback, accessibility); the
 * props and the test ids are the contract.
 */
export function WeekScheduleTrack({
  day
}: WeekScheduleTrackProps): React.ReactElement {
  return (
    <View testID={`week-track-${day.key}`}>
      <View testID={`week-block-${day.key}`} />
    </View>
  )
}
