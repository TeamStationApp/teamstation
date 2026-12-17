import React from 'react'

import { Card, CardDivider } from './Card'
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
  testID
}: {
  children: React.ReactNode
  testID?: string
}): React.ReactElement {
  const rows = useKeptChildren(children)
  return (
    <Card testID={testID} flush>
      {rows.map((row, index) => (
        <Expanding key={row.key} open={row.open} appear={row.appear}>
          {index > 0 && <CardDivider />}
          {row.item}
        </Expanding>
      ))}
    </Card>
  )
}
