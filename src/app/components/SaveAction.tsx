import React from 'react'

import { useTheme } from '../theme/ThemeContext'
import { FadingButton } from './FadingButton'

/**
 * Save, whose fill moves between the idle grey (disabled, at half) and the
 * score colour as the staged set changes.
 */
export function SaveAction(props: {
  /** What it says; Save by default. */
  label?: string
  changed: boolean
  busy: boolean
  onPress: () => void
}): React.ReactElement {
  const { label = 'Save', changed, busy, onPress } = props
  const theme = useTheme()
  return (
    <FadingButton
      compact
      label={label}
      enabled={changed}
      busy={busy}
      color={theme.scoreActionColor}
      disabledColor={theme.idleActionColor}
      onPress={onPress}
    />
  )
}
