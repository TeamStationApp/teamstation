import React from 'react'

import { Card, CardDivider } from './Card'
import { EasingRow } from './EasingRow'
import { Expanding, useKeptChildren } from './Expanding'

/**
 * A `ListCard` whose rows come and go in place (`ui-state-animation`): a row
 * added grows open and fades in, a row taken away fades and collapses, and
 * the rows below and the card's own bottom edge move with that height, so
 * nothing under the card jumps either. Each divider grows and collapses with
 * the row under it. A row that only changes place, as a drag drops it, moves
 * at once: the drag has already made room for it, and a keyboard drop slides
 * the rows it passes itself (`RosterDrag`). Give every row a `key`.
 */
export function MotionListCard({
  children,
  testID,
  gentleClose = false,
  quiet = false,
  together = false,
  rests = false
}: {
  children: React.ReactNode
  testID?: string
  /** A row taken away collapses on an ease in and out (`Expanding`). */
  gentleClose?: boolean
  /** A row taken away is out of reach while it collapses (`Expanding`). */
  quiet?: boolean
  /** A new row grows in on the clock of a row that resizes (`Expanding`). */
  together?: boolean
  /**
   * For a list that grows long, and shrinks, at its top, as a history does:
   * a row is drawn plain while it rests (`EasingRow`), but for the first,
   * which may go next, and collapses as with `gentleClose`. Its rows hold no
   * state and take no press.
   */
  rests?: boolean
}): React.ReactElement {
  const rows = useKeptChildren(children)
  if (rests) {
    const first = rows.findIndex(row => row.open)
    return (
      <Card testID={testID} flush>
        {rows.map((row, index) => (
          <EasingRow
            key={row.key}
            open={row.open}
            appear={row.appear}
            settles
            poised={index === first}
          >
            {index > 0 && <CardDivider />}
            {row.item}
          </EasingRow>
        ))}
      </Card>
    )
  }
  return (
    <Card testID={testID} flush>
      {rows.map((row, index) => (
        <Expanding
          key={row.key}
          open={row.open}
          appear={row.appear}
          gentleClose={gentleClose}
          quiet={quiet}
          together={together}
        >
          {index > 0 && <CardDivider />}
          {row.item}
        </Expanding>
      ))}
    </Card>
  )
}
