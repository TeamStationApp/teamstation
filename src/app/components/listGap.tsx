import React from 'react'
import { View } from 'react-native'

import { type Theme, useTheme } from '../theme/ThemeContext'

/** A list's gap between rows, with the theme size it was made from. */
export interface ListGap {
  (): React.ReactElement
  size: (theme: Theme) => number
}

/**
 * A list's space between rows, `size` rem from the theme, for `PagedList`'s
 * `separator`: drawn between rows and never after the last, so a page ends
 * at its last card. Made once, at a module's top, so its identity holds.
 */
export function listGap(size: (theme: Theme) => number): ListGap {
  function ListGap(): React.ReactElement {
    const theme = useTheme()
    return <View testID="list-gap" style={{ height: theme.rem(size(theme)) }} />
  }
  ListGap.size = size
  return ListGap
}

/**
 * What a list's footer draws after its rows (an Add card, a division's
 * actions), the list's own `gap` below what the list shows: its last row,
 * or with none its empty card, spinner or Retry. The footer reads as one
 * more item of the list.
 */
export function AfterRows(props: {
  gap: ListGap
  children: React.ReactNode
}): React.ReactElement {
  const { gap, children } = props
  const theme = useTheme()
  return (
    <View style={{ marginTop: theme.rem(gap.size(theme)) }}>{children}</View>
  )
}
