import React from 'react'
import Animated from 'react-native-reanimated'

import { START_FRAMES } from './drawnStart'
import { useEasedOpacity } from './presenceMotion'
import type { WeekDayDimProps } from './WeekDayDim'
import { OFF_OPACITY } from './weekScheduleTrackParts'

/**
 * A day's start or end field, which dims as its day turns off and brightens
 * as it turns on, along with the day's track.
 */
export function WeekDayDim({
  off,
  children
}: WeekDayDimProps): React.ReactElement {
  const dim = useEasedOpacity(off ? OFF_OPACITY : 1, START_FRAMES)
  return <Animated.View style={dim}>{children}</Animated.View>
}
