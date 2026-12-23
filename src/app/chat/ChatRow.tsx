import React, { useRef } from 'react'
import { View } from 'react-native'

import { Reveal, type RevealProps } from '../components/Reveal'

/**
 * A row of a list that comes and goes as a `Reveal` does (`useLeaving`). On
 * its way out it shows what it last held, takes no press and is not read out.
 */
export function ChatRow(props: RevealProps): React.ReactElement {
  const { shown = true, children, ...rest } = props
  const kept = useRef(children)
  if (shown) kept.current = children
  return (
    <Reveal brisk {...rest} shown={shown}>
      <View
        aria-hidden={!shown}
        style={!shown && { pointerEvents: 'none' as const }}
      >
        {kept.current}
      </View>
    </Reveal>
  )
}
