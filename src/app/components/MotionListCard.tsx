import React, { useEffect, useState } from 'react'
import { View } from 'react-native'

import { Card, CardDivider } from './Card'
import { EasingRow, useGrownMs } from './EasingRow'
import { Expanding, type Kept, useKeptChildren } from './Expanding'
import {
  type PagePlace,
  RowHeights,
  useRowsNear,
  useWatchedPlace
} from './rowWindow'

/** Where the page stands over a card that draws only the rows near the screen. */
export interface RowsNear {
  /** Of the card, or of a block it stands near the top of. */
  place: PagePlace
  /** A row's height, until one has been laid out. */
  rowHeight: number
}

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
  rests = false,
  near
}: {
  children: React.ReactNode
  testID?: string
} & (
  | {
      /** A row taken away collapses on an ease in and out (`Expanding`). */
      gentleClose?: boolean
      /** A row taken away is out of reach while it collapses (`Expanding`). */
      quiet?: boolean
      /** A new row grows in on the clock of a row that resizes (`Expanding`). */
      together?: boolean
      rests?: false
      near?: undefined
    }
  | {
      gentleClose?: undefined
      quiet?: undefined
      together?: undefined
      /**
       * For a list that grows long, and shrinks, at its top, as a history
       * does: a row is drawn plain while it rests (`EasingRow`), but for the
       * first, which may go next, and collapses as with `gentleClose`. Its
       * rows hold no state and take no press.
       */
      rests: true
      /**
       * Draws only the rows near the screen, for a list as long as a season:
       * the rest are blank, one view for each run of them. All its rows are of
       * one kind, so of about one height.
       */
      near?: RowsNear
    }
)): React.ReactElement {
  const rows = useKeptChildren(children)
  if (near != null)
    return (
      <Card testID={testID} flush>
        <NearRows rows={rows} near={near} />
      </Card>
    )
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

/**
 * The rows of a `rests` card near the screen, each as the card draws it at
 * rest, and in the place of each run of the others one view as high as they
 * are. One that comes or goes far from the screen still eases, blank, so the
 * page under the reader does not jump by its height. Once one that came has
 * grown in it is as those there from the start: far away it joins its run at
 * the next draw, and it comes back at rest.
 */
function NearRows({
  rows,
  near: { place, rowHeight }
}: {
  rows: Array<Kept<React.ReactNode>>
  near: RowsNear
}): React.ReactElement {
  const [heights] = useState(() => new RowHeights(rowHeight))
  const { near, scrolled } = useRowsNear(
    rows.filter(row => row.open).map(row => heights.of(row.key, true)),
    heights,
    place.past
  )
  useWatchedPlace(place, scrolled)
  /** The rows that joined the list and have grown in since. */
  const [grown] = useState(() => new Set<string>())
  const standing = new Set(rows.filter(row => row.open).map(row => row.key))
  // One that leaves grows in again if it comes back.
  for (const key of grown) if (!standing.has(key)) grown.delete(key)
  const growing = rows
    .filter(row => row.open && row.appear && !grown.has(row.key))
    .map(row => row.key)
    .join('\n')
  const grownMs = useGrownMs()
  useEffect(() => {
    if (growing === '') return
    const timer = setTimeout(() => {
      for (const key of growing.split('\n')) grown.add(key)
    }, grownMs)
    return () => {
      clearTimeout(timer)
    }
  }, [growing, grown, grownMs])
  const first = rows.findIndex(row => row.open)
  /** How many open rows stand above: one that is leaving is not of them. */
  let above = 0
  /** The room of the rows since the last one drawn, which one view keeps. */
  let room = 0
  const drawn: React.ReactNode[] = []
  const keepRoom = (): void => {
    if (room > 0)
      drawn.push(<View key={'room ' + drawn.length} style={{ height: room }} />)
    room = 0
  }
  rows.forEach(({ key, item, open, appear }, index) => {
    const shows = above >= near.from && above < near.to
    if (open) above++
    const height = heights.of(key, true)
    const joins = open && appear && !grown.has(key)
    if (!shows && open && !joins) {
      room += height
      return
    }
    keepRoom()
    drawn.push(
      <EasingRow
        key={key}
        open={open}
        appear={joins}
        settles
        poised={index === first}
      >
        {shows ? (
          // A phone sends a layout event for a move too. In a view of its own
          // a row never moves, however the rows above it grow or collapse.
          <View>
            <View
              onLayout={event => {
                heights.set(key, true, event.nativeEvent.layout.height)
              }}
            >
              {index > 0 && <CardDivider />}
              {item}
            </View>
          </View>
        ) : (
          <View style={{ height }} />
        )}
      </EasingRow>
    )
  })
  keepRoom()
  return <>{drawn}</>
}
