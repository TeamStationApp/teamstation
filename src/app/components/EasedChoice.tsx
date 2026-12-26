import React from 'react'
import {
  Pressable,
  type PressableProps,
  type StyleProp,
  type TextStyle,
  type ViewStyle
} from 'react-native'
import Animated, {
  type AnimatedStyle,
  interpolateColor,
  useAnimatedStyle
} from 'react-native-reanimated'

import { clearOf, useEasedToggle } from './easedToggle'

const AnimatedPressable = Animated.createAnimatedComponent(Pressable)

/** A colour while it is not chosen, and while it is. */
export type ChoiceColors = readonly [off: string, on: string]

export interface EasedChoiceProps extends Omit<PressableProps, 'style'> {
  /** Whether it is chosen. */
  on: boolean
  /** Its fill; `transparent` for one that has none while it is not chosen. */
  fill: ChoiceColors
  /** Its border, where it has one that changes. */
  edge?: ChoiceColors
  /** Its words, in the colours `ink` gives them; or its `children`. */
  label?: string
  ink?: ChoiceColors
  style?: StyleProp<AnimatedStyle<ViewStyle>>
  labelStyle?: StyleProp<TextStyle>
  children?: React.ReactNode
}

/**
 * A choice that eases as it is made or taken back (`ui-state-animation`): a
 * pill, a chip or a row whose fill, border and words go from one colour to
 * the other from one value, on the UI thread. What it says to a screen reader
 * is the caller's, and changes at the press.
 */
export function EasedChoice(props: EasedChoiceProps): React.ReactElement {
  const {
    on,
    fill,
    edge = NONE,
    label,
    ink = NONE,
    style,
    labelStyle,
    children,
    ...pressable
  } = props
  const chosen = useEasedToggle(on)
  const fills = solid(fill)
  // Asked here: on a phone the worklet gets copies, and no copy is `NONE`.
  const edged = edge !== NONE
  const box = useAnimatedStyle(
    () => ({
      backgroundColor: interpolateColor(chosen.value, [0, 1], fills),
      ...(edged
        ? { borderColor: interpolateColor(chosen.value, [0, 1], [...edge]) }
        : {})
    }),
    [...fills, ...edge, edged]
  )
  const words = useAnimatedStyle(
    () => ({ color: interpolateColor(chosen.value, [0, 1], [...ink]) }),
    [...ink]
  )
  return (
    <AnimatedPressable {...pressable} style={[style, box]}>
      {label != null && (
        <Animated.Text style={[labelStyle, words]}>{label}</Animated.Text>
      )}
      {children}
    </AnimatedPressable>
  )
}

const NONE: ChoiceColors = ['transparent', 'transparent']

/** The two fills, a missing one drawn as the other at no opacity. */
function solid([off, on]: ChoiceColors): [string, string] {
  return [
    off === 'transparent' ? clearOf(on) : off,
    on === 'transparent' ? clearOf(off) : on
  ]
}
