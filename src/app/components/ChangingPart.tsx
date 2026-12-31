import React, { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { type StyleProp, View, type ViewStyle } from 'react-native'

import { InPlaceFade } from './InPlaceFade'

/** Names a place with nothing in it. */
const NOTHING = 'nothing'

export interface ChangingPartProps {
  /**
   * Names what it shows: when it changes, the new children fade in where the
   * old ones fade out. Null shows nothing.
   */
  id: string | null
  /** Of the box around it, which it has at rest too, unless `atRest` is given. */
  style?: StyleProp<ViewStyle>
  /**
   * Drawn in its place, with no box, while it is not changing: as the children
   * look in theirs.
   */
  atRest?: React.ReactElement
  /** Or what makes them, asked only as they are drawn. */
  children?: React.ReactNode | (() => React.ReactNode)
}

const drawn = (node: ChangingPartProps['children']): React.ReactNode =>
  typeof node === 'function' ? node() : node

/**
 * A part of a line, or a cell of a table, that fades in place as what it shows
 * changes (`InPlaceFade`), and is its children and no more before and after,
 * in a view only where it has a `style`: a long list can hold one for each
 * thing that may change, and what has faded keeps nothing that moves. It takes
 * the size of what it shows at once, for what holds it to ease.
 */
export function ChangingPart({
  id,
  style,
  atRest,
  children
}: ChangingPartProps): React.ReactElement {
  const now = { id: id ?? NOTHING, node: id == null ? null : children }
  // What it showed as last drawn, and that as it began to change.
  const last = useRef(now)
  const [from, setFrom] = useState<typeof now>()
  let left = from
  if (from == null && last.current.id !== now.id) {
    left = last.current
    setFrom(left)
  }
  useLayoutEffect(() => {
    last.current = now
  })
  const rest = useCallback((id: string) => {
    if (last.current.id === id) setFrom(undefined)
  }, [])
  if (left == null) {
    if (atRest != null) return atRest
    return style == null ? (
      <>{drawn(now.node)}</>
    ) : (
      <View style={style}>{drawn(now.node)}</View>
    )
  }
  return (
    <InPlaceFade
      id={now.id}
      from={{ id: left.id, node: drawn(left.node) }}
      onStood={rest}
      style={style}
    >
      {drawn(now.node)}
    </InPlaceFade>
  )
}
