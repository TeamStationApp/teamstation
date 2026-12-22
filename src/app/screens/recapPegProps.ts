import type React from 'react'
import type { ViewStyle } from 'react-native'
import type { SharedValue } from 'react-native-reanimated'

import type { ContentInset } from '../components/contentInset'
import type { Theme } from '../theme/ThemeContext'

export interface RecapPegProps {
  /** What stays under the pills while the rest scrolls. */
  player: React.ReactNode
  playerWidth: number
  /** The article's column (`watchLayout`'s `sideWidth`). */
  sideWidth: number
  /** Where the pills' lower edge is once they are pinned, from the top. */
  top: number
  /** The pinned head's `pillsShift`. */
  shift?: SharedValue<number>
  /** The page column's own margins, and the window's insets within them. */
  column: ContentInset
  insets: ContentInset
  children: React.ReactNode
}

/** The two columns, spaced as Videos spaces its own (`GameWatchLayout`). */
export function pegRow(
  theme: Theme,
  { column, insets }: Pick<RecapPegProps, 'column' | 'insets'>
): ViewStyle {
  const edge = theme.rem(theme.spaceMdRem)
  return {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    columnGap: theme.rem(1.5),
    // The outer edges are the window's, not the page column's.
    marginLeft: insets.left + edge - column.left,
    marginRight: insets.right + edge - column.right
  }
}
