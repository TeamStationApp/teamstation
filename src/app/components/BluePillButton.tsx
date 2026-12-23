import React from 'react'
import { View } from 'react-native'

import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { Button, type ButtonProps } from './Button'

/** Brings the compact pill's 36 points to a 48-point target. */
const COMPACT_HIT_SLOP = 6

export interface BluePillButtonProps extends Pick<
  ButtonProps,
  'label' | 'onPress' | 'disabled' | 'accessibilityLabel' | 'testID' | 'style'
> {
  /** The 36-point pill at its own width, with no row of its own: a grid cell's. */
  compact?: boolean
}

/**
 * The blue pill that adds something to the list above it: `Add Game`,
 * `Add date window`.
 */
export function BluePillButton({
  compact = false,
  style,
  ...button
}: BluePillButtonProps): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  if (compact)
    return (
      <Button
        {...button}
        compact
        hitSlop={COMPACT_HIT_SLOP}
        color={theme.scoreActionColor}
        style={[styles.compact, style]}
      />
    )
  // Centred by a row of its own: a list footer on the web is a plain block,
  // where the button's own alignment does nothing.
  return (
    <View style={styles.row}>
      <Button {...button} color={theme.scoreActionColor} style={style} />
    </View>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  row: { alignItems: 'center' as const },
  compact: { alignSelf: 'center' as const }
}))
