import React from 'react'
import { Pressable, Text, View } from 'react-native'

import { lstrings, sprintf } from '../locales/strings'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { BubbleLane } from './BubbleFrame'
import { ChatCrossfade } from './ChatCrossfade'
import type { MessagePressGesture } from './chatInteractionModel'
import type { QuoteView } from './engine/apply'

const LINE = 3
const PADDING_REM = 0.5

/** Names a quote's words: they crossfade as it changes. */
export function quoteId(quote: QuoteView, userId: string | undefined): string {
  return JSON.stringify([
    quote.status === 'unavailable',
    quote.authorId === userId,
    quote.authorName,
    quote.snippet
  ])
}

export function ReplyQuote(props: {
  quote: QuoteView
  userId?: string
  onJump?: (id: string) => void
  messageGesture?: MessagePressGesture
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  // An original older than the loaded history is not shown from the reply's
  // encrypted snapshot, which is no authority for who wrote what: the quote
  // says only that it replies to an earlier message, until that loads.
  const earlier = props.quote.status === 'unavailable'
  const name = earlier
    ? lstrings.chat_quote_earlier
    : props.quote.authorId === props.userId
      ? lstrings.chat_you
      : (props.quote.authorName ?? lstrings.chat_former_member)
  const words = earlier ? lstrings.chat_quote_show : props.quote.snippet
  const contents = (
    <BubbleLane eases inset={LINE + 2 * theme.rem(PADDING_REM)}>
      <ChatCrossfade
        id={quoteId(props.quote, props.userId)}
        style={styles.words}
      >
        <Text style={styles.name}>{name}</Text>
        <Text style={styles.text} numberOfLines={3}>
          {words}
        </Text>
      </ChatCrossfade>
    </BubbleLane>
  )
  if (props.onJump == null) return <View style={styles.quote}>{contents}</View>
  return (
    <Pressable
      {...props.messageGesture?.pressProps}
      accessibilityRole="button"
      accessibilityLabel={
        earlier
          ? lstrings.chat_jump_earlier_reply
          : sprintf(lstrings.chat_jump_reply, name, props.quote.snippet)
      }
      onPress={event => {
        if (props.messageGesture?.canOpen(event) === false) return
        props.onJump?.(props.quote.id)
      }}
      style={styles.quote}
    >
      {contents}
    </Pressable>
  )
}
const getStyles = cacheStyles((theme: Theme) => ({
  quote: {
    borderLeftWidth: LINE,
    overflow: 'hidden',
    borderLeftColor: theme.activeColor,
    borderRadius: theme.rem(0.375),
    backgroundColor: theme.containerBackgroundColor,
    paddingHorizontal: theme.rem(PADDING_REM),
    paddingVertical: theme.rem(0.375)
  },
  words: { gap: theme.rem(0.125) },
  name: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.75),
    fontWeight: '600',
    color: theme.activeColor
  },
  text: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.8125),
    color: theme.secondaryTextColor
  }
}))
