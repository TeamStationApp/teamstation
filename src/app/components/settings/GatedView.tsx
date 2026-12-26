import React from 'react'
import type { ViewProps } from 'react-native'
import Animated from 'react-native-reanimated'

import { useEasedOpacity } from '../EasedHolds'
import { GATED_OPACITY } from './settingRowStyles'

/**
 * A settings row's own view: faint while the setting cannot be changed, and
 * eased there and back, so the rows of one card held together match. A row
 * first drawn held stands faint.
 */
export function GatedView({
  gated,
  style,
  ...props
}: Omit<ViewProps, 'accessibilityState' | 'aria-disabled'> & {
  gated: boolean
}): React.ReactElement {
  const held = useEasedOpacity(gated ? GATED_OPACITY : 1)
  return (
    <Animated.View
      {...props}
      accessibilityState={{ disabled: gated }}
      aria-disabled={gated}
      style={[style, held]}
    />
  )
}
