import React, { useRef } from 'react'
import { View } from 'react-native'

import {
  Expanding,
  useBulkChanges,
  useKeptChildren,
  useReorders
} from './Expanding'
import { outOfReach } from './leavingCopy'
import { StateCrossFade } from './StateCrossFade'

/**
 * Rows drawn straight into a page, each child one row by its `key`, that move
 * as the list changes (`ui-state-animation`): a row that leaves keeps its
 * place while it closes and fades, the rows below following it through the
 * layout, and a new one opens where it belongs. The first rows open, and the
 * last ones close, as one view; those there when the screen opens draw at
 * once.
 *
 * Rows that stay in another order, and more that come or go at once than
 * `MOST_EASED`, fade the whole list out and in again, its height easing. Its
 * rows stay mounted through that: those in both lists are updated while
 * unseen, so an answer to a search builds only the rows it brings.
 *
 * Its parent's `gap` is `gap`, which each row takes with it, so an empty list
 * leaves none. Past its first `EASED_ROWS`, out of sight until the page is
 * scrolled far down, a row comes and goes at once. Drawn again with the same
 * children it draws no row again: hold them in a `useMemo` where its screen
 * is drawn for each letter typed.
 */
export const KeptRows = React.memo(function KeptRows({
  gap = 0,
  testID,
  children
}: {
  /** The gap its parent leaves between children, and it between its rows. */
  gap?: number
  testID?: string
  children?: React.ReactNode
}): React.ReactElement {
  const keys = React.Children.toArray(children).map(row =>
    React.isValidElement(row) ? String(row.key) : ''
  )
  const bulk = useBulkChanges(keys)
  const reorders = useReorders(keys)
  const open = keys.length > 0
  // Only the list opening, closing or cross-fading eases its height: rows
  // that come and go move it themselves, on every frame, and an ease after
  // them would cut off the last ones.
  const swap = `${bulk} ${reorders}`
  const whole = `${open} ${swap}`
  const last = useRef({ keys: keys.join('\n'), whole, eased: true })
  /** The swap its rows show: an older one until they have faded out. */
  const shown = useRef(swap)
  if (last.current.keys !== keys.join('\n'))
    last.current = {
      keys: keys.join('\n'),
      whole,
      eased: whole !== last.current.whole || swap !== shown.current
    }
  return (
    <View
      testID={testID}
      {...outOfReach(!open)}
      style={[{ marginTop: -gap }, !open && { pointerEvents: 'none' }]}
    >
      <Expanding
        open={open}
        resize
        gentleClose
        ms={last.current.eased ? undefined : FOLLOW_MS}
      >
        <StateCrossFade
          id={swap}
          sequential
          onShown={id => {
            shown.current = id
          }}
        >
          <Rows gap={gap} swap={swap}>
            {children}
          </Rows>
        </StateCrossFade>
      </Expanding>
    </View>
  )
})

/** How many rows ease: no answer to a search has more. */
export const EASED_ROWS = 50

/** Too short to see: the list is as tall as its rows, a frame after them. */
const FOLLOW_MS = 1

function Rows({
  gap,
  swap,
  children
}: {
  gap: number
  /** Another one comes with rows that are swapped whole, while unseen. */
  swap: string
  children?: React.ReactNode
}): React.ReactElement {
  const kept = useKeptChildren(children, swap)
  return (
    <>
      {kept.map(({ key, item, open, appear }, at) => {
        const row =
          gap === 0 ? item : <View style={{ paddingTop: gap }}>{item}</View>
        if (at >= EASED_ROWS)
          return open && <React.Fragment key={key}>{row}</React.Fragment>
        return (
          <View
            key={key}
            {...outOfReach(!open)}
            style={!open && { pointerEvents: 'none' }}
          >
            <Expanding open={open} appear={appear} gentleClose>
              {row}
            </Expanding>
          </View>
        )
      })}
    </>
  )
}
