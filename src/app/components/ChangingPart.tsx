import React, { useLayoutEffect, useRef, useState } from 'react'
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
  style?: StyleProp<ViewStyle>
  children?: React.ReactNode
}

/**
 * A part of a line, or a cell of a table, that fades in place as what it shows
 * changes (`InPlaceFade`), and is a view around its children and no more until
 * it first does: a long list can hold one for each thing that may change. It
 * takes the size of what it shows at once, for what holds it to ease.
 */
export function ChangingPart({
  id,
  style,
  children
}: ChangingPartProps): React.ReactElement {
  const now = { id: id ?? NOTHING, node: id == null ? null : children }
  // What it showed as last drawn, and that as it first changed.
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
  if (left == null) return <View style={style}>{now.node}</View>
  return (
    <InPlaceFade id={now.id} from={left} style={style}>
      {now.node}
    </InPlaceFade>
  )
}
