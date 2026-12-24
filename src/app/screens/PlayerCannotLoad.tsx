import React from 'react'
import { Text } from 'react-native'

import { Button, Card } from '../components'
import { lstrings } from '../locales/strings'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'

export interface PlayerCannotLoadProps {
  /** What could not be drawn here, or why. */
  message: string
  /** Try again, offered only where asking again may help. */
  onRetry?: () => void
}

/** The card in place of what a tab of a player's page could not load. */
export function PlayerCannotLoad(
  props: PlayerCannotLoadProps
): React.ReactElement {
  const { message, onRetry } = props
  const styles = getStyles(useTheme())
  return (
    <Card style={styles.card}>
      <Text accessibilityRole="alert" style={styles.error}>
        {message}
      </Text>
      {onRetry != null && (
        <Button
          label={lstrings.common_retry}
          accessibilityLabel={lstrings.common_retry}
          kind="secondary"
          onPress={onRetry}
        />
      )}
    </Card>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  card: {
    gap: theme.rem(theme.spaceMdRem)
  },
  error: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875),
    color: theme.dangerColor
  }
}))
