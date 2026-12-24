import React, { useLayoutEffect, useRef } from 'react'
import { Platform } from 'react-native'

import { MovedView } from './MovedView'
import { useMovedTransition } from './presenceMotion'
import { Reveal, type RevealProps } from './Reveal'

interface MovedRevealProps extends Omit<RevealProps, 'layout'> {
  /** Names what is above it, whose changes move it. */
  arrangement: string
}

/**
 * A `Reveal` that what comes and goes above it moves. With Reduce Motion on,
 * it fades out where it was and in where it goes: on the web in a `MovedView`
 * around it, whose fade out is long enough to be drawn at any frame rate, and
 * on the phones by its own `layout`.
 */
export function MovedReveal(props: MovedRevealProps): React.ReactElement {
  return Platform.OS === 'web' ? <OnWeb {...props} /> : <OnPhone {...props} />
}

function OnWeb({ arrangement, ...rest }: MovedRevealProps): React.ReactElement {
  const { shown = true } = rest
  // One that comes as it is moved was nowhere to fade out from.
  const wasShown = useRef(shown)
  useLayoutEffect(() => {
    wasShown.current = shown
  }, [shown])
  return (
    <MovedView arrangement={arrangement} held={() => !wasShown.current}>
      <Reveal {...rest} />
    </MovedView>
  )
}

function OnPhone({
  arrangement,
  ...rest
}: MovedRevealProps): React.ReactElement {
  return <Reveal {...rest} layout={useMovedTransition(arrangement)} />
}
