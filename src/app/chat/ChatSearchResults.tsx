import React from 'react'
import { FlatList, Pressable, Text, View } from 'react-native'

import { lstrings } from '../locales/strings'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { ChatAvatar } from './ChatAvatar'
import { conversationIdentity } from './chatIdentityModel'
import { conversationPill, conversationTitle, timeLabel } from './chatModel'
import type { ChatSearchHit } from './chatSearch'

function hitKey(hit: ChatSearchHit): string {
  return hit.kind === 'chat' ? hit.chat.id : hit.chat.id + ':' + hit.messageId
}

export function ChatSearchResults(props: {
  hits: ChatSearchHit[]
  query: string
  loadingMembers: boolean
  failedMembers: boolean
  onRetry: () => void
  onSelect: (hit: ChatSearchHit) => void
  bottomClearance: number
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  return (
    <FlatList
      testID="chat-search-results"
      keyboardShouldPersistTaps="handled"
      style={styles.fill}
      data={props.hits}
      keyExtractor={hitKey}
      contentContainerStyle={{ paddingBottom: props.bottomClearance }}
      ListEmptyComponent={
        props.query.trim() !== '' ? (
          <Text style={styles.hint}>{lstrings.chat_search_no_results}</Text>
        ) : undefined
      }
      ListFooterComponent={
        props.loadingMembers ? (
          <Text accessibilityLiveRegion="polite" style={styles.hint}>
            {lstrings.chat_search_reading_members}
          </Text>
        ) : props.failedMembers ? (
          <View style={styles.errorRow}>
            <Text style={styles.secondary}>
              {lstrings.chat_search_members_unavailable}
            </Text>
            <Pressable accessibilityRole="button" onPress={props.onRetry}>
              <Text style={styles.retry}>{lstrings.common_retry}</Text>
            </Pressable>
          </View>
        ) : undefined
      }
      renderItem={({ item }) => (
        <Pressable
          accessibilityRole="button"
          testID={
            item.kind === 'message'
              ? 'chat-search-message-' + item.messageId
              : 'chat-search-conversation-' + item.chat.id
          }
          style={({ pressed }) => [styles.row, pressed && styles.pressed]}
          onPress={() => {
            props.onSelect(item)
          }}
        >
          <ChatAvatar identity={conversationIdentity(item.chat)} />
          <View style={styles.copy}>
            <View style={styles.line}>
              <Text numberOfLines={2} style={styles.title}>
                {[conversationTitle(item.chat), conversationPill(item.chat)]
                  .filter(Boolean)
                  .join(' · ')}
              </Text>
              <Text style={styles.secondary}>{timeLabel(item.at)}</Text>
            </View>
            {item.kind === 'message' && (
              <>
                <Text numberOfLines={1} style={styles.secondary}>
                  {item.senderName}
                </Text>
                <Text numberOfLines={3} style={styles.message}>
                  {item.excerpt.before}
                  <Text style={styles.match}>{item.excerpt.match}</Text>
                  {item.excerpt.after}
                </Text>
              </>
            )}
          </View>
        </Pressable>
      )}
    />
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  fill: { flex: 1, minHeight: 0 },
  row: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderColor: theme.defaultBorderColor
  },
  pressed: { backgroundColor: theme.highlightRowActiveBackground },
  line: {
    flexDirection: 'row' as const,
    alignItems: 'baseline' as const,
    gap: 6
  },
  title: {
    flex: 1,
    color: theme.primaryTextColor,
    fontFamily: theme.semiBoldTextFont
  },
  secondary: {
    color: theme.secondaryTextColor,
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.8)
  },
  copy: { flex: 1, minWidth: 0, gap: 2 },
  message: { color: theme.primaryTextColor, fontFamily: theme.regularTextFont },
  match: {
    color: theme.buttonTextColor,
    backgroundColor: theme.primaryButtonColor,
    fontFamily: theme.semiBoldTextFont
  },
  hint: {
    padding: 14,
    color: theme.secondaryTextColor,
    fontFamily: theme.regularTextFont
  },
  errorRow: {
    flexDirection: 'row' as const,
    gap: 10,
    alignItems: 'center' as const,
    padding: 14
  },
  retry: { color: theme.linkTextColor, fontFamily: theme.semiBoldTextFont }
}))
