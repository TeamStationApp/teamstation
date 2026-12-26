import React from 'react'
import { type StyleProp, Text, type TextStyle, View } from 'react-native'

import { Expanding } from './Expanding'
import { outOfReach } from './leavingCopy'
import { StateCrossFade } from './StateCrossFade'

/**
 * A line of the page that opens when it has something to say and closes with
 * what it last said; one text gives way to another in a cross-fade.
 */
export function PageLine({
  text,
  alert = false,
  style,
  gap
}: {
  /** Empty for nothing to say. */
  text: string
  /** Read out as it comes. */
  alert?: boolean
  style: StyleProp<TextStyle>
  /** The gap the page leaves between its children. */
  gap: number
}): React.ReactElement {
  return (
    <View {...outOfReach(text === '')} style={{ marginTop: -gap }}>
      <Expanding open={text !== ''} resize>
        <StateCrossFade id={text}>
          <Text
            accessibilityRole={alert ? 'alert' : undefined}
            style={[style, { paddingTop: gap }]}
          >
            {text}
          </Text>
        </StateCrossFade>
      </Expanding>
    </View>
  )
}
