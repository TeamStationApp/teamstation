import React from 'react'
import { Pressable, View } from 'react-native'

import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { ButtonIcon } from './ButtonIcon'

/** The drawn circle's diameter, and the touch target around it, in points. */
const CIRCLE = 24
const TARGET = 44

/**
 * Removes one item from a list: a red circle with an X in the button text colour, drawn at the
 * item's top right, in a 44-point target. What it removes is named by its
 * label ("Remove Comets"); the screen confirms before removing.
 */
export function RemoveBadge({
  accessibilityLabel,
  onPress,
  disabled,
  testID
}: {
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
      style={({ pressed }) => [styles.target, pressed && styles.pressed]}
    >
      <View style={styles.circle}>
        <ButtonIcon name="close" size={1} color={theme.buttonTextColor} />
      </View>
    </Pressable>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  target: {
    width: TARGET,
    height: TARGET,
    alignItems: 'center',
    justifyContent: 'center'
  },
  pressed: { opacity: 0.6 },
  circle: {
    width: CIRCLE,
    height: CIRCLE,
    borderRadius: CIRCLE / 2,
    backgroundColor: theme.dangerColor,
    alignItems: 'center',
    justifyContent: 'center'
  }
}))
