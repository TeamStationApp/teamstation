<<<<<<< origin/develop
import React, { useEffect, useRef, useState } from 'react'
=======
import React from 'react'
>>>>>>> paul/schedulingImprovements
import {
  type NativeSyntheticEvent,
  Platform,
  Pressable,
  Text,
  View
} from 'react-native'
import Animated, {
  interpolateColor,
  useAnimatedStyle
} from 'react-native-reanimated'

import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { ButtonIcon } from './ButtonIcon'
<<<<<<< origin/develop
import { EASE_OUT } from './presenceMotion'
import { useMotionPreference } from './useMotionPreference'
=======
import { useTick } from './useTick'

/** The fill and border of a ticked box. */
const TICKED = '#1565C0'
/** The same blue with no alpha: the fill passes through no grey. */
const UNTICKED_FILL = 'rgba(21, 101, 192, 0)'
>>>>>>> paul/schedulingImprovements

export interface CheckboxModifiers {
  shiftKey?: boolean
  ctrlKey?: boolean
  metaKey?: boolean
}
export interface CheckboxProps {
  label: string
  checked: boolean
  onPress: (modifiers?: CheckboxModifiers) => void
  disabled?: boolean
  hideLabel?: boolean
}

/** List selection: a 24-point square with a 48-point touch target. */
export function Checkbox({
  label,
  checked,
  onPress,
  disabled = false,
  hideLabel = false
}: CheckboxProps): React.ReactElement {
  const theme = useTheme()
  const s = getStyles(theme)
<<<<<<< origin/develop
=======
  // Its first draw stands; a tick fades the fill, border and mark in, an
  // untick out.
  const { progress, marked } = useTick(checked)
  const unticked = theme.secondaryTextColor
  const boxStyle = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(
      progress.value,
      [0, 1],
      [UNTICKED_FILL, TICKED]
    ),
    borderColor: interpolateColor(progress.value, [0, 1], [unticked, TICKED])
  }))
  const markStyle = useAnimatedStyle(() => ({ opacity: progress.value }))
>>>>>>> paul/schedulingImprovements
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={label}
      accessibilityState={{ checked, disabled }}
      aria-checked={checked}
      aria-disabled={disabled}
      disabled={disabled}
      onPress={event => {
        onPress((event.nativeEvent ?? event) as CheckboxModifiers)
      }}
      {...(Platform.OS === 'web'
        ? {
            onKeyDown: (event: NativeSyntheticEvent<unknown>) => {
              const key = event as unknown as {
                key?: string
                repeat?: boolean
              } & CheckboxModifiers
              if (key.key === ' ') {
                event.preventDefault()
                if (!disabled && key.repeat !== true) onPress(key)
              }
            }
          }
        : {})}
      style={[s.target, disabled && s.disabled]}
    >
      <View style={s.hitArea}>
        <Square checked={checked} />
      </View>
      {!hideLabel && <Text style={s.label}>{label}</Text>}
    </Pressable>
  )
}

const FILL = '#1565C0'
/** The same fill, not there: a box that is off shows what is behind it. */
const NO_FILL = 'rgba(21, 101, 192, 0)'

// The box picks its motion from the viewer's setting (`useMotionPreference`),
// so Reanimated's own reading of it must not skip it as well.
const ON = { duration: 160, easing: EASE_OUT, reduceMotion: ReduceMotion.Never }
const OFF = {
  duration: 120,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}

/**
 * The box and its mark. As it is checked the fill and border ease to blue
 * and the mark fades and grows in; unchecked, the same way back, quicker.
 * With Reduce Motion on the mark only fades. First drawn, it stands as it is.
 */
function Square({ checked }: { checked: boolean }): React.ReactElement {
  const theme = useTheme()
  const s = getStyles(theme)
  const reduced = useMotionPreference(true)
  const still = useSharedValue(reduced)
  const on = useSharedValue(checked ? 1 : 0)
  // The mark is drawn while it is there, and until it has faded out.
  const [marked, setMarked] = useState(checked)
  if (checked && !marked) setMarked(true)
  const was = useRef(checked)
  useEffect(() => {
    still.value = reduced
  }, [reduced, still])
  useEffect(() => {
    if (was.current === checked) return
    was.current = checked
    on.value = withTiming(checked ? 1 : 0, checked ? ON : OFF, done => {
      if (done === true && !checked) scheduleOnRN(setMarked, false)
    })
  }, [checked, on])
  const off = theme.secondaryTextColor
  const box = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(on.value, [0, 1], [NO_FILL, FILL]),
    borderColor: interpolateColor(on.value, [0, 1], [off, FILL])
  }))
  const mark = useAnimatedStyle(() => ({
    opacity: on.value,
    transform: [{ scale: still.value ? 1 : 0.6 + 0.4 * on.value }]
  }))
  return (
    <Animated.View testID="checkbox-square" style={[s.box, box]}>
      {marked && (
        <Animated.View style={mark}>
          <ButtonIcon name="check">
            <Text style={s.mark}>✓</Text>
          </ButtonIcon>
        </Animated.View>
      )}
    </Animated.View>
  )
}

const getStyles = cacheStyles((t: Theme) => ({
  target: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 48,
    minWidth: 48
  },
  hitArea: {
    width: 48,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center'
  },
  box: {
    width: 24,
    height: 24,
    borderWidth: 2,
    borderRadius: 3,
    alignItems: 'center',
    justifyContent: 'center'
  },
  mark: { color: '#FFFFFF', fontSize: 18, lineHeight: 20 },
  label: {
    flexShrink: 1,
    fontFamily: t.regularTextFont,
    fontSize: t.rem(1),
    color: t.primaryTextColor
  },
  disabled: { opacity: 0.5 }
}))
