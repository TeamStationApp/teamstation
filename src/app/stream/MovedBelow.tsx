import React from 'react'
import type { StyleProp, ViewStyle } from 'react-native'
import Animated from 'react-native-reanimated'

import { MOVE_FADE, useMovedTransition } from '../components/presenceMotion'
import { Reveal, type RevealProps } from '../components/Reveal'

export interface MovedBelowProps {
  /** Names what can come and go above it (`useMovedTransition`). */
  above: string
  style?: StyleProp<ViewStyle>
  children: React.ReactNode
}

/**
 * What stands below something that comes and goes. It goes along with it
 * through the layout, and with Reduce Motion on, when what is above it takes
 * or leaves its place at once, it fades out where it was and in where it goes.
 * What comes and goes there itself is a `RevealBelow` beside it, never inside:
 * the web draws a box whose own size changes as it moves squashed.
 */
export function MovedBelow({
  above,
  style,
  children
}: MovedBelowProps): React.ReactElement {
  const layout = useMovedTransition(above, MOVE_FADE)
  return (
    <Animated.View layout={layout} style={style}>
      {children}
    </Animated.View>
  )
}

/** A `Reveal` that stands below something else that comes and goes. */
export function RevealBelow({
  above,
  ...props
}: Omit<RevealProps, 'layout'> & {
  above: string
}): React.ReactElement {
  return <Reveal {...props} layout={useMovedTransition(above, MOVE_FADE)} />
}
