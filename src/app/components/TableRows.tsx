import React from 'react'
import { View } from 'react-native'
import { LayoutAnimationConfig } from 'react-native-reanimated'

import { type RowMotion, useRowMotion } from './presenceMotion'

/**
 * A table whose rows, which `order` names, move as one joins or leaves, and
 * neither fade in as the table comes nor out after it goes. In a `Reveal`
 * that `resizes`, which eases the table's height.
 */
export function TableRows(props: {
  order: string
  children: (motion: RowMotion) => React.ReactNode
}): React.ReactElement {
  const motion = useRowMotion(props.order)
  return (
    <LayoutAnimationConfig skipEntering skipExiting>
      <View>{props.children(motion)}</View>
    </LayoutAnimationConfig>
  )
}
