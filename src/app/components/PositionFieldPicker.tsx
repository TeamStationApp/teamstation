import React, { useCallback, useRef } from 'react'
import { Pressable, View } from 'react-native'
import Animated from 'react-native-reanimated'

import type { PlayerPosition } from '../../common/playerSettings'
import { useTheme } from '../theme/ThemeContext'
import { stateTransition } from './presenceMotion'

/** A toggle's disc and words blend between on, off and turned off. */
const DISC_CHANGE = stateTransition('backgroundColor')
const WORDS_CHANGE = stateTransition('color')
const DIMMING = stateTransition('opacity')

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

/** One position's toggle, where it stands on the field. */
const PositionToggle = React.memo(function PositionToggle({
  position,
  x,
  top,
  on,
  off,
  onToggle
}: {
  position: PlayerPosition
  x: number
  top: number
  on: boolean
  off: boolean
  onToggle: (position: PlayerPosition) => void
}): React.ReactElement {
  const theme = useTheme()
  return (
    <Pressable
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
        // `x` of the width the toggles can move across, the field's
        // less one toggle, as a share of the field: placed in its first
        // drawing, never moved once the field is measured.
        left: `${x * 100}%`,
        marginLeft: -x * TOGGLE,
        top,
        width: TOGGLE,
        height: TOGGLE,
        alignItems: 'center',
        justifyContent: 'center'
      }}
    >
      {/* The toggle's disc and its words blend to their new look as
          it is tapped on or off, or turned off: never in one frame. */}
      <Animated.View
        testID="positionToggleFace"
        style={[
          {
            position: 'absolute',
            inset: 0,
            alignItems: 'center',
            justifyContent: 'center',
            opacity: off ? 0.5 : 1
          },
          DIMMING
        ]}
      >
        <Animated.View
          style={[
            {
              position: 'absolute',
              inset: 0,
              borderRadius: TOGGLE / 2,
              borderWidth: 1,
              borderColor: theme.defaultBorderColor,
              backgroundColor: on
                ? theme.pillActiveBackground
                : theme.pillBackground
            },
            DISC_CHANGE
          ]}
        />
        <Animated.Text
          style={[
            {
              fontFamily: theme.semiBoldTextFont,
              fontSize: theme.rem(0.875),
              color: on ? theme.pillActiveTextColor : theme.pillTextColor
            },
            WORDS_CHANGE
          ]}
        >
          {position}
        </Animated.Text>
      </Animated.View>
    </Pressable>
  )
})

/**
 * The positions a player plays, chosen where they stand on a field. Only the
 * `offered` positions can be tapped; one the player holds that is not
 * offered (SF on a Baseball team) is drawn marked and cannot be tapped off,
 * since its save keeps it as stored.
 *
 * Each toggle is memoized and handed one tap handler that stays the same, so
 * a form redrawn on every keystroke redraws only the toggles that changed.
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
  const latest = useRef(onToggle)
  latest.current = onToggle
  const toggle = useCallback((position: PlayerPosition) => {
    latest.current(position)
  }, [])
  return (
    <View
      testID="Position field"
      style={{
        height: FIELD_HEIGHT,
        minWidth: FIELD_MIN_WIDTH,
        alignSelf: 'stretch'
      }}
    >
      {drawnSpots(offered, positions).map(({ position, x, top }) => (
        <PositionToggle
          key={position}
          position={position}
          x={x}
          top={top}
          on={positions.includes(position)}
          off={disabled || !offered.includes(position)}
          onToggle={toggle}
        />
      ))}
    </View>
  )
}
