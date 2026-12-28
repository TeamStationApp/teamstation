import React from 'react'
import { Path, Svg } from 'react-native-svg'

import { useTheme } from '../theme/ThemeContext'
import { GOOGLE_MARK_PATHS, GOOGLE_MARK_VIEW_BOX } from './googleMarkPaths'

export interface GoogleMarkProps {
  /** In rem, like every other size in the app. */
  size?: number
}

/**
 * Google's G, drawn by `react-native-svg` from the same paths as the web
 * file, which says why it has no name.
 */
export function GoogleMark(props: GoogleMarkProps): React.ReactElement {
  const { size = 1.125 } = props
  const side = useTheme().rem(size)
  return (
    <Svg width={side} height={side} viewBox={GOOGLE_MARK_VIEW_BOX}>
      {GOOGLE_MARK_PATHS.map(path => (
        <Path key={path.color} fill={path.color} d={path.d} />
      ))}
    </Svg>
  )
}
