import React from 'react'
import { Text, View } from 'react-native'

import { lstrings } from '../locales/strings'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'

/** "or" between two hairlines: another way to do what is above it. */
export function OrLine(): React.ReactElement {
  const styles = getStyles(useTheme())
  return (
    <View style={styles.row}>
      <View style={styles.line} />
      <Text style={styles.word}>{lstrings.common_or}</Text>
      <View style={styles.line} />
    </View>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.rem(theme.spaceSmRem)
  },
  // As `CardDivider` draws its own.
  line: {
    flex: 1,
    height: 1,
    backgroundColor: theme.defaultBorderColor
  },
  word: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875),
    color: theme.secondaryTextColor
  }
}))
