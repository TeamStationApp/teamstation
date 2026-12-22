import React from 'react'
import { Text } from 'react-native'

import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { CardContent } from './Card'
import { Reveal } from './Reveal'

/**
 * Why a row's own change was refused, under that row: drawn in the same
 * `ListCard` child as the row, so no divider comes between them, on the
 * row's inset, with the row's own bottom padding the gap above it. It grows
 * in, and collapses out with the words it had once `message` is empty.
 */
export function RowError({ message }: { message: string }): React.ReactElement {
  const styles = getStyles(useTheme())
  return (
    <Reveal shown={message !== ''}>
      <CardContent style={styles.line}>
        <Text accessibilityRole="alert" style={styles.words}>
          {message}
        </Text>
      </CardContent>
    </Reveal>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  line: { paddingTop: 0 },
  words: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875),
    color: theme.cardDangerColor
  }
}))
