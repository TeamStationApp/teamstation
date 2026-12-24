import React, { useEffect, useRef } from 'react'
import { Pressable, Text, View } from 'react-native'

import type { ChatPin } from '../../common/api'
import { ButtonIcon } from '../components/ButtonIcon'
import { GlassView } from '../components/GlassView'
import { Reveal } from '../components/Reveal'
import { useMotionPreference } from '../components/useMotionPreference'
import { lstrings } from '../locales/strings'
import { useTheme } from '../theme/ThemeContext'
import { ChatCrossfade } from './ChatCrossfade'
import type { ChatHold } from './chatHold'
import { useDrawn } from './chatMotion'
import { orderedPins, pinPreview } from './chatPinsModel'
import type { MessageView } from './engine/apply'
import { HeldContent } from './HeldContent'

/** The words' fade out, and a frame or two. */
const FADE_OUT_MS = 150

/**
 * A compact personal summary floats above history without owning its scroll.
 * Its glass is as tall as what it holds, which grows down from its top edge
 * with the first pin and shrinks back with the last.
 */
export function PinnedMessageSummary(props: {
  pins: readonly ChatPin[]
  messages: readonly MessageView[]
  hold: ChatHold
  /** The number of the view its pins and messages are from. */
  from: number | undefined
  disabled?: boolean
  onJump: (id: string) => void
  onOpenList: () => void
  /** Comes as it is first drawn, rather than standing there at once. */
  appear?: boolean
  /** Once it has gone, after its last pin. */
  onGone?: () => void
  /** Its full height, whatever part of it shows as it comes and goes. */
  onHeight?: (height: number) => void
}): React.ReactElement | null {
  const theme = useTheme()
  const reduced = useMotionPreference(true)
  const pins = orderedPins(props.pins)
  const first = pins.at(0)
  const { drawn, gone } = useDrawn(first != null)
  const leaving = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(
    () => () => {
      clearTimeout(leaving.current)
    },
    []
  )
  const finish = (): void => {
    gone()
    props.onGone?.()
  }
  if (!drawn) return null
  const preview = first == null ? undefined : pinPreview(first, props.messages)
  const label = `${lstrings.chat_pinned_messages}: ${pins.length}`
  const hint = `${preview?.sender == null ? '' : preview.sender + ': '}${preview?.excerpt ?? ''}`
  return (
    <GlassView
      radius={theme.rem(1)}
      style={{
        borderRadius: theme.rem(1),
        // With Reduce Motion on the glass goes at once, and the words fade
        // out where it was.
        overflow: reduced ? 'visible' : 'hidden'
      }}
    >
      <Reveal
        brisk
        shown={first != null}
        appear={props.appear}
        onGone={() => {
          // With Reduce Motion on its words fade out from here.
          if (reduced) leaving.current = setTimeout(finish, FADE_OUT_MS)
          else finish()
        }}
      >
        <View
          testID="chat-pinned-content"
          onLayout={event => {
            props.onHeight?.(event.nativeEvent.layout.height)
          }}
          style={{
            borderRadius: theme.rem(1),
            overflow: 'hidden',
            borderWidth: 1,
            borderColor: theme.glassBorderColor
          }}
        >
          <HeldContent hold={props.hold} from={props.from}>
            <Pressable
              testID="chat-pinned-summary"
              accessibilityRole="button"
              accessibilityLabel={label}
              accessibilityHint={hint}
              accessibilityState={{ disabled: props.disabled === true }}
              disabled={props.disabled === true}
              onPress={() => {
                if (props.disabled === true || first == null) return
                if (pins.length === 1) props.onJump(first.messageId)
                else props.onOpenList()
              }}
              style={{
                minHeight: 48,
                flexDirection: 'row',
                alignItems: 'center',
                gap: theme.rem(0.625),
                paddingHorizontal: theme.rem(0.75),
                paddingVertical: theme.rem(0.5)
              }}
            >
              <ButtonIcon name="pin">
                <Text
                  accessibilityElementsHidden
                  importantForAccessibility="no"
                  style={{ color: theme.activeColor, fontSize: theme.rem(1.5) }}
                >
                  ⌖
                </Text>
              </ButtonIcon>
              <View style={{ flex: 1, minWidth: 0 }}>
                <ChatCrossfade
                  id={JSON.stringify([preview?.sender, preview?.excerpt])}
                >
                  <Text
                    numberOfLines={1}
                    style={{
                      fontFamily: theme.semiBoldTextFont,
                      fontSize: theme.rem(0.8125),
                      color: theme.activeColor
                    }}
                  >
                    {preview?.sender ?? lstrings.chat_pinned_messages}
                  </Text>
                  <Text
                    numberOfLines={1}
                    style={{
                      fontFamily: theme.regularTextFont,
                      fontSize: theme.rem(0.875),
                      color: theme.primaryTextColor
                    }}
                  >
                    {preview?.excerpt}
                  </Text>
                </ChatCrossfade>
              </View>
              {/* With one pin it takes no room, its gap included. */}
              <View
                style={{ marginLeft: pins.length > 1 ? 0 : -theme.rem(0.625) }}
              >
                <ChatCrossfade
                  id={pins.length > 1 ? String(pins.length) : undefined}
                >
                  <Text
                    testID="chat-pinned-count"
                    style={{
                      fontFamily: theme.semiBoldTextFont,
                      fontSize: theme.rem(0.875),
                      color: theme.activeColor
                    }}
                  >
                    {pins.length}
                  </Text>
                </ChatCrossfade>
              </View>
            </Pressable>
          </HeldContent>
        </View>
      </Reveal>
    </GlassView>
  )
}
