import React, { useLayoutEffect, useRef } from 'react'

import { MovedView } from './MovedView'
import { useSnaps } from './presenceMotion'
import { Reveal, type RevealProps } from './Reveal'

interface MovedRevealProps extends Omit<RevealProps, 'layout' | 'snaps'> {
  /** Names what is above it, whose changes move it. */
  arrangement: string
}

/**
 * A `Reveal` that what comes and goes above it moves. With Reduce Motion on,
 * the web fades it out where it was and in where it goes, in a `MovedView`
 * around it, whose fade out is long enough to be drawn at any frame rate; the
 * phones move it, and bring it and take it away, at once.
 */
export function MovedReveal({
  arrangement,
  ...rest
}: MovedRevealProps): React.ReactElement {
  const { shown = true } = rest
  const snaps = useSnaps()
  // One that comes as it is moved was nowhere to fade out from.
  const wasShown = useRef(shown)
  useLayoutEffect(() => {
    wasShown.current = shown
  }, [shown])
  return (
    <MovedView arrangement={arrangement} held={() => !wasShown.current}>
      <Reveal {...rest} snaps={snaps} />
    </MovedView>
  )
}
