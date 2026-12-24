import React, { type ReactNode, useLayoutEffect, useRef, useState } from 'react'
import { StyleSheet, View } from 'react-native'

import type { PaneFrame } from '../components/useBreakpoint'

/** A place in the window, or in the pane. */
export type Place = PaneFrame

/**
 * On a phone or tablet the layer covers the pane it is drawn in, whose place
 * it reads as it is laid out. Only what it draws takes touches, and one that
 * is closing stays under one that opens.
 */
export function TessOverlayLayer({
  open,
  children
}: {
  open: boolean
  /** The layer, given the pane's place in the window. */
  children: (pane: Place) => ReactNode
}): React.ReactElement {
  const box = useRef<React.ComponentRef<typeof View>>(null)
  const [pane, setPane] = useState<Place>()
  const measure = (): void => {
    if (box.current == null) return
    const { x, y, width, height } = box.current.getBoundingClientRect()
    setPane(last =>
      last?.x === x &&
      last.y === y &&
      last.width === width &&
      last.height === height
        ? last
        : { x, y, width, height }
    )
  }
  // Read in the commit that draws it, so its first frame has its layer.
  useLayoutEffect(measure, [])
  return (
    <View
      ref={box}
      testID="Tess overlay"
      onLayout={measure}
      style={[
        StyleSheet.absoluteFill,
        {
          pointerEvents: 'box-none',
          zIndex: open ? OPEN_LAYER : OPEN_LAYER - 1
        }
      ]}
    >
      {pane != null && children(pane)}
    </View>
  )
}

/** Above the pane's header and banner, which float over the pane too. */
const OPEN_LAYER = 11
