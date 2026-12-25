import React, { useRef } from 'react'
import { View } from 'react-native'

import { Expanding, useBulkChanges, useKeptChildren } from './Expanding'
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
 * `MOST_EASED`, cross-fade the whole list, its height easing.
 *
 * Its parent's `gap` is `gap`, which each row takes with it, so an empty list
 * leaves none. A list that can grow past a few screens is a `FlatList`.
 */
export function KeptRows({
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
  const whole = `${open} ${bulk} ${reorders}`
  const last = useRef({ keys: keys.join('\n'), whole, eased: true })
  if (last.current.keys !== keys.join('\n'))
    last.current = {
      keys: keys.join('\n'),
      whole,
      eased: whole !== last.current.whole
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
        <StateCrossFade id={`${bulk} ${reorders}`}>
          <Rows gap={gap}>{children}</Rows>
        </StateCrossFade>
      </Expanding>
    </View>
  )
}

/** Too short to see: the list is as tall as its rows, a frame after them. */
const FOLLOW_MS = 1

/** One order of the rows: a cross-fade draws the old and the new, each its own. */
function Rows({
  gap,
  children
}: {
  gap: number
  children?: React.ReactNode
}): React.ReactElement {
  const kept = useKeptChildren(children)
  return (
    <>
      {kept.map(({ key, item, open, appear }) => (
        <View
          key={key}
          {...outOfReach(!open)}
          style={!open && { pointerEvents: 'none' }}
        >
          <Expanding open={open} appear={appear} gentleClose>
            <View style={{ paddingTop: gap }}>{item}</View>
          </Expanding>
        </View>
      ))}
    </>
  )
}

/** Hidden from assistive tech, for what is still drawn while it leaves. */
export function outOfReach(hidden: boolean): React.ComponentProps<typeof View> {
  return {
    'aria-hidden': hidden,
    accessibilityElementsHidden: hidden,
    importantForAccessibility: hidden ? 'no-hide-descendants' : 'auto'
  }
}

/** Counts the changes that put the keys that stay in another order. */
function useReorders(keys: readonly string[]): number {
  const held = useRef({ keys, times: 0 })
  const { keys: was, times } = held.current
  const now = new Set(keys)
  const before = new Set(was)
  const stayed = was.filter(key => now.has(key))
  const moved = keys
    .filter(key => before.has(key))
    .some((key, index) => key !== stayed[index])
  held.current = { keys, times: moved ? times + 1 : times }
  return held.current.times
}
