import React from 'react'
import { type StyleProp, View, type ViewStyle } from 'react-native'

import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { ButtonIcon } from './ButtonIcon'

/**
 * The small pencil on a picture that is changed by pressing it. `style` says
 * which corner it sits at; the picture around it is the button.
 */
export function EditBadge({
  style
}: {
  style: StyleProp<ViewStyle>
}): React.ReactElement {
  const styles = getStyles(useTheme())
  return (
    <View testID="edit-badge" style={[styles.badge, style]}>
      <ButtonIcon name="edit" size={1} />
    </View>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  badge: {
    position: 'absolute' as const,
    width: theme.rem(1.5),
    height: theme.rem(1.5),
    borderRadius: theme.radiusPill,
    backgroundColor: theme.cardBackgroundColor,
    alignItems: 'center' as const,
    justifyContent: 'center' as const
  }
}))
