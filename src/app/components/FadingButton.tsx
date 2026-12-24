import React, { useEffect, useRef } from 'react'
import { StyleSheet, View } from 'react-native'
import Animated, {
  useAnimatedStyle,
  useSharedValue
} from 'react-native-reanimated'

import { Button } from './Button'
import { useStateMotion } from './stateMotion'

/**
 * A button that eases between enabled and disabled (`ui-state-animation`):
 * the enabled face fades in over the disabled one on the UI thread, and out
 * again, where `Button` alone changes in one frame. The disabled face is
 * drawn only to be seen; it is hidden from assistive tech and takes no touch.
 */
export function FadingButton({
  label,
  enabled,
  busy = false,
  compact = false,
  color,
  disabledColor = color,
  onPress
}: {
  label: string
  enabled: boolean
  busy?: boolean
  compact?: boolean
  /** The enabled face's fill. */
  color: string
  /** The disabled face's fill, drawn at half: `color` unless given. */
  disabledColor?: string
  onPress: () => void
}): React.ReactElement {
  const motion = useStateMotion()
  const on = useSharedValue(enabled ? 1 : 0)
  useEffect(() => {
    on.value = motion.timing(enabled ? 1 : 0)
  }, [enabled, on, motion])
  const face = useAnimatedStyle(() => ({ opacity: on.value }))
  // `Button` draws itself at half once disabled. The face that is fading out
  // keeps the look it had, so the fade starts from what was on screen.
  const dimmed = useRef(busy)
  if (enabled) dimmed.current = busy
  return (
    <View>
      <View
        aria-hidden
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{ pointerEvents: 'none' }}
      >
        <Button
          compact={compact}
          label={label}
          disabled
          color={disabledColor}
          onPress={() => undefined}
        />
      </View>
      <Animated.View
        style={[
          StyleSheet.absoluteFill,
          { pointerEvents: enabled ? 'auto' : 'none' },
          face
        ]}
      >
        <Button
          compact={compact}
          label={label}
          disabled={!enabled || busy}
          busy={busy}
          color={color}
          style={!enabled && !dimmed.current && { opacity: 1 }}
          onPress={onPress}
        />
      </Animated.View>
    </View>
  )
}
