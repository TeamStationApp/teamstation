import React from 'react'

import { useTheme } from '../theme/ThemeContext'
import { GOOGLE_MARK_PATHS, GOOGLE_MARK_VIEW_BOX } from './googleMarkPaths'

export interface GoogleMarkProps {
  /** In rem, like every other size in the app. */
  size?: number
}

/**
 * Google's G, for a button whose label already says Google: it has no role
 * and no name, so a screen reader hears the label alone. `Icon` draws glyphs
 * of one colour, and this has four.
 */
export function GoogleMark(props: GoogleMarkProps): React.ReactElement {
  const { size = 1.125 } = props
  const side = useTheme().rem(size)
  return (
    <svg
      width={side}
      height={side}
      viewBox={GOOGLE_MARK_VIEW_BOX}
      aria-hidden
      style={{ display: 'block', flexShrink: 0 }}
    >
      {GOOGLE_MARK_PATHS.map(path => (
        <path key={path.color} fill={path.color} d={path.d} />
      ))}
    </svg>
  )
}
