import React from 'react'
import { type StyleProp, Text, type TextStyle, View } from 'react-native'

import { CrossFade } from './CrossFade'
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
      <CrossFade change={message}>
        {messageText}
        <CrossFade change={detail ?? ''}>
          {detail != null && (
            <View style={{ paddingTop: gap }}>{detailText}</View>
          )}
        </CrossFade>
      </CrossFade>
    )
  return (
    <View style={{ gap }}>
      <Reveal resizes>
        <CrossFade change={message}>{messageText}</CrossFade>
      </Reveal>
      <Reveal shown={detail != null} resizes gapBefore={gap}>
        <CrossFade change={detail ?? ''}>{detailText}</CrossFade>
      </Reveal>
    </View>
  )
}
