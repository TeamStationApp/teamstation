import React, { useState } from 'react'
import { Pressable, Text, View } from 'react-native'

import type { PlayerPosition } from '../../common/playerSettings'
import { useTheme } from '../theme/ThemeContext'

/** The box the field is drawn in, and each toggle's diameter. */
export const FIELD_HEIGHT = 382
export const FIELD_MIN_WIDTH = 156
export const TOGGLE = 48

/**
 * Where each position stands: a fraction of the width the toggles can move
 * across, and a top offset. DH stands alone beneath the field. EH is a
 * game's alone and is not offered.
 */
export const FIELD_SPOTS: ReadonlyArray<{
  position: PlayerPosition
  x: number
  top: number
}> = [
  { position: 'LF', x: 0, top: 28 },
  { position: 'CF', x: 0.5, top: 0 },
  { position: 'RF', x: 1, top: 28 },
  { position: '3B', x: 0, top: 142 },
  { position: 'SS', x: 0.28, top: 94 },
  { position: '2B', x: 0.72, top: 94 },
  { position: '1B', x: 1, top: 142 },
  { position: 'P', x: 0.5, top: 166 },
  { position: 'C', x: 0.5, top: 254 },
  { position: 'DH', x: 0.5, top: 334 }
]

/**
 * The spots whenever SF is drawn: a four-across outfield, SF left-centre and
 * CF right-centre on top, LF and RF below them, and the infield 12 pt lower,
 * SS and 2B 0.01 further out, so no two toggles meet at `FIELD_MIN_WIDTH`.
 */
export const TEN_FIELDER_SPOTS: ReadonlyArray<{
  position: PlayerPosition
  x: number
  top: number
}> = [
  { position: 'LF', x: 0, top: 52 },
  { position: 'SF', x: 0.25, top: 0 },
  { position: 'CF', x: 0.75, top: 0 },
  { position: 'RF', x: 1, top: 52 },
  { position: '3B', x: 0, top: 154 },
  { position: 'SS', x: 0.27, top: 106 },
  { position: '2B', x: 0.73, top: 106 },
  { position: '1B', x: 1, top: 154 },
  { position: 'P', x: 0.5, top: 178 },
  { position: 'C', x: 0.5, top: 266 },
  { position: 'DH', x: 0.5, top: 334 }
]

/** What the picker offers when it is not told: the nine and DH, no SF. */
const DEFAULT_OFFERED: readonly PlayerPosition[] = FIELD_SPOTS.map(
  spot => spot.position
)

/**
 * The spots drawn: every offered position and every one the player holds,
 * on `TEN_FIELDER_SPOTS` whenever SF is among them.
 */
export function drawnSpots(
  offered: readonly PlayerPosition[],
  positions: readonly PlayerPosition[]
): ReadonlyArray<{ position: PlayerPosition; x: number; top: number }> {
  const drawn = new Set([...offered, ...positions])
  const spots = drawn.has('SF') ? TEN_FIELDER_SPOTS : FIELD_SPOTS
  return spots.filter(spot => drawn.has(spot.position))
}

/**
 * The positions a player plays, chosen where they stand on a field. Only the
 * `offered` positions can be tapped; one the player holds that is not
 * offered (SF on a Baseball team) is drawn marked and cannot be tapped off,
 * since its save keeps it as stored.
 */
export function PositionFieldPicker({
  positions,
  onToggle,
  disabled = false,
  offered = DEFAULT_OFFERED
}: {
  positions: readonly PlayerPosition[]
  onToggle: (position: PlayerPosition) => void
  disabled?: boolean
  offered?: readonly PlayerPosition[]
}): React.ReactElement {
  const theme = useTheme()
  const [width, setWidth] = useState(FIELD_MIN_WIDTH)
  const free = Math.max(0, width - TOGGLE)
  return (
    <View
      testID="Position field"
      onLayout={event => {
        setWidth(event.nativeEvent.layout.width)
      }}
      style={{
        height: FIELD_HEIGHT,
        minWidth: FIELD_MIN_WIDTH,
        alignSelf: 'stretch'
      }}
    >
      {drawnSpots(offered, positions).map(({ position, x, top }) => {
        const on = positions.includes(position)
        const off = disabled || !offered.includes(position)
        return (
          <Pressable
            key={position}
            accessibilityRole="button"
            accessibilityLabel={`Player position ${position}`}
            accessibilityState={{ selected: on, disabled: off }}
            // react-native-web does not render `aria-selected` from
            // `accessibilityState` on a button, so the web says it directly.
            aria-selected={on}
            disabled={off}
            onPress={() => {
              onToggle(position)
            }}
            style={{
              position: 'absolute',
              left: free * x,
              top,
              width: TOGGLE,
              height: TOGGLE,
              borderRadius: TOGGLE / 2,
              alignItems: 'center',
              justifyContent: 'center',
              borderWidth: 1,
              borderColor: theme.defaultBorderColor,
              backgroundColor: on
                ? theme.pillActiveBackground
                : theme.pillBackground,
              opacity: off ? 0.5 : 1
            }}
          >
            <Text
              style={{
                fontFamily: theme.semiBoldTextFont,
                fontSize: theme.rem(0.875),
                color: on ? theme.pillActiveTextColor : theme.pillTextColor
              }}
            >
              {position}
            </Text>
          </Pressable>
        )
      })}
    </View>
  )
}
