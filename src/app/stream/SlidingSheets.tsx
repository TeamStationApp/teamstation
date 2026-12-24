import React, { cloneElement, useMemo } from 'react'

import { useLeaving } from '../components/Reveal'

/** What a sheet is told while it is drawn. */
export interface SlidingSheetProps {
  visible: boolean
  /** Once it has gone from the screen. */
  onDismiss?: () => void
}

type SheetElement = React.ReactElement<SlidingSheetProps>

export interface SlidingSheetsProps {
  /**
   * The sheet asked for, if any, with a `key` of its own for each time one is
   * asked for: a new one starts afresh while the last still slides away.
   */
  children: SheetElement | null
}

const keyOf = (sheet: SheetElement): string => String(sheet.key)

/**
 * A browser's sheets, one asked for at a time: each stays drawn, as it last
 * was, until it has slid away, whether it closed or gave way to another.
 */
export function SlidingSheets({
  children: sheet
}: SlidingSheetsProps): React.ReactElement {
  const asked = useMemo(() => (sheet == null ? [] : [sheet]), [sheet])
  const { entries, gone } = useLeaving(asked, keyOf)
  return (
    <>
      {entries.map(({ key, item, shown }) =>
        cloneElement(item, {
          visible: shown,
          onDismiss: () => {
            gone(key)
          }
        })
      )}
    </>
  )
}
