import React, { useMemo, useRef } from 'react'
import { Pressable, ScrollView, Text } from 'react-native'

import type { ChatPin } from '../../common/api'
import { useLeaving } from '../components/Reveal'
import { lstrings } from '../locales/strings'
import { useTheme } from '../theme/ThemeContext'
import { ChatActionOverlay } from './ChatActionOverlay'
import { ChatCrossfade } from './ChatCrossfade'
import { orderedPins, pinPreview } from './chatPinsModel'
import { ChatRow } from './ChatRow'
import type { MessageView } from './engine/apply'

const keyOf = (pin: ChatPin): string => pin.messageId

/**
 * The person's pins in this chat. It closes with its last pin, drawing the
 * pins it last had.
 */
export function PinnedMessages(props: {
  pins: ChatPin[]
  messages: MessageView[]
  onJump: (id: string) => void
  onClose: () => void
  closing?: boolean
  onClosed?: () => void
}): React.ReactElement {
  const theme = useTheme()
  const held = useRef(props.pins)
  if (props.pins.length > 0) held.current = props.pins
  const pins = held.current
  // The rows are told apart by identity: a new order only with new pins.
  const ordered = useMemo(() => orderedPins(pins), [pins])
  const rows = useLeaving(ordered, keyOf)
  return (
    <ChatActionOverlay
      label={lstrings.chat_pinned_messages}
      onClose={props.onClose}
      closing={props.closing}
      onClosed={props.onClosed}
    >
      <Text
        style={{
          fontFamily: theme.semiBoldTextFont,
          fontSize: theme.rem(1),
          color: theme.primaryTextColor,
          padding: theme.rem(0.5)
        }}
      >
        {lstrings.chat_pinned_messages}
      </Text>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        style={{ maxHeight: theme.rem(24) }}
      >
        {rows.entries.map(({ key, item: pin, shown, fresh }) => {
          const preview = pinPreview(pin, props.messages)
          return (
            <ChatRow
              key={key}
              shown={shown}
              appear={fresh}
              resizes
              onGone={() => {
                rows.gone(key)
              }}
            >
              <Pressable
                testID={`chat-pin-${pin.messageId}`}
                accessibilityRole="button"
                accessibilityLabel={preview.excerpt}
                onPress={() => {
                  props.onJump(pin.messageId)
                }}
                style={{
                  minHeight: 48,
                  padding: theme.rem(0.75),
                  borderBottomWidth: 1,
                  borderColor: theme.defaultBorderColor
                }}
              >
                <ChatCrossfade
                  id={JSON.stringify([preview.sender, preview.excerpt])}
                >
                  {preview.sender != null && (
                    <Text
                      style={{
                        fontFamily: theme.semiBoldTextFont,
                        color: theme.activeColor
                      }}
                    >
                      {preview.sender}
                    </Text>
                  )}
                  <Text
                    numberOfLines={3}
                    style={{
                      fontFamily: theme.regularTextFont,
                      color: theme.primaryTextColor
                    }}
                  >
                    {preview.excerpt}
                  </Text>
                </ChatCrossfade>
              </Pressable>
            </ChatRow>
          )
        })}
        {pins.length === 0 && (
          <Text
            style={{
              color: theme.secondaryTextColor,
              padding: theme.rem(0.75)
            }}
          >
            {lstrings.chat_no_pinned_messages}
          </Text>
        )}
      </ScrollView>
    </ChatActionOverlay>
  )
}
