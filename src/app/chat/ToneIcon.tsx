import React, { useEffect, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import Animated from 'react-native-reanimated'

import { ButtonIcon } from '../components/ButtonIcon'
import { FADE_IN } from '../components/presenceMotion'

/**
 * A control's glyph, whose colour runs to a new one: the new is drawn over
 * the old as it fades in, in the same place.
 */
export function ToneIcon(props: {
  name: 'add' | 'mood' | 'send'
  color: string
  size?: number
}): React.ReactElement {
  const { name, color, size } = props
  const [tones, setTones] = useState<{ now: string; before?: string }>({
    now: color
  })
  if (tones.now !== color) setTones({ now: color, before: tones.now })
  useEffect(() => {
    if (tones.before == null) return
    const timer = setTimeout(() => {
      setTones(({ now }) => ({ now }))
    }, 200)
    return () => {
      clearTimeout(timer)
    }
  }, [tones])
  return (
    <View>
      {tones.before != null && (
        <View style={StyleSheet.absoluteFill}>
          <ButtonIcon name={name} size={size} color={tones.before} />
        </View>
      )}
      <Animated.View
        key={color}
        entering={tones.before == null ? undefined : FADE_IN}
      >
        <ButtonIcon name={name} size={size} color={color} />
      </Animated.View>
    </View>
  )
}
