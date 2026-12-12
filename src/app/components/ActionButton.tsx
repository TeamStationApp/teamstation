import React from 'react'

import { useTheme } from '../theme/ThemeContext'
import { Button, type ButtonProps } from './Button'

/**
 * The blue action pill: the shared `Button` in the theme's
 * `scoreActionColor`, as the Schedule's Add Game draws it, for an action that
 * goes ahead (Add Game, Choose file, Done).
 */
export function ActionButton(
  props: Omit<ButtonProps, 'color'>
): React.ReactElement {
  const theme = useTheme()
  return <Button {...props} color={theme.scoreActionColor} />
}
