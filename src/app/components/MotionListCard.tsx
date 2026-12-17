import React from 'react'
import Animated, { type LinearTransition } from 'react-native-reanimated'

import { Card, CardDivider } from './Card'
import { useStateMotion } from './stateMotion'

/**
 * A `ListCard` whose rows come and go in place (`ui-state-animation`): a row
 * added fades in, a row taken away fades out, and the rows below move to
 * their new places. Each divider moves with the row under it, so nothing
 * jumps. Give every row a `key`.
 */
export function MotionListCard({
  children,
  layout,
  testID
}: {
  children: React.ReactNode
  /**
   * How the rows move when one comes or goes: the surface's own
   * `LinearTransition` by default; `undefined` for a render whose rows
   * must not move, such as a drop the drag has already made room for.
   */
  layout?: LinearTransition | null
  testID?: string
}): React.ReactElement {
  const motion = useStateMotion()
  const rows = React.Children.toArray(children)
  return (
    <Card testID={testID} flush>
      {rows.map((row, index) => (
        <Animated.View
          key={React.isValidElement(row) ? row.key : index}
          entering={motion.entering}
          exiting={motion.exiting}
          layout={layout === null ? undefined : (layout ?? motion.layout)}
        >
          {index > 0 && <CardDivider />}
          {row}
        </Animated.View>
      ))}
    </Card>
  )
}
