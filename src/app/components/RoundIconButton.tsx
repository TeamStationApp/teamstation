import React, { useEffect } from 'react'
import { Platform, Pressable } from 'react-native'
import Animated, {
  interpolate,
  useAnimatedStyle,
  useSharedValue
} from 'react-native-reanimated'

import { pillShadow } from '../theme/pill'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { ButtonIcon } from './ButtonIcon'
import type { IconName } from './Icon'
import { useStateMotion } from './stateMotion'

const AnimatedPressable = Animated.createAnimatedComponent(Pressable)

/** Pressed: `Button`'s lowered shadow, and the chat composer's dimming. */
const PRESSED = { shadowRadius: 4, shadowHeight: 1, elevation: 1, opacity: 0.6 }
/** Disabled: `Button`'s half. */
const DISABLED_OPACITY = 0.5
/**
 * The browser draws React Native's shadow props as a box shadow once, so
 * there the moving shadow is written as one.
 */
const WEB = Platform.OS === 'web'

/**
 * A round button holding one icon: a circle `size` points across, filled
 * with `color`, its icon in the theme's button text colour. It stands on the
 * pill shadow `Button` raises its buttons with, so it sits level with a
 * floating search field; pressed, it settles to `Button`'s lowered shadow
 * and dims, and disabled it fades to `Button`'s 0.5 and takes no press.
 * Each change eases on the UI thread (`ui-state-animation`) rather than
 * swapping styles.
 */
export function RoundIconButton({
  icon,
  size,
  color,
  accessibilityLabel,
  onPress,
  disabled = false,
  testID
}: {
  icon: IconName
  /** Its diameter, in points. */
  size: number
  color: string
  accessibilityLabel: string
  onPress: () => void
  disabled?: boolean
  testID?: string
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const motion = useStateMotion()
  const rest = pillShadow(theme)
  // 0 at rest, 1 held down; 1 while enabled, 0 while disabled.
  const down = useSharedValue(0)
  const enabled = useSharedValue(disabled ? 0 : 1)
  useEffect(() => {
    enabled.value = motion.timing(disabled ? 0 : 1)
    if (disabled) down.value = motion.timing(0)
  }, [disabled, enabled, down, motion])
  const lift = useAnimatedStyle(() => {
    const press = down.value
    const radius = interpolate(
      press,
      [0, 1],
      [rest.shadowRadius, PRESSED.shadowRadius]
    )
    const height = interpolate(
      press,
      [0, 1],
      [rest.shadowOffset.height, PRESSED.shadowHeight]
    )
    const opacity =
      interpolate(press, [0, 1], [1, PRESSED.opacity]) *
      interpolate(enabled.value, [0, 1], [DISABLED_OPACITY, 1])
    return WEB
      ? {
          boxShadow: `0px ${height}px ${radius}px ${rest.shadowColor}`,
          opacity
        }
      : {
          shadowRadius: radius,
          shadowOffset: { width: 0, height },
          elevation: interpolate(
            press,
            [0, 1],
            [rest.elevation, PRESSED.elevation]
          ),
          opacity
        }
  })
  return (
    <AnimatedPressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      onPressIn={() => {
        down.value = motion.timing(1)
      }}
      onPressOut={() => {
        down.value = motion.timing(0)
      }}
      style={[
        styles.round,
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: color
        },
        lift
      ]}
    >
      <ButtonIcon name={icon} color={theme.buttonTextColor} />
    </AnimatedPressable>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  round: {
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    flexShrink: 0,
    ...pillShadow(theme)
  }
}))
