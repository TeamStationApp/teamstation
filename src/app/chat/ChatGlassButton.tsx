import React, { useEffect, useRef } from 'react'
import {
  Pressable,
  type StyleProp,
  StyleSheet,
  View,
  type ViewStyle
} from 'react-native'
import Animated from 'react-native-reanimated'

import { GlassView } from '../components/GlassView'
import { FADE_IN } from '../components/presenceMotion'
import { useTheme } from '../theme/ThemeContext'
import { ChatScale } from './ChatScale'

/** A round button's side, in points. */
export const GLASS_BUTTON_SIDE = 48

/** How much of the page's own colour lies on glass that is read over a photo. */
const LAYER = 0.7

/**
 * The page's colour over a piece of glass, under what it holds, so that words
 * and glyphs are read over a black photo and a white one alike. `whole` for
 * someone who asked for less transparency.
 */
export function GlassLayer(props: {
  radius: number
  whole: boolean
}): React.ReactElement {
  const theme = useTheme()
  return (
    <>
      <View
        style={[
          StyleSheet.absoluteFill,
          {
            borderRadius: props.radius,
            backgroundColor: theme.backgroundColor,
            opacity: props.whole ? 1 : LAYER
          }
        ]}
      />
      {/* Its edge: over the page itself the glass has the page's own colour. */}
      <View
        style={[
          StyleSheet.absoluteFill,
          {
            borderRadius: props.radius,
            borderWidth: 1,
            borderColor: theme.glassBorderColor
          }
        ]}
      />
    </>
  )
}

/**
 * A piece of glass that comes and goes over the page. The glass is at full
 * opacity from its first frame, and grows from next to nothing.
 */
export function ChatGlass(props: {
  shown: boolean
  radius: number
  /** Read over a photo: with the page's colour on it, or all of it. */
  layer?: 'part' | 'whole'
  /** Where it stands. */
  style?: StyleProp<ViewStyle>
  /** The glass's own id. */
  surfaceTestID?: string
  onLayout?: React.ComponentProps<typeof View>['onLayout']
  children: React.ReactNode
}): React.ReactElement {
  const { radius, layer } = props
  return (
    <ChatScale
      shown={props.shown}
      from={0.01}
      fadesIn={false}
      style={props.style}
    >
      <GlassView
        testID={props.surfaceTestID}
        onLayout={props.onLayout}
        radius={radius}
        {...(layer == null ? {} : { interactive: true, androidBlur: true })}
        style={{ borderRadius: radius }}
      >
        {layer != null && (
          <GlassLayer radius={radius} whole={layer === 'whole'} />
        )}
        {props.children}
      </GlassView>
    </ChatScale>
  )
}

/** A round glass button, whose glyph fades in as its glass grows. */
export function ChatGlassButton(props: {
  shown: boolean
  label: string
  onPress: () => void
  testID?: string
  surfaceTestID?: string
  layer?: 'part' | 'whole'
  style?: StyleProp<ViewStyle>
  /** It is at work, and takes no press. */
  busy?: boolean
  /** It takes no press, and says nothing of it. */
  disabled?: boolean
  pressRef?: React.Ref<React.ComponentRef<typeof View>>
  /** Its glyph. */
  children: React.ReactNode
}): React.ReactElement {
  const { busy, disabled } = props
  const first = useRef(true)
  useEffect(() => {
    first.current = false
  }, [])
  return (
    <ChatGlass
      shown={props.shown}
      radius={GLASS_BUTTON_SIDE / 2}
      layer={props.layer}
      style={props.style}
      surfaceTestID={props.surfaceTestID}
    >
      <Pressable
        ref={props.pressRef}
        testID={props.testID}
        accessibilityRole="button"
        accessibilityLabel={props.label}
        {...(busy == null
          ? {}
          : { accessibilityState: { busy, disabled: busy } })}
        disabled={busy === true || disabled === true}
        onPress={props.onPress}
        style={{
          minHeight: GLASS_BUTTON_SIDE,
          minWidth: GLASS_BUTTON_SIDE,
          alignItems: 'center',
          justifyContent: 'center'
        }}
      >
        <Animated.View entering={first.current ? undefined : FADE_IN}>
          {props.children}
        </Animated.View>
      </Pressable>
    </ChatGlass>
  )
}
