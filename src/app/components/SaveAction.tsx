import React, { useEffect } from 'react'
import { View } from 'react-native'
import Animated, {
  useAnimatedStyle,
  useSharedValue
} from 'react-native-reanimated'

import { useTheme } from '../theme/ThemeContext'
import { Button } from './Button'
import { useStateMotion } from './stateMotion'

/**
 * Save, whose fill moves between the idle grey (disabled, at half) and the
 * score colour as the staged set changes: the enabled button fades in over
 * the idle one on the UI thread, so the change eases rather than swapping.
 * The idle face is drawn only to be seen; it is hidden from assistive tech
 * and takes no touch.
 */
export function SaveAction(props: {
  /** What it says; Save by default. */
  label?: string
  changed: boolean
  busy: boolean
  onPress: () => void
}): React.ReactElement {
  const { label = 'Save', changed, busy, onPress } = props
  const theme = useTheme()
  const motion = useStateMotion()
  const on = useSharedValue(changed ? 1 : 0)
  useEffect(() => {
    on.value = motion.timing(changed ? 1 : 0)
  }, [changed, on, motion])
  const face = useAnimatedStyle(() => ({ opacity: on.value }))
  return (
    <View>
      <View
        aria-hidden
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{ pointerEvents: 'none' }}
      >
        <Button
          compact
          label={label}
          disabled
          color={theme.idleActionColor}
          onPress={() => undefined}
        />
      </View>
      <Animated.View
        style={[
          {
            position: 'absolute',
            top: 0,
            right: 0,
            bottom: 0,
            left: 0,
            pointerEvents: changed ? 'auto' : 'none'
          },
          face
        ]}
      >
        <Button
          compact
          label={label}
          disabled={!changed || busy}
          busy={busy}
          color={theme.scoreActionColor}
          onPress={onPress}
        />
      </Animated.View>
    </View>
  )
}
