import React, { useEffect, useState } from 'react'
import {
  type NativeSyntheticEvent,
  Platform,
  Pressable,
  Text,
  View
} from 'react-native'
import Animated, {
  interpolateColor,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { ButtonIcon } from './ButtonIcon'
import { EASE_OUT } from './presenceMotion'

/** The fill and border of a ticked box. */
const TICKED = '#1565C0'
/** The same blue with no alpha: the fill passes through no grey. */
const UNTICKED_FILL = 'rgba(21, 101, 192, 0)'
/** A tick or untick: colour and opacity only, so Reduce Motion keeps it. */
const TICK = {
  duration: 160,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}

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
  // Its first draw stands; a tick fades the fill, border and mark in, an
  // untick out.
  const progress = useSharedValue(checked ? 1 : 0)
  // The mark is drawn while ticked and while it fades out.
  const [marked, setMarked] = useState(checked)
  if (checked && !marked) setMarked(true)
  useEffect(() => {
    progress.value = withTiming(checked ? 1 : 0, TICK, finished => {
      if (finished === true && !checked) scheduleOnRN(setMarked, false)
    })
  }, [checked, progress])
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
        <Animated.View testID="checkbox-square" style={[s.box, boxStyle]}>
          {marked && (
            <Animated.View style={markStyle}>
              <ButtonIcon name="check">
                <Text style={s.mark}>✓</Text>
              </ButtonIcon>
            </Animated.View>
          )}
        </Animated.View>
      </View>
      {!hideLabel && <Text style={s.label}>{label}</Text>}
    </Pressable>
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
    borderColor: t.secondaryTextColor,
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
