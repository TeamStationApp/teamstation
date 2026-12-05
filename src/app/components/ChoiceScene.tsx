import React from 'react'
import { ScrollView, Text, View } from 'react-native'

import { useInsets } from '../platform/safeArea'
import { useTheme } from '../theme/ThemeContext'
import { CancelAction } from './CancelAction'
import { ListCard } from './ListCard'
import { ListRow } from './ListRow'
import { Modal } from './Modal'
import { RadioMark } from './RadioMark'

/** A full-screen picker for collections that may grow beyond a phone viewport. */
export function ChoiceScene({
  title,
  choices,
  onClose
}: {
  title: string
  choices: Array<{
    id: string
    label: string
    selected: boolean
    onPress: () => void
  }>
  onClose: () => void
}): React.ReactElement {
  const theme = useTheme()
  const insets = useInsets()
  return (
    <Modal
      animationType="slide"
      presentationStyle="fullScreen"
      onRequestClose={onClose}
    >
      <View
        style={{
          flex: 1,
          paddingTop: insets.top,
          paddingBottom: insets.bottom,
          backgroundColor: theme.backgroundColor
        }}
      >
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            paddingHorizontal: theme.rem(1)
          }}
        >
          <Text
            accessibilityRole="header"
            style={{
              flex: 1,
              color: theme.primaryTextColor,
              fontFamily: theme.boldTextFont,
              fontSize: theme.rem(1.125)
            }}
          >
            {title}
          </Text>
          <CancelAction onPress={onClose} />
        </View>
        <ScrollView
          testID="choice-scene-rows"
          style={{ flex: 1 }}
          contentContainerStyle={{ padding: theme.rem(1) }}
        >
          <ListCard>
            {choices.map(c => (
              <ListRow
                key={c.id}
                title={c.label}
                accessibilityLabel={c.label}
                selected={c.selected}
                end={<RadioMark on={c.selected} />}
                onPress={() => {
                  onClose()
                  c.onPress()
                }}
              />
            ))}
          </ListCard>
        </ScrollView>
      </View>
    </Modal>
  )
}
