import React, { useId } from 'react'
import { ScrollView, Text, View } from 'react-native'

import { useInsets } from '../platform/safeArea'
import { useTheme } from '../theme/ThemeContext'
import { CancelAction } from './CancelAction'
import { ListCard } from './ListCard'
import { ListRow } from './ListRow'
import { Modal } from './Modal'
import { RadioMark } from './RadioMark'

interface PageChoice {
  id: string
  label: string
  /** A line under the label, read whole, which a screen reader says after it. */
  detail?: string
  selected: boolean
  onPress: () => void
}

export interface ChoicePageProps {
  title: string
  choices: PageChoice[]
  /**
   * Lets a label wrap rather than end in an ellipsis: for names that may
   * differ only past the first line, such as two fields of one venue.
   */
  wraps?: boolean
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
  wraps = false,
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
        <ListCard testID={testID}>
          {choices.map(c => (
            <ChoiceRow
              key={c.id}
              choice={c}
              wraps={wraps}
              onPress={() => {
                onClose()
                c.onPress()
              }}
            />
          ))}
        </ListCard>
      </ScrollView>
    </View>
  )
}

function ChoiceRow({
  choice,
  wraps,
  onPress
}: {
  choice: PageChoice
  wraps: boolean
  onPress: () => void
}): React.ReactElement {
  const { label, detail, selected } = choice
  const detailID = useId()
  return (
    <ListRow
      title={label}
      titleNumberOfLines={wraps ? 0 : undefined}
      accessibilityLabel={label}
      accessibilityHint={detail}
      describedBy={detail == null ? undefined : detailID}
      subtitle={detail}
      subtitleID={detailID}
      subtitleNumberOfLines={0}
      selected={selected}
      end={<RadioMark on={selected} />}
      onPress={onPress}
    />
  )
}
