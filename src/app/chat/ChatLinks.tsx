import React, { useEffect } from 'react'
import { Text, View } from 'react-native'

import { ListRow, SectionHeader } from '../components'
import { EasedSwap } from '../components/EasedSwap'
import { MotionListCard } from '../components/MotionListCard'
import { lstrings, sprintf } from '../locales/strings'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { useChatAge } from './AgeGate'
import type { ChatLink } from './entityChats'

export type { ChatLink }

export interface ChatLinksProps {
  chats: ChatLink[]
  onOpen?: (chat: ChatLink) => void
  onLoadPreview?: (ids: string[]) => void
}

/** One bounded collection, with previews supplied only after authentication. */
export function ChatLinks(props: ChatLinksProps): React.ReactElement | null {
  const { chats, onOpen, onLoadPreview } = props
  // Rows and previews wait for the age confirmation; the screen asks for it.
  const chatOn = useChatAge().access === 'allowed'
  const styles = getStyles(useTheme())
  useEffect(() => {
    if (!chatOn) return
    onLoadPreview?.(chats.map(chat => chat.id))
  }, [chatOn, chats, onLoadPreview])
  if (!chatOn) return null
  return (
    <View style={styles.section} testID="entity-chats">
      <SectionHeader title={lstrings.chat_chats} />
      <EasedSwap id={chats.length === 0 ? 'none' : 'listed'} holdsEased>
        {chats.length === 0 ? (
          <Text style={styles.empty}>No chats available.</Text>
        ) : (
          <MotionListCard testID="entity-chat-list">
            {chats.map(chat => (
              <EasedSwap key={chat.id} id={chat.preview ?? ''} sequential>
                <ListRow
                  testID={`entity-chat-${chat.id}`}
                  title={chat.label ?? chat.title}
                  subtitle={chat.preview}
                  emblemIcon="chat"
                  accessibilityLabel={sprintf(
                    lstrings.chat_open_chat,
                    chat.label ?? chat.title
                  )}
                  onPress={() => onOpen?.(chat)}
                />
              </EasedSwap>
            ))}
          </MotionListCard>
        )}
      </EasedSwap>
    </View>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  section: { gap: theme.rem(theme.spaceMdRem) },
  empty: {
    color: theme.secondaryTextColor,
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375)
  }
}))
