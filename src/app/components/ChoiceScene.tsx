import React from 'react'
import { ScrollView, Text, View } from 'react-native'

import { useInsets } from '../platform/safeArea'
import { useTheme } from '../theme/ThemeContext'
import { CancelAction } from './CancelAction'
import { ListCard } from './ListCard'
import { ListRow } from './ListRow'
import { Modal } from './Modal'
import { RadioMark } from './RadioMark'

export interface ChoicePageProps {
  title: string
  /** Its rows, or `children` for a page that draws its own. */
  choices?: Array<{
    id: string
    label: string
    selected: boolean
    onPress: () => void
  }>
  children?: React.ReactNode
  onClose: () => void
  /** The card's, and with `-cancel` after it the Cancel action's. */
  testID?: string
}

/**
 * A full-screen picker for collections that may grow beyond a phone viewport,
 * in a modal of its own. Keep it drawn and close it by `visible`: iOS leaves
 * a modal unmounted while still up on the screen, invisible over every touch.
 * Over a dialog, draw `ChoicePage` as its `cover` instead: iOS drops a modal
 * presented while another is up or going.
 */
export function ChoiceScene({
  visible = true,
  onClose,
  ...page
}: ChoicePageProps & { visible?: boolean }): React.ReactElement {
  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="fullScreen"
      onRequestClose={onClose}
    >
      <ChoicePage {...page} onClose={onClose} />
    </Modal>
  )
}

/** The page itself: its title, a red Cancel, and the rows, which scroll. */
export function ChoicePage({
  title,
  choices,
  children,
  onClose,
  testID
}: ChoicePageProps): React.ReactElement {
  const theme = useTheme()
  const insets = useInsets()
  return (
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
        <CancelAction
          testID={testID == null ? undefined : testID + '-cancel'}
          onPress={onClose}
        />
      </View>
      <ScrollView
        testID="choice-scene-rows"
        style={{ flex: 1 }}
        contentContainerStyle={{ padding: theme.rem(1) }}
      >
        {children}
        {choices != null && (
          <ListCard testID={testID}>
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
        )}
      </ScrollView>
    </View>
  )
}
