import React, { useEffect, useRef } from 'react'
import { View } from 'react-native'
import Animated, {
  ReduceMotion,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import { ButtonIcon } from '../components/ButtonIcon'
import { CrossFade } from '../components/CrossFade'
import { EASE_OUT } from '../components/presenceMotion'
import { useMotionPreference } from '../components/useMotionPreference'
import { useTheme } from '../theme/ThemeContext'

// As long as the section it opens takes to grow or shrink (`Reveal`).
const TURN = {
  duration: 220,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}

/** How far a section's chevron has turned, 0 to 1, as the section opens. */
export function useTurn(open: boolean): SharedValue<number> {
  const turn = useSharedValue(open ? 1 : 0)
  const was = useRef(open)
  useEffect(() => {
    if (was.current === open) return
    was.current = open
    turn.value = withTiming(open ? 1 : 0, TURN)
  }, [open, turn])
  return turn
}

/**
 * The chevron of a section that opens under it: it points at the title's end
 * while the section is closed and down while it is open, a quarter turn both
 * ways. With Reduce Motion on nothing turns: its two directions cross-fade.
 */
export function TurningChevron({
  open,
  turn
}: {
  open: boolean
  /** From `useTurn`, so that one drawn as it turns goes on from there. */
  turn: SharedValue<number>
}): React.ReactElement {
  const color = useTheme().secondaryTextColor
  const reduced = useMotionPreference(true)
  const turning = useAnimatedStyle(() => ({
    transform: [{ rotate: `${turn.value * 90}deg` }]
  }))
  const icon = <ButtonIcon name="chevron_right" size={1} color={color} />
  if (!reduced)
    return (
      <Animated.View testID="Tess chevron" style={turning}>
        {icon}
      </Animated.View>
    )
  return (
    <CrossFade of={open ? 'open' : 'closed'}>
      <View testID="Tess chevron" style={open && DOWN}>
        {icon}
      </View>
    </CrossFade>
  )
}

const DOWN = { transform: [{ rotate: '90deg' }] }
