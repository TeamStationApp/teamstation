import React from 'react'
import { View } from 'react-native'

import { useTheme } from '../theme/ThemeContext'
import { Badge } from './Badge'

/**
 * What a hero card shows, in the pill a search result row names its kind
 * with: League, Season, Division or Team. It sits at the card's top right,
 * before the gear, so the page says what it is.
 */
export function KindPill({
  label
}: {
  label: 'League' | 'Season' | 'Division' | 'Team'
}): React.ReactElement {
  return (
    <View testID="hero-kind-pill" accessibilityLabel={label}>
      <Badge label={label} compact raised />
    </View>
  )
}

/**
 * The kind over a visitor's Follow, at the card's right, as the team's card
 * stacks them: side by side they would leave a long name too little room and
 * push Follow past the card's margin on a phone.
 */
export function KindOverFollow({
  label,
  children
}: {
  label: React.ComponentProps<typeof KindPill>['label']
  children: React.ReactNode
}): React.ReactElement {
  const theme = useTheme()
  return (
    <View style={{ alignItems: 'flex-end', gap: theme.rem(theme.spaceXsRem) }}>
      <KindPill label={label} />
      {children}
    </View>
  )
}
