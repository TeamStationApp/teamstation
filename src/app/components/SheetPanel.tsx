import React, { useRef } from 'react'
import { type StyleProp, StyleSheet, View, type ViewStyle } from 'react-native'
import Animated from 'react-native-reanimated'

import { useEasedOpacity } from './EasedHolds'
import { useMotionPreference } from './useMotionPreference'

/**
 * The panel behind a sheet's words. With Reduce Motion on they come at once
 * at their full height, so there it stands as tall as it was, and what it
 * grows by fades in with them, and out again.
 */
export function SheetPanel({
  refused,
  style
}: {
  /** Whether the sheet says why its write was refused, and is taller by it. */
  refused: boolean
  /** The panel's own look: its colour, corners and edge. */
  style: StyleProp<ViewStyle>
}): React.ReactElement {
  const reduced = useMotionPreference(true)
  // The sheet's height as last laid out, with a refusal and without.
  const heights = useRef<{ plain?: number; refused?: number }>({})
  const raised = useEasedOpacity(refused ? 1 : 0)
  const { plain } = heights.current
  return (
    <View
      style={styles.fill}
      onLayout={({ nativeEvent }) => {
        heights.current[refused ? 'refused' : 'plain'] =
          nativeEvent.layout.height
      }}
    >
      <View
        testID="confirm-panel"
        style={[
          styles.panel,
          style,
          reduced && refused && plain != null ? { height: plain } : styles.whole
        ]}
      />
      {reduced && (
        <Animated.View
          testID="confirm-panel-raised"
          style={[
            styles.panel,
            style,
            refused ? styles.whole : { height: heights.current.refused },
            raised
          ]}
        />
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  fill: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
  panel: { position: 'absolute', right: 0, bottom: 0, left: 0 },
  whole: { top: 0 }
})
