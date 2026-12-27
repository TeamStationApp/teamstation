import React from 'react'
import { TextInput, type TextInputProps } from 'react-native'
import Animated, {
  interpolateColor,
  useAnimatedStyle
} from 'react-native-reanimated'

import type { Theme } from '../theme/ThemeContext'
import { startFrames } from './drawnStart'
import { useEasedValue } from './presenceMotion'

const AnimatedInput = Animated.createAnimatedComponent(TextInput)

// Android keeps a border's dashes when its style stops naming one, so each
// state names its own.
const DASHED = { borderStyle: 'dashed' as const }
const SOLID = { borderStyle: 'solid' as const }

/** The text colour `useLockedInk` eases, for any number of inputs. */
export type LockedInk = ReturnType<typeof useAnimatedStyle<{ color: string }>>

/**
 * The text colour of inputs that lock together, eased between the editable
 * and the read-only one. One serves them all, and keeps its identity.
 */
export function useLockedInk(locked: boolean, theme: Theme): LockedInk {
  const lock = useEasedValue(locked ? 1 : 0, startFrames())
  const { inputTextColor: open, secondaryTextColor: shut } = theme
  return useAnimatedStyle(
    () => ({ color: interpolateColor(lock.value, [0, 1], [open, shut]) }),
    [open, shut]
  )
}

export interface LockableInputProps extends TextInputProps {
  ref?: React.Ref<React.ComponentRef<typeof TextInput>>
  /** Read-only because something else sets the value: a dashed border. */
  locked: boolean
  /** Its text colour, from `useLockedInk` given the same `locked`. */
  ink: LockedInk
}

/**
 * A `TextInput` that can turn read-only and back while it is on the screen.
 * It stays the same native view, so it keeps its focus and its text.
 */
export function LockableInput({
  locked,
  ink,
  style,
  ...input
}: LockableInputProps): React.ReactElement {
  return (
    <AnimatedInput {...input} style={[style, locked ? DASHED : SOLID, ink]} />
  )
}
