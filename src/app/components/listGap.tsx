import React from 'react'
import { View } from 'react-native'

import { type Theme, useTheme } from '../theme/ThemeContext'

/**
 * A list's space between rows, `size` rem from the theme, for `PagedList`'s
 * `separator`: drawn between rows and never after the last, so a page ends
 * at its last card. Made once, at a module's top, so its identity holds.
 */
export function listGap(
  size: (theme: Theme) => number
): () => React.ReactElement {
  return function ListGap(): React.ReactElement {
    const theme = useTheme()
    return <View testID="list-gap" style={{ height: theme.rem(size(theme)) }} />
  }
}
