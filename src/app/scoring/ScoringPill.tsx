import React from 'react'
import { Pressable } from 'react-native'
import Animated from 'react-native-reanimated'

import { stateTransition } from '../components/presenceMotion'
import { useScoringSheetTheme } from './scoringSheetTheme'

/** A pill's fill, edge and words blend between picked, pressed and not. */
const FILL_CHANGE = stateTransition('backgroundColor', 'borderColor')
const WORDS_CHANGE = stateTransition('color')
const DIMMING = stateTransition('opacity')

/** A pressable whose own style blends, as the pill turns off and on. */
const TogglePressable = Animated.createAnimatedComponent(Pressable)

/**
 * Content-sized pills wrap in their parent's flex row without shortening
 * text. A pick, a press or a pill turned off blends to its new look, never
 * swapping it in one frame.
 */
export function ScoringPill({
  label,
  accessibilityLabel = label,
  selected = false,
  disabled = false,
  size,
  onPress
}: {
  label: string
  accessibilityLabel?: string
  selected?: boolean
  disabled?: boolean
  size?: number
  onPress: () => void
}): React.ReactElement {
  const theme = useScoringSheetTheme()
  const badge = theme.scoringSurface.badges.green
  return (
    <TogglePressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ selected, disabled }}
      aria-pressed={selected}
      disabled={disabled}
      onPress={onPress}
      style={[
        {
          minHeight: size ?? 44,
          width: size,
          maxWidth: '100%',
          justifyContent: 'center',
          paddingHorizontal: size == null ? 22 : 10,
          paddingVertical: 8,
          borderRadius: theme.radiusPill,
          opacity: disabled ? 0.4 : 1
        },
        DIMMING
      ]}
    >
      {({ pressed }) => (
        <>
          <Animated.View
            testID="scoringPillFill"
            style={[
              {
                position: 'absolute',
                inset: 0,
                borderRadius: theme.radiusPill,
                borderWidth: 1,
                borderColor: selected
                  ? theme.scoringSurface.accent
                  : badge.border,
                backgroundColor:
                  selected || pressed
                    ? theme.scoringSurface.active
                    : badge.background
              },
              FILL_CHANGE
            ]}
          />
          <Animated.Text
            style={[
              {
                // Inside the edge, as the words stood within the border.
                margin: 1,
                fontFamily: theme.semiBoldTextFont,
                fontSize: 14,
                textAlign: 'center',
                color: selected ? theme.scoringSurface.activeText : badge.text
              },
              WORDS_CHANGE
            ]}
          >
            {label}
          </Animated.Text>
        </>
      )}
    </TogglePressable>
  )
}
