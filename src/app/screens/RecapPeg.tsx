import React from 'react'
import { View, type ViewStyle } from 'react-native'

import { useTheme } from '../theme/ThemeContext'
import { pegRow, type RecapPegProps } from './recapPegProps'

/**
 * A recap's player beside its article in a short window: pegged under the
 * pills while the article scrolls, as the picture is in Videos. The
 * browser's half, which pegs it itself (`position: sticky`).
 */
export function RecapPeg(props: RecapPegProps): React.ReactElement {
  const { player, playerWidth, sideWidth, top, children } = props
  const theme = useTheme()
  const pegged = {
    position: 'sticky',
    top,
    width: playerWidth
  } as unknown as ViewStyle
  return (
    <View testID="recap-columns" style={pegRow(theme, props)}>
      <View testID="recap-peg" style={pegged}>
        {player}
      </View>
      <View testID="recap-side" style={{ width: sideWidth }}>
        {children}
      </View>
    </View>
  )
}
