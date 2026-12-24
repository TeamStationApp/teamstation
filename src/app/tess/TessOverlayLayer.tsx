import React, { type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { View } from 'react-native'

import { webStyle } from '../components/glass'
import { type PaneFrame, usePaneFrame } from '../components/useBreakpoint'

/** A place in the window, or in the pane. */
export type Place = PaneFrame

/**
 * On the web the layer is a fixed layer on the pane's frame, portalled into
 * the document body as the multi-angle view is. Drawn inside the app it
 * would stay under that view, a fixed layer at z-index 100 in the body,
 * whatever its own z-index: a chart opened from the chat has to show over
 * whatever the pane is showing. Only what it draws takes touches, and one
 * that is closing stays under one that opens.
 */
export function TessOverlayLayer({
  open,
  children
}: {
  open: boolean
  /** The layer, given the pane's place in the window. */
  children: (pane: Place) => ReactNode
}): React.ReactElement {
  const frame = usePaneFrame()
  return createPortal(
    <View
      testID="Tess overlay"
      style={webStyle({
        position: 'fixed',
        top: frame.y,
        left: frame.x,
        width: frame.width,
        height: frame.height,
        // The frame it holds takes touches of its own.
        pointerEvents: 'none',
        zIndex: open ? 111 : 110
      })}
    >
      {children(frame)}
    </View>,
    document.body
  )
}
