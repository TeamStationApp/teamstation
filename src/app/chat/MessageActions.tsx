import React, { useEffect, useRef } from 'react'
import { Pressable, Text, View, type ViewStyle } from 'react-native'

import { ButtonIcon } from '../components/ButtonIcon'
import { EASE_OUT_CSS } from '../components/presenceMotion'
import { lstrings } from '../locales/strings'
import { useTheme } from '../theme/ThemeContext'
import { ChatAside } from './ChatAside'
import { type Told, useTold } from './chatTold'
import { bindMessageTooltips, messageTooltipProps } from './chatWebInteractions'

interface MessageActionsProps {
  reply: boolean
  react: boolean
  onReply: () => void
  onReact: () => void
  onMore: (anchor: unknown) => void
  visible: boolean
}

/** A message's actions, on show while the pointer or the focus is on it. */
export function HoverActions(
  props: Omit<MessageActionsProps, 'visible'> & { hovered: Told<boolean> }
): React.ReactElement {
  const { hovered, ...rest } = props
  return <MessageActions {...rest} visible={useTold(hovered)} />
}

/** The browser's own fade: every row has these, and few are ever seen. */
function fades(visible: boolean): ViewStyle {
  // React Native's own styles name no transition; React Native Web's do.
  const fade: object = {
    opacity: visible ? 1 : 0,
    transitionProperty: 'opacity',
    transitionDuration: visible ? '160ms' : '120ms',
    transitionTimingFunction: EASE_OUT_CSS
  }
  return fade
}

export function MessageActions(props: MessageActionsProps): React.ReactElement {
  const theme = useTheme()
  const controls = useRef<React.ComponentRef<typeof View>>(null)
  useEffect(
    () => bindMessageTooltips(controls.current),
    [props.reply, props.react]
  )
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
    <View
      ref={controls}
      testID="chat-hover-actions"
      style={[{ flexDirection: 'row', gap }, fades(props.visible)]}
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
    </View>
  )
}
