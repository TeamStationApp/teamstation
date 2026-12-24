import React, { useEffect, useState } from 'react'
import { View } from 'react-native'
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { EASE_OUT, withFirstFrameTiming } from '../components/presenceMotion'
import { useMotionPreference } from '../components/useMotionPreference'
import { RosterGrip } from './RosterDrag'

/** The grip column's width once it has slid in. */
export const GRIP_WIDTH = 36

/** How long the grip takes to slide in, and the shorter way out. */
const SHOW_MS = 200
const HIDE_MS = 160

export interface SortGripProps {
  /** On while its list is sorted: it slides in; off, it slides out. */
  shown: boolean
  /** The grip's accessible name, e.g. "Drag 12U". */
  label: string
  color: string
}

/**
 * A sorted row's drag handle, left of its content. It grows from no width as
 * it fades in, and shrinks back as it fades out, so the row content beside it
 * in a `flexDirection: 'row'` slides over with it rather than jumping. Under
 * Reduce Motion it is simply there, or gone. Hidden, it draws no grip, so
 * nothing reads or picks up a row outside Sort.
 */
export function SortGrip({
  shown,
  label,
  color
}: SortGripProps): React.ReactElement {
  const reduced = useMotionPreference(true)
  const progress = useSharedValue(shown && reduced ? 1 : 0)
  /** The grip is drawn while shown, and while it slides out. */
  const [drawn, setDrawn] = useState(shown)
  if (shown && !drawn) setDrawn(true)
  useEffect(() => {
    const target = shown ? 1 : 0
    if (reduced) {
      progress.value = target
      if (!shown) setDrawn(false)
      return
    }
    // From the frame that first draws it: the change to or from Sort draws
    // every row again, and an ease timed from the render would be nearly over
    // by then, and be seen as a jump.
    progress.value = withFirstFrameTiming(
      target,
      {
        duration: shown ? SHOW_MS : HIDE_MS,
        easing: EASE_OUT,
        reduceMotion: ReduceMotion.Never
      },
      finished => {
        'worklet'
        if (finished === true && !shown) scheduleOnRN(setDrawn, false)
      }
    )
  }, [shown, reduced, progress])
  const style = useAnimatedStyle(() => ({
    width: GRIP_WIDTH * progress.value,
    opacity: progress.value
  }))
  return (
    <Animated.View
      testID="sort-grip"
      pointerEvents={shown ? 'auto' : 'none'}
      accessibilityElementsHidden={!shown}
      importantForAccessibility={shown ? 'auto' : 'no-hide-descendants'}
      aria-hidden={!shown}
      style={[{ alignSelf: 'stretch', overflow: 'hidden' }, style]}
    >
      {/* Its padding inside the eased width, which clips it: a padded view
          can never be narrower than its padding. */}
      <View
        style={{
          flex: 1,
          width: GRIP_WIDTH,
          justifyContent: 'center',
          paddingLeft: 16,
          paddingVertical: 10
        }}
      >
        {drawn && <RosterGrip label={label} color={color} />}
      </View>
    </Animated.View>
  )
}
