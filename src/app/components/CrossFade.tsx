import React, { useEffect, useRef } from 'react'
import type { StyleProp, ViewStyle } from 'react-native'
import Animated from 'react-native-reanimated'

import { FADE_IN, FADE_OUT } from './presenceMotion'

/**
 * Its children, drawn anew whenever `value` changes: what was drawn fades out
 * where it stood (`FADE_OUT`, over the page) as what replaces it fades in
 * (`FADE_IN`), a cross-fade with or without Reduce Motion. Drawn first, they
 * stand at once: only a change on a screen already showing moves.
 */
export function CrossFade({
  value,
  style,
  children
}: {
  /** What its children say: a change of it is what cross-fades. */
  value: string
  style?: StyleProp<ViewStyle>
  children: React.ReactNode
}): React.ReactElement {
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  return (
    <Animated.View
      key={value}
      entering={mounted.current ? FADE_IN : undefined}
      exiting={FADE_OUT}
      style={style}
    >
      {children}
    </Animated.View>
  )
}
