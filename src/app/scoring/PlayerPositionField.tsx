import React, { useCallback, useRef, useState } from 'react'
import { View } from 'react-native'

import { BASEBALL_GAME_RULES } from '../../common/scoring/gameRules'
import type { PlayerDraft } from './playerDraft'
import { ScoringPill } from './ScoringPill'
import { type Position, positionsFor } from './scoringTypes'

export const POSITION_BUTTON_SIZE = 48
export const PLAYER_POSITION_SPOTS = [
  { position: 'LF', x: 0, y: 28 },
  { position: 'CF', x: 0.5, y: 0 },
  { position: 'RF', x: 1, y: 28 },
  { position: '3B', x: 0, y: 142 },
  { position: 'SS', x: 0.28, y: 94 },
  { position: '2B', x: 0.72, y: 94 },
  { position: '1B', x: 1, y: 142 },
  { position: 'P', x: 0.5, y: 166 },
  { position: 'C', x: 0.5, y: 254 }
] as const

/**
 * The spots when the short fielder is drawn: a four-across outfield (LF and
 * RF a row below SF and CF) and the infield moved down 12 points, SS and 2B
 * out by 0.01 so no two toggles meet at the 156-point minimum.
 */
export const TEN_FIELDER_SPOTS = [
  { position: 'LF', x: 0, y: 52 },
  { position: 'SF', x: 0.25, y: 0 },
  { position: 'CF', x: 0.75, y: 0 },
  { position: 'RF', x: 1, y: 52 },
  { position: '3B', x: 0, y: 154 },
  { position: 'SS', x: 0.27, y: 106 },
  { position: '2B', x: 0.73, y: 106 },
  { position: '1B', x: 1, y: 154 },
  { position: 'P', x: 0.5, y: 178 },
  { position: 'C', x: 0.5, y: 266 }
] as const

/**
 * The spots this field draws: the offered positions and any the player
 * already holds, on `TEN_FIELDER_SPOTS` whenever SF is among them.
 */
export function positionSpots(
  offered: readonly string[],
  held: readonly string[]
): ReadonlyArray<{ position: string; x: number; y: number }> {
  const drawn = (position: string): boolean =>
    offered.includes(position) || held.includes(position)
  const spots = drawn('SF') ? TEN_FIELDER_SPOTS : PLAYER_POSITION_SPOTS
  return spots.filter(spot => drawn(spot.position))
}

/** Baseball's nine, offered when the host names no rules. */
const BASEBALL_NINE = positionsFor(BASEBALL_GAME_RULES.rules)

/**
 * One position's pill. Memoized, and handed a tap handler that stays the
 * same, so a form redrawn on every keystroke redraws only the pills that
 * changed.
 */
const PositionPill = React.memo(function PositionPill({
  position,
  selected,
  disabled,
  onToggle
}: {
  position: string
  selected: boolean
  disabled: boolean
  onToggle: (position: string) => void
}): React.ReactElement {
  return (
    <ScoringPill
      label={position}
      accessibilityLabel={`Player position ${position}`}
      selected={selected}
      disabled={disabled}
      size={POSITION_BUTTON_SIZE}
      onPress={() => {
        onToggle(position)
      }}
    />
  )
})

/** Fixed-size controls form a field within the form's right-hand column. */
export function PlayerPositionField({
  positions,
  offered = BASEBALL_NINE,
  onToggle
}: {
  positions: PlayerDraft['positions']
  /**
   * The fielding positions the game offers; the nine by default. A held
   * position not offered is drawn marked and cannot be tapped off: a save
   * keeps it.
   */
  offered?: readonly Position[]
  onToggle: (position: string) => void
}): React.ReactElement {
  const [width, setWidth] = useState(156)
  const latest = useRef(onToggle)
  latest.current = onToggle
  const toggle = useCallback((position: string) => {
    latest.current(position)
  }, [])
  const button = (position: string, disabled = false): React.ReactElement => (
    <PositionPill
      position={position}
      selected={positions.includes(position)}
      disabled={disabled}
      onToggle={toggle}
    />
  )
  return (
    <View
      testID="Player position field"
      onLayout={event => {
        setWidth(event.nativeEvent.layout.width)
      }}
      style={{ height: 382, minWidth: 156 }}
    >
      {positionSpots(offered, positions).map(spot => (
        <View
          key={spot.position}
          testID={`Position spot ${spot.position}`}
          style={{
            position: 'absolute',
            left: (width - POSITION_BUTTON_SIZE) * spot.x,
            top: spot.y
          }}
        >
          {button(
            spot.position,
            !(offered as readonly string[]).includes(spot.position)
          )}
        </View>
      ))}
      <View
        testID="Extra hitter positions"
        style={{
          position: 'absolute',
          top: 334,
          alignSelf: 'center',
          flexDirection: 'row',
          gap: 12
        }}
      >
        {button('DH')}
        {button('EH')}
      </View>
    </View>
  )
}
