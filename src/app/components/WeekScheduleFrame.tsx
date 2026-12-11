/* eslint-disable react/no-unused-prop-types -- a lane scaffold: lane B's body uses every prop */
import React from 'react'
import { View } from 'react-native'

import { WEEK_COLUMNS, type WeekColumnSize } from './weekScheduleDays'

/** One column's parts below its day button, top to bottom. */
export interface WeekColumnParts {
  start: React.ReactNode
  track: React.ReactNode
  end: React.ReactNode
}

export interface WeekScheduleFrameProps {
  /** The host holds the week in a card of its own: draw no card and no second `CardThemeScope`. */
  inCard: boolean
  /** Column `index` (0 is Monday … 6 Sunday, `WEEK_COLUMNS`) its day button, at the column's size. */
  renderDayButton: (index: number, size: WeekColumnSize) => React.ReactNode
  /** Column `index` its start field, track and end field, at the column's size. */
  renderColumn: (index: number, size: WeekColumnSize) => WeekColumnParts
}

/**
 * The week's card and layout: the time axis at the left, outside the sideways
 * scroll, and the seven columns in a `WideTable`, the day buttons in one row
 * above the fields.
 *
 * Scaffold for the lanes of Practice Scheduling 2: lane B replaces this body
 * (card, axis, `WideTable`, widths, insets); the props are the contract.
 */
export function WeekScheduleFrame({
  renderDayButton,
  renderColumn
}: WeekScheduleFrameProps): React.ReactElement {
  const size: WeekColumnSize = { widthRem: 8, compact: false }
  return (
    <View>
      <View testID="week-axis" />
      <View style={{ flexDirection: 'row' }}>
        {WEEK_COLUMNS.map((day, index) => (
          <View key={day.key}>{renderDayButton(index, size)}</View>
        ))}
      </View>
      <View style={{ flexDirection: 'row' }}>
        {WEEK_COLUMNS.map((day, index) => {
          const parts = renderColumn(index, size)
          return (
            <View key={day.key}>
              {parts.start}
              {parts.track}
              {parts.end}
            </View>
          )
        })}
      </View>
    </View>
  )
}
