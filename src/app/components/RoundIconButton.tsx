import React from 'react'
import { Pressable } from 'react-native'

import { pillShadow } from '../theme/pill'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { ButtonIcon } from './ButtonIcon'
import type { IconName } from './Icon'

/**
 * A round button holding one icon: a circle `size` points across, filled
 * with `color`, its icon in the theme's button text colour. It stands on the
 * pill shadow `Button` raises its buttons with, so it sits level with a
 * floating search field; pressed, it settles to `Button`'s lowered shadow
 * and dims, and disabled it fades to `Button`'s 0.5 and takes no press.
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
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.round,
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: color
        },
        pressed && !disabled && styles.pressed,
        disabled && styles.disabled
      ]}
    >
      <ButtonIcon name={icon} color={theme.buttonTextColor} />
    </Pressable>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  round: {
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    flexShrink: 0,
    ...pillShadow(theme)
  },
  // `Button`'s lowered shadow, and the chat composer's pressed dimming.
  pressed: {
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 1 },
    elevation: 1,
    opacity: 0.6
  },
  disabled: { opacity: 0.5 }
}))
