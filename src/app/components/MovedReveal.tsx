import React, { useLayoutEffect, useRef } from 'react'

import { MovedView } from './MovedView'
import { Reveal, type RevealProps } from './Reveal'

interface MovedRevealProps extends Omit<RevealProps, 'layout'> {
  /** Names what is above it, whose changes move it. */
  arrangement: string
}

/**
 * A `Reveal` that what comes and goes above it moves. With Reduce Motion on,
 * it fades out where it was and in where it goes, in a `MovedView` around it:
 * on the web that one's fade out is long enough to be drawn at any frame rate,
 * and on the phones a view that Reanimated styles, as `Reveal` is, could be
 * drawn in its new place by a second render before its own `layout` began.
 */
export function MovedReveal({
  arrangement,
  ...rest
}: MovedRevealProps): React.ReactElement {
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
