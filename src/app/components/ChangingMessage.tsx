import React from 'react'
import { type StyleProp, Text, type TextStyle, View } from 'react-native'

import { ChangeFade } from './ChangeFade'
import { Reveal } from './Reveal'
import { useMotionPreference } from './useMotionPreference'

export interface ChangingMessageProps {
  message: string
  /** What stands under the message, when there is more to say. */
  detail?: string
  /** The space between the two. */
  gap: number
  messageStyle: StyleProp<TextStyle>
  detailStyle: StyleProp<TextStyle>
}

/**
 * A message and the detail under it, whose words change in place: the new
 * ones fade in over the old as the height eases to theirs. With Reduce
 * Motion on nothing eases or moves: a new detail fades in where the old one
 * was, and a new message, which could move the detail under it, takes both
 * with it, the old pair fading out where it stood.
 */
export function ChangingMessage({
  message,
  detail,
  gap,
  messageStyle,
  detailStyle
}: ChangingMessageProps): React.ReactElement {
  const reduced = useMotionPreference(true)
  const messageText = (
    <Text accessibilityRole="alert" style={messageStyle}>
      {message}
    </Text>
  )
  const detailText = <Text style={detailStyle}>{detail}</Text>
  if (reduced)
    return (
      <ChangeFade change={message}>
        {messageText}
        <ChangeFade change={detail ?? ''}>
          {detail != null && (
            <View style={{ paddingTop: gap }}>{detailText}</View>
          )}
        </ChangeFade>
      </ChangeFade>
    )
  return (
    <View style={{ gap }}>
      <Reveal resizes>
        <ChangeFade change={message}>{messageText}</ChangeFade>
      </Reveal>
      <Reveal shown={detail != null} resizes gapBefore={gap}>
        <ChangeFade change={detail ?? ''}>{detailText}</ChangeFade>
      </Reveal>
    </View>
  )
}
