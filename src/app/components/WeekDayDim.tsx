import React from 'react'
import Animated from 'react-native-reanimated'

import { startFrames } from './drawnStart'
import { useEasedOpacity } from './presenceMotion'
import { OFF_OPACITY } from './weekScheduleTrackParts'

export interface WeekDayDimProps {
  /** The day is off: what is inside is greyed. */
  off: boolean
  children: React.ReactNode
}

/**
 * A day's start or end field, which dims as its day turns off and brightens
 * as it turns on.
 */
export function WeekDayDim({
  off,
  children
}: WeekDayDimProps): React.ReactElement {
  const dim = useEasedOpacity(off ? OFF_OPACITY : 1, startFrames())
  return <Animated.View style={dim}>{children}</Animated.View>
}
