import React, { useEffect, useRef } from 'react'
import { Pressable, type StyleProp, type ViewStyle } from 'react-native'
import Animated from 'react-native-reanimated'

import { GlassView } from '../components/GlassView'
import { FADE_IN } from '../components/presenceMotion'
import { ChatScale } from './ChatScale'

/** A round button's side, in points. */
const SIDE = 48

/**
 * A round glass button that comes and goes over the page. Its glass is at
 * full opacity from its first frame, and grows from next to nothing as its
 * glyph fades in.
 */
export function ChatGlassButton(props: {
  shown: boolean
  label: string
  onPress: () => void
  testID?: string
  /** The glass's own id. */
  surfaceTestID?: string
  /** Where it stands. */
  style?: StyleProp<ViewStyle>
  /** Its glyph. */
  children: React.ReactNode
}): React.ReactElement {
  const first = useRef(true)
  useEffect(() => {
    first.current = false
  }, [])
  return (
    <ChatScale
      shown={props.shown}
      from={0.01}
      fadesIn={false}
      style={props.style}
    >
      <GlassView
        testID={props.surfaceTestID}
        radius={SIDE / 2}
        style={{ borderRadius: SIDE / 2 }}
      >
        <Pressable
          testID={props.testID}
          accessibilityRole="button"
          accessibilityLabel={props.label}
          onPress={props.onPress}
          style={{
            minHeight: SIDE,
            minWidth: SIDE,
            alignItems: 'center',
            justifyContent: 'center'
          }}
        >
          <Animated.View entering={first.current ? undefined : FADE_IN}>
            {props.children}
          </Animated.View>
        </Pressable>
      </GlassView>
    </ChatScale>
  )
}
