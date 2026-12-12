import React from 'react'
import { Text, View } from 'react-native'

import { cacheStyles, type Theme, useTheme } from '../../theme/ThemeContext'

/**
 * The notice over a picture with no footage to show at the moment: a dim
 * over the whole picture, its words (`tileNotice`) in the middle. The grids
 * draw it over a tile (`MultiCamView.tsx`, `MultiCamView.native.tsx`) and
 * the card over its picture (`PlayerSurface.tsx`), so the same moment reads
 * the same in each. It takes no press: the controls under and over it work
 * as they do without it.
 */
export function ParkedNotice(props: { text: string }): React.ReactElement {
  const styles = getStyles(useTheme())
  return (
    <View testID="parkedNotice" style={styles.parked} pointerEvents="none">
      <Text style={styles.parkedText}>{props.text}</Text>
    </View>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  parked: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0, 0, 0, 0.55)'
  },
  parkedText: {
    color: '#ffffff',
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.8125),
    textAlign: 'center',
    paddingHorizontal: theme.rem(theme.spaceSmRem)
  }
}))
