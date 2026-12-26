import React from 'react'

import { useMovedTransition } from '../components/presenceMotion'
import { Reveal, useLeaving } from '../components/Reveal'
import { useTheme } from '../theme/ThemeContext'

/** A row of `ComingRows`. */
export interface ComingRow {
  key: string
}

export interface ComingRowsProps<T extends ComingRow> {
  rows: readonly T[]
  children: (row: T) => React.ReactNode
}

const keyOf = (row: ComingRow): string => row.key

/**
 * Rows of a list whose parent leaves `spaceMdRem` between its children, and
 * has something before them. The first stand there at once. After that a row
 * that comes grows and fades in, and one that goes shrinks and fades out in
 * its place, drawn as it last was and taking no taps, each with its gap, so
 * what is below moves with it. On the web a row's parts each move on their own
 * (`MovedBelow`), since its size can change as it moves.
 */
export function ComingRows<T extends ComingRow>({
  rows,
  children
}: ComingRowsProps<T>): React.ReactElement {
  const { entries, gone } = useLeaving(rows, keyOf)
  return (
    <>
      {entries.map(({ key, item, shown, fresh }) => (
        <Row
          key={key}
          shown={shown}
          appear={fresh}
          onGone={() => {
            gone(key)
          }}
        >
          {children(item)}
        </Row>
      ))}
    </>
  )
}

function Row({
  shown,
  appear,
  onGone,
  children
}: {
  shown: boolean
  appear: boolean
  onGone: () => void
  children: React.ReactNode
}): React.ReactElement {
  const theme = useTheme()
  const layout = useMovedTransition('')
  return (
    <Reveal
      shown={shown}
      appear={appear}
      gapBefore={theme.rem(theme.spaceMdRem)}
      layout={layout}
      onGone={onGone}
    >
      {children}
    </Reveal>
  )
}
