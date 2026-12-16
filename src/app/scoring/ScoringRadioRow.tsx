import React from 'react'
import { Pressable, Text } from 'react-native'

import { RadioMark } from '../components/RadioMark'
import { useScoringSheetTheme } from './scoringSheetTheme'

/**
 * One choice in a scoring sheet's picker: its label at the left, the radio
 * mark at the right, a hairline under it. A tap only reports itself; the
 * sheet decides whether it posts, marks or closes.
 */
export function ScoringRadioRow({
  label,
  checked,
  disabled = false,
  onPress
}: {
  label: string
  checked: boolean
  disabled?: boolean
  onPress: () => void
}): React.ReactElement {
  const theme = useScoringSheetTheme()
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={label}
      accessibilityState={{ checked, disabled }}
      // react-native-web reads the checked state only from aria-checked.
      aria-checked={checked}
      disabled={disabled}
      onPress={onPress}
      style={{
        minHeight: 48,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        paddingVertical: 8,
        borderBottomWidth: 1,
        borderBottomColor: theme.scoringSurface.divider,
        opacity: disabled ? 0.5 : 1
      }}
    >
      <Text
        style={{
          flex: 1,
          color: theme.scoringSurface.text,
          fontFamily: theme.regularTextFont,
          fontSize: 16
        }}
      >
        {label}
      </Text>
      <RadioMark on={checked} />
    </Pressable>
  )
}
