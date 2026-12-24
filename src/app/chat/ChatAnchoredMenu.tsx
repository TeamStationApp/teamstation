import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native'
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { lstrings } from '../locales/strings'
import { useTheme } from '../theme/ThemeContext'
import { type ChatBounds, menuPosition } from './chatInteractionModel'
import { eased } from './chatMotion'
import { ChatOverlayPortal } from './ChatOverlayHost'
import { bindPopupKeys, watchMessageAnchor } from './chatWebInteractions'

interface ChatAnchoredMenuProps {
  anchor: unknown
  label: string
  onClose: () => void
  /** It fades out where it stands, whatever becomes of its anchor. */
  closing?: boolean
  /** Once it has, after `closing`. */
  onClosed?: () => void
  children: React.ReactNode
}

export function ChatAnchoredMenu(
  props: ChatAnchoredMenuProps
): React.ReactElement {
  return (
    <ChatOverlayPortal>
      <AnchoredFrame {...props} />
    </ChatOverlayPortal>
  )
}
function AnchoredFrame(props: ChatAnchoredMenuProps): React.ReactElement {
  const theme = useTheme()
  const viewport = useWindowDimensions()
  const [bounds, setBounds] = useState<ChatBounds>({
    x: 8,
    y: 8,
    width: 0,
    height: 0
  })
  const [size, setSize] = useState({ width: 224, height: 160 })
  const panel = useRef<React.ComponentRef<typeof View>>(null)
  const close = useRef(props.onClose)
  close.current = props.onClose
  const closing = props.closing === true
  const closingNow = useRef(closing)
  closingNow.current = closing
  const closed = useRef(props.onClosed)
  closed.current = props.onClosed
  const end = useCallback(() => {
    closed.current?.()
  }, [])
  const opacity = useSharedValue(1)
  const fading = useAnimatedStyle(() => ({ opacity: opacity.value }))
  useEffect(() => {
    if (closing)
      opacity.value = withTiming(0, eased(120), done => {
        if (done === true) scheduleOnRN(end)
      })
  }, [closing, opacity, end])
  useEffect(
    () =>
      watchMessageAnchor(
        props.anchor,
        next => {
          if (closingNow.current) return
          setBounds(previous =>
            JSON.stringify(previous) === JSON.stringify(next) ? previous : next
          )
        },
        () => {
          if (!closingNow.current) close.current()
        }
      ),
    [props.anchor]
  )
  useEffect(
    () =>
      bindPopupKeys(
        panel.current,
        () => {
          close.current()
        },
        true,
        false,
        undefined,
        props.anchor
      ),
    [props.anchor]
  )
  const position = menuPosition(bounds, size, viewport)
  return (
    <View
      style={[
        StyleSheet.absoluteFill,
        { zIndex: 100, pointerEvents: closing ? 'none' : 'auto' }
      ]}
      accessibilityViewIsModal
    >
      <Pressable
        style={StyleSheet.absoluteFill}
        accessibilityRole="button"
        accessibilityLabel={lstrings.chat_cancel}
        onPress={props.onClose}
      />
      <Animated.View
        ref={panel}
        accessibilityLabel={props.label}
        onLayout={event => {
          setSize(event.nativeEvent.layout)
        }}
        style={[
          {
            position: 'absolute',
            ...position,
            width: Math.min(224, viewport.width - 16),
            maxHeight: viewport.height - 16,
            backgroundColor: theme.cardBackgroundColor,
            borderColor: theme.defaultBorderColor,
            borderWidth: 1,
            borderRadius: theme.rem(0.75),
            padding: theme.rem(0.25),
            gap: theme.rem(0.125),
            boxShadow: '0 4px 20px rgba(0,0,0,0.16)'
          },
          fading
        ]}
      >
        {props.children}
      </Animated.View>
    </View>
  )
}
