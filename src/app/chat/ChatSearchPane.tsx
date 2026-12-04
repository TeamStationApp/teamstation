import React, { useEffect, useMemo, useState } from 'react'
import { View } from 'react-native'

import { useTheme } from '../theme/ThemeContext'
import { type ChatSearchHit, searchCachedChats } from './chatSearch'
import { ChatActions, ChatSearchInput } from './ChatSearchControls'
import { ChatSearchResults } from './ChatSearchResults'
import type { ChatSearchSession } from './chatSearchSession'
import type { ChatScreenEngine } from './screenEngine'

export function ChatSearchPane(props: {
  engine: Pick<
    ChatScreenEngine,
    'chatSearchSource' | 'prepareSearchMembers' | 'subscribe'
  >
  session: ChatSearchSession
  query: string
  canStart: boolean
  narrow: boolean
  top: number
  bottom: number
  left: number
  right: number
  onNew: () => void
  onSelect: (hit: ChatSearchHit) => void
}): React.ReactElement {
  const theme = useTheme()
  const { engine } = props
  const [snapshot, setSnapshot] = useState(() => ({
    engine,
    source: engine.chatSearchSource?.()
  }))
  const source =
    snapshot.engine === engine ? snapshot.source : engine.chatSearchSource?.()
  useEffect(() => {
    const changed = (): void => {
      setSnapshot({ engine, source: engine.chatSearchSource?.() })
      engine.prepareSearchMembers?.()
    }
    const unsubscribe = engine.subscribe(event => {
      if (event.type === 'conversations' || event.type === 'conversation')
        changed()
    })
    changed()
    return unsubscribe
  }, [engine])
  const conversations = source?.conversations
  const hits = useMemo(
    () => searchCachedChats(conversations ?? [], props.query),
    [props.query, conversations]
  )
  const field = <ChatSearchInput session={props.session} query={props.query} />
  return (
    <View
      testID="chat-search-pane"
      style={{
        position: 'absolute',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        paddingTop: props.top,
        backgroundColor: theme.backgroundColor
      }}
    >
      {!props.narrow && (
        <View
          style={{
            paddingLeft: props.left,
            paddingRight: props.right,
            gap: 8,
            paddingBottom: 8
          }}
        >
          <ChatActions
            canStart={props.canStart}
            onNew={props.onNew}
            narrow={false}
            onSearch={() => {
              props.session.open()
            }}
          />
          {field}
        </View>
      )}
      <ChatSearchResults
        query={props.query}
        hits={hits}
        loading={source?.loading === true}
        failed={source?.failed === true}
        onRetry={() => {
          engine.prepareSearchMembers?.(true)
          setSnapshot({ engine, source: engine.chatSearchSource?.() })
        }}
        bottomClearance={props.narrow ? props.bottom + 60 : props.bottom}
        onSelect={props.onSelect}
      />
      {props.narrow && (
        <View
          style={{
            position: 'absolute',
            bottom: props.bottom,
            left: props.left,
            right: props.right
          }}
        >
          {field}
        </View>
      )}
    </View>
  )
}
