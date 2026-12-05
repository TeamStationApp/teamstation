import React from 'react'
import { Keyboard, Pressable, View } from 'react-native'

import { Button } from '../components'
import { ButtonIcon } from '../components/ButtonIcon'
import { SearchField } from '../components/SearchField'
import { lstrings } from '../locales/strings'
import { useTheme } from '../theme/ThemeContext'
import type { ChatSearchSession } from './chatSearchSession'

export function ChatActions(props: {
  canStart: boolean
  onNew: () => void
  onSearch: () => void
  narrow: boolean
}): React.ReactElement {
  return (
    <View
      testID="chat-actions"
      style={{
        flexDirection: 'row',
        gap: 8,
        alignItems: 'center',
        justifyContent: props.narrow ? 'space-between' : 'flex-start'
      }}
    >
      {props.canStart && (
        <Button
          label={lstrings.chat_new_message}
          icon="edit"
          compact
          onPress={props.onNew}
        />
      )}
      <Button
        label={lstrings.chat_search_action}
        icon="search"
        compact
        onPress={props.onSearch}
        testID="chat-search-open"
      />
    </View>
  )
}

export function ChatSearchInput(props: {
  session: ChatSearchSession
  query: string
}): React.ReactElement {
  const theme = useTheme()
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      <View style={{ flex: 1 }}>
        <SearchField
          testID="chat-search-field"
          autoFocus
          refocusOnClear
          placeholder={lstrings.chat_search_placeholder}
          value={props.query}
          onChangeText={text => {
            props.session.query(text)
          }}
        />
      </View>
      <Pressable
        testID="chat-search-close"
        accessibilityRole="button"
        accessibilityLabel={lstrings.chat_search_close}
        onPress={() => {
          Keyboard.dismiss()
          props.session.close()
        }}
        style={{
          width: 44,
          height: 44,
          borderRadius: 22,
          borderWidth: 1,
          borderColor: theme.defaultBorderColor,
          backgroundColor: theme.cardBackgroundColor,
          alignItems: 'center',
          justifyContent: 'center'
        }}
      >
        <ButtonIcon name="close" size={1.25} color={theme.primaryTextColor} />
      </Pressable>
    </View>
  )
}
