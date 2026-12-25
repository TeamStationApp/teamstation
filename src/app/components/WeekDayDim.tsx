import React from 'react'
import { View } from 'react-native'

import { OFF_OPACITY } from './weekScheduleTrackParts'

export interface WeekDayDimProps {
  /** The day is off: what is inside is greyed. */
  off: boolean
  children: React.ReactNode
}

const GREYED = { opacity: OFF_OPACITY }

/** A day's start or end field, greyed while its day is off. */
export function WeekDayDim({
  off,
  children
}: WeekDayDimProps): React.ReactElement {
  return <View style={off && GREYED}>{children}</View>
}
