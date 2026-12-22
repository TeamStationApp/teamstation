import React from 'react'

import { useMovedAround } from './Moved'
import { Reveal, type RevealProps } from './Reveal'

/** The view's key for `useMovedAround`, its only one. */
const VIEW = 'view'

/**
 * A `Reveal` that what comes and goes elsewhere on the page moves too: with
 * Reduce Motion on it cross-fades from its old place to its new one as a
 * `Moved` does, in the page's `MoveScope`. A `Moved` is for what keeps its
 * size, so it is never put around a `Reveal`, nor in one of these. `size`
 * names what decides its height: a change that alters it leaves it where the
 * page puts it, as a cross-fade would draw it squashed.
 */
export function MovedReveal({
  size = '',
  ...props
}: Omit<RevealProps, 'layout'> & { size?: string }): React.ReactElement {
  const { moved, resized } = useMovedAround(new Map([[VIEW, size]]))
  return (
    <Reveal
      {...props}
      // One that goes fades out where it stood.
      layout={props.shown !== false && !resized.has(VIEW) ? moved : undefined}
    />
  )
}
