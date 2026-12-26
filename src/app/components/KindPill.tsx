import React from 'react'
import { View } from 'react-native'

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
