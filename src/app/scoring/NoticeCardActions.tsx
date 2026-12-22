import React from 'react'
import { Pressable, Text, View } from 'react-native'

import { useTheme } from '../theme/ThemeContext'

/**
 * The gap between a notice card's lines and its row of actions: the card
 * dropped from the top of the scoring screen (the plan sync card, the rules
 * card).
 */
export const NOTICE_CARD_GAP = 10

/**
 * A notice card's row of actions, at its right. Actions too wide for one row
 * (a large text size) wrap to rows of their own, still at the right, never
 * past the card's edge.
 */
export function NoticeCardActions({
  testID,
  children
}: {
  testID?: string
  children: React.ReactNode
}): React.ReactElement {
  return (
    <View
      testID={testID}
      style={{
        flexDirection: 'row',
        flexWrap: 'wrap',
        justifyContent: 'flex-end',
        alignItems: 'center',
        columnGap: 12,
        rowGap: 8
      }}
    >
      {children}
    </View>
  )
}

/**
 * One of a notice card's actions: its words alone (Accept, Dismiss), or
 * `filled`, the card's main action on the safe colour (Try again, Game
 * rules).
 */
export function NoticeCardAction({
  label,
  filled = false,
  onPress
}: {
  label: string
  filled?: boolean
  onPress: () => void
}): React.ReactElement {
  const theme = useTheme()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={
        filled
          ? {
              minHeight: 44,
              paddingHorizontal: 16,
              borderRadius: theme.rem(theme.radiusRem),
              backgroundColor: theme.scoringSafeColor,
              justifyContent: 'center'
            }
          : { minHeight: 44, justifyContent: 'center', paddingHorizontal: 8 }
      }
    >
      <Text
        style={{
          color: filled
            ? theme.scoringDecisionText
            : theme.scoringInstructionText,
          fontFamily: theme.semiBoldTextFont
        }}
      >
        {label}
      </Text>
    </Pressable>
  )
}
