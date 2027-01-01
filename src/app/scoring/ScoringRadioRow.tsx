import React from 'react'
import { Pressable, Text } from 'react-native'
import Animated from 'react-native-reanimated'

import { FadeOnChange } from '../components/FadeOnChange'
import { stateTransition } from '../components/presenceMotion'
import { RadioMark } from '../components/RadioMark'
import { useScoringSheetTheme } from './scoringSheetTheme'

/** A row waiting on its pick dims, blending to it and back. */
const DIMMING = stateTransition('opacity')

/**
 * One choice in a scoring sheet's picker: its label at the left, the radio
 * mark at the right, a hairline under it. A tap only reports itself; the
 * sheet decides whether it posts, marks or closes. A pick cross-fades the
 * mark from the bare ring to the ring with its dot (and the old pick back),
 * and a row the sheet turns off blends to its dimmed look: neither swaps in
 * one frame.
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
        paddingVertical: 8,
        justifyContent: 'center',
        borderBottomWidth: 1,
        borderBottomColor: theme.scoringSurface.divider
      }}
    >
      <Animated.View
        testID="scoringRadioRowFace"
        style={[
          {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 12,
            opacity: disabled ? 0.5 : 1
          },
          DIMMING
        ]}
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
        <FadeOnChange value={checked ? 'on' : 'off'}>
          <RadioMark
            on={checked}
            testID={checked ? 'scoringRadioOn' : 'scoringRadioOff'}
          />
        </FadeOnChange>
      </Animated.View>
    </Pressable>
  )
}
