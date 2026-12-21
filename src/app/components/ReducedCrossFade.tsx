import React, { useEffect, useRef } from 'react'
import type { StyleProp, ViewStyle } from 'react-native'
import Animated from 'react-native-reanimated'

import { FADE_IN, FADE_OUT } from './presenceMotion'
import { useMotionPreference } from './useMotionPreference'

/**
 * With Reduce Motion on, what it holds is drawn anew when `shows` changes:
 * the old fades out over the page where it stood as the new fades in where it
 * stands. So a change of size inside it never moves what it holds below at
 * full opacity. With motion on it stands as it is, and what it holds eases
 * its own changes (`Reveal`), moving what is below them.
 */
export function ReducedCrossFade({
  shows,
  style,
  testID,
  children
}: {
  /**
   * What it shows, as a key: with Reduce Motion on, a change of it is a
   * cross-fade.
   */
  shows: string
  style?: StyleProp<ViewStyle>
  testID?: string
  children: React.ReactNode
}): React.ReactElement {
  const reduced = useMotionPreference(true)
  // Drawn once already: only what takes its place later fades in.
  const drawn = useRef(false)
  useEffect(() => {
    drawn.current = true
  }, [])
  return (
    <Animated.View
      key={reduced ? `reduced ${shows}` : 'moving'}
      entering={reduced && drawn.current ? FADE_IN : undefined}
      exiting={reduced ? FADE_OUT : undefined}
      style={style}
      testID={testID}
    >
      {children}
    </Animated.View>
  )
}
