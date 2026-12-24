import React from 'react'
import { Pressable, Text, View, type ViewStyle } from 'react-native'
import Animated from 'react-native-reanimated'

import { useEasedOpacity } from '../components/presenceMotion'
import type { Theme } from '../theme/types'
import { useScoringSheetTheme } from './scoringSheetTheme'

/** Shared by selectable player cards and cards hosted by a roster drag target. */
export function scoringPlayerCardStyle(
  theme: Theme,
  active = false
): ViewStyle {
  return {
    minHeight: 48,
    paddingHorizontal: 8,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: theme.scoringSurface.divider,
    backgroundColor: active
      ? theme.scoringSurface.active
      : theme.scoringSurface.idle
  }
}

export function ScoringPlayerCard({
  label,
  name,
  selected = false,
  disabled = false,
  onPress,
  children,
  trailing,
  width
}: {
  label: string
  name?: string
  selected?: boolean
  disabled?: boolean
  onPress: () => void
  children?: React.ReactNode
  trailing?: React.ReactNode
  width?: ViewStyle['width']
}): React.ReactElement {
  const theme = useScoringSheetTheme()
  // A card that becomes pressable brightens, and one that stops dims, in
  // place: on a wrapper, so the trailing switch beside it keeps its own look.
  const dim = useEasedOpacity(disabled ? 0.4 : 1)
  const pressable = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        ...scoringPlayerCardStyle(theme, pressed || selected),
        ...(trailing == null
          ? {}
          : {
              minWidth: 0,
              borderWidth: 0,
              backgroundColor:
                pressed || selected
                  ? theme.scoringSurface.active
                  : 'transparent'
            })
      })}
    >
      {children ?? (
        <Text
          style={{
            flex: 1,
            minWidth: 0,
            color: theme.scoringSurface.text,
            fontFamily: theme.semiBoldTextFont,
            fontSize: 13
          }}
        >
          {name ?? label}
        </Text>
      )}
    </Pressable>
  )
  // Plain, the wrapper takes the card's width and the card fills it; beside
  // a switch, it takes the card's share of the row and the switch stays out.
  const card = (
    <Animated.View
      style={[trailing == null ? { width } : { flex: 1, minWidth: 0 }, dim]}
    >
      {pressable}
    </Animated.View>
  )
  return trailing == null ? (
    card
  ) : (
    <View
      testID={`Player card ${label}`}
      style={{
        ...scoringPlayerCardStyle(theme, selected),
        width,
        paddingHorizontal: 0,
        paddingVertical: 0,
        gap: 0,
        overflow: 'hidden'
      }}
    >
      {card}
      <View
        style={{
          minHeight: 48,
          paddingHorizontal: 8,
          justifyContent: 'center',
          alignItems: 'center',
          flexShrink: 0
        }}
      >
        {trailing}
      </View>
    </View>
  )
}
