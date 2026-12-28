import React, { useRef } from 'react'
import { View } from 'react-native'

/**
 * Around one `Button` in a row of them: while `held`, it is no narrower than
 * it was at rest. A busy button shows a spinner in place of its label, and
 * its neighbours would otherwise jump beside the finger that pressed it.
 */
export function HeldWidth(props: {
  held: boolean
  children: React.ReactNode
}): React.ReactElement {
  const { held, children } = props
  const width = useRef<number | undefined>(undefined)
  return (
    <View
      style={held && { minWidth: width.current }}
      onLayout={event => {
        if (!held) width.current = event.nativeEvent.layout.width
      }}
    >
      {children}
    </View>
  )
}
