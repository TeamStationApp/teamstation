import type React from 'react'

/** A row, a header or the like, as Legend List takes it. */
type Part = React.ComponentType | React.ReactElement | null | undefined

/**
 * What a `PagedList` takes, on either platform.
 *
 * Legend List redraws a mounted row only for a new item or `extraData`, so
 * anything a row reads besides its item goes in `extraData`.
 */
export interface PagedListProps<T> {
  data: readonly T[]
  keyOf: (item: T) => string
  renderItem: (item: T, index: number) => React.ReactElement | null
  extraData?: unknown
  numColumns?: number
  /** For a list in a horizontal scroller, which gives it no width. */
  width?: number
  header?: Part
  footer?: Part
  empty?: Part
  /**
   * Drawn between rows (Legend List's `ItemSeparatorComponent`), never after
   * the last line of them, so a list's spacing ends at its last row.
   */
  separator?: React.ComponentType<{ leadingItem: T }>
  /** A row's height before it has been measured. */
  estimatedItemSize: number
  /**
   * Rows collapse where they stand as they leave. Legend List's browser build
   * holds a shrink back a frame, so the rows below one would move on every
   * second frame of it; given this, they move on each. The phones' list holds
   * nothing back, and does not read it.
   */
  rowsCollapse?: boolean
  /** Rows kept drawn wherever the page is. */
  alwaysRenderKeys?: string[]
  /** The row whose place in the page `onAnchorPosition` reports. */
  anchorKey?: string | null
  /** Where that row's top is, from the top of the list's parent. */
  onAnchorPosition?: (y: number) => void
  onEndReached?: () => void
  /**
   * Reads older rows, which arrive above the reader. They wait for `atRest`,
   * since a page that moves under a fling has nothing to correct it with, and
   * for the list to be on show, where the position keeper is.
   */
  onStartReached?: (atRest: () => Promise<void>) => void
  /**
   * The keys of the rows at least half on screen, each time they change
   * (Legend List's `onViewableItemsChanged`), and none while the list is
   * kept off screen.
   */
  onViewableKeys?: (keys: string[]) => void
}

/**
 * Where a list's last line starts: its last row in a list of one column, the
 * first cell of its last line in a grid of `columns`.
 */
export function lastLineStart(length: number, columns: number): number {
  return length - (length % columns === 0 ? columns : length % columns)
}
