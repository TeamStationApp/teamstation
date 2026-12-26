import React from 'react'
import type { StyleProp, ViewStyle } from 'react-native'

import { Expanding } from './Expanding'
import { StateCrossFade } from './StateCrossFade'

/**
 * A text, or a block, that gives way to another in place
 * (`ui-state-animation`): a `StateCrossFade` keyed by what it shows, in an
 * `Expanding` of its own, so that what stands beside and below it moves with
 * its height on every frame.
 *
 * With `open` it also comes and goes: it opens from no height with the first
 * thing it has to show, and closes with the last.
 */
export function EasedSwap({
  id,
  open = true,
  gap,
  sequential = false,
  resize = true,
  holdsEased = false,
  style,
  testID,
  children
}: {
  /** What it shows, as one key: a change of it cross-fades. */
  id: string
  /** Whether there is anything to show. */
  open?: boolean
  /** The gap its container puts between children, for one that comes and goes. */
  gap?: number
  /**
   * Out, then in: for what holds a control, which stays the same mounted one
   * and keeps focus.
   */
  sequential?: boolean
  /** How its height eases (`Expanding`). */
  resize?: true | 'gentle'
  /**
   * For a page or a form that holds other boxes that ease: its height eases
   * only as `id` changes, and otherwise goes with them by layout alone. It
   * would else begin its own ease again on every frame of theirs, and end as
   * long after them.
   */
  holdsEased?: boolean
  /** Where it stands in its container, as its width in a row. */
  style?: StyleProp<ViewStyle>
  testID?: string
  children?: React.ReactNode
}): React.ReactElement {
  return (
    <Expanding
      quiet
      open={open}
      gap={gap}
      resize={resize}
      resizeOn={holdsEased ? id : undefined}
      style={style}
      testID={testID}
    >
      <StateCrossFade id={id} sequential={sequential}>
        {children}
      </StateCrossFade>
    </Expanding>
  )
}
