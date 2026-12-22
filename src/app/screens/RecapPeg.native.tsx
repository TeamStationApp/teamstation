import React from 'react'
import { View } from 'react-native'
import Animated, {
  useAnimatedStyle,
  useSharedValue
} from 'react-native-reanimated'

import { useTheme } from '../theme/ThemeContext'
import { pegRow, type RecapPegProps } from './recapPegProps'

/**
 * A recap's player beside its article in a short window: pegged under the
 * pills while the article scrolls, as the picture is in Videos. The phone's
 * half: it starts at the pills' lower edge, so it stays there by moving as
 * far as they do, on the UI thread, and no further than its row's end.
 */
export function RecapPeg(props: RecapPegProps): React.ReactElement {
  const { player, playerWidth, sideWidth, shift, children } = props
  const theme = useTheme()
  const rowHeight = useSharedValue(0)
  const pegHeight = useSharedValue(0)
  const pegged = useAnimatedStyle(() => ({
    transform: [
      {
        translateY: Math.min(
          shift?.value ?? 0,
          Math.max(0, rowHeight.value - pegHeight.value)
        )
      }
    ]
  }))
  return (
    <View
      testID="recap-columns"
      onLayout={event => {
        rowHeight.value = event.nativeEvent.layout.height
      }}
      style={pegRow(theme, props)}
    >
      <Animated.View
        testID="recap-peg"
        onLayout={event => {
          pegHeight.value = event.nativeEvent.layout.height
        }}
        style={[{ width: playerWidth }, pegged]}
      >
        {player}
      </Animated.View>
      <View testID="recap-side" style={{ width: sideWidth }}>
        {children}
      </View>
    </View>
  )
}
