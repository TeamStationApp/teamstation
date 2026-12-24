import React, { useEffect, useLayoutEffect, useRef } from 'react'
import { Pressable, Text, type View } from 'react-native'
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import { ButtonIcon } from '../components/ButtonIcon'
import { lstrings } from '../locales/strings'
import { useTheme } from '../theme/ThemeContext'
import { ChatAside } from './ChatAside'
import { eased } from './chatMotion'
import { bindMessageTooltips, messageTooltipProps } from './chatWebInteractions'

export function MessageActions(props: {
  reply: boolean
  react: boolean
  onReply: () => void
  onReact: () => void
  onMore: (anchor: unknown) => void
  visible: boolean
}): React.ReactElement {
  const theme = useTheme()
  const controls = useRef<React.ComponentRef<typeof View>>(null)
  useEffect(
    () => bindMessageTooltips(controls.current),
    [props.reply, props.react]
  )
  const { visible } = props
  const opacity = useSharedValue(visible ? 1 : 0)
  const seen = useRef(visible)
  useLayoutEffect(() => {
    if (seen.current === visible) return
    seen.current = visible
    opacity.value = withTiming(visible ? 1 : 0, eased(visible ? 160 : 120))
  }, [visible, opacity])
  const fades = useAnimatedStyle(() => ({ opacity: opacity.value }))
  const gap = theme.rem(0.125)
  const button = (
    label: string,
    content: React.ReactNode,
    press: (anchor: unknown) => void
  ): React.ReactElement => (
    <Pressable
      {...messageTooltipProps(label)}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={event => {
        press(event.currentTarget)
      }}
      style={{
        padding: theme.rem(0.375),
        borderRadius: theme.rem(0.5),
        backgroundColor: theme.cardBackgroundColor
      }}
    >
      {content}
    </Pressable>
  )
  return (
    <Animated.View
      ref={controls}
      testID="chat-hover-actions"
      style={[{ flexDirection: 'row', gap }, fades]}
    >
      <ChatAside shown={props.reply} gap={gap} side="right">
        {button(
          lstrings.chat_reply,
          <ButtonIcon name="reply">
            <Text
              style={{ color: theme.primaryTextColor, fontSize: theme.rem(1) }}
            >
              ↩
            </Text>
          </ButtonIcon>,
          props.onReply
        )}
      </ChatAside>
      <ChatAside shown={props.react} gap={gap} side="right">
        {button(
          lstrings.chat_send_emoji,
          <ButtonIcon name="mood" size={1} color={theme.primaryTextColor} />,
          props.onReact
        )}
      </ChatAside>
      {button(
        lstrings.chat_more_message_actions,
        <ButtonIcon name="more">
          <Text style={{ color: theme.primaryTextColor }}>•••</Text>
        </ButtonIcon>,
        props.onMore
      )}
    </Animated.View>
  )
}
