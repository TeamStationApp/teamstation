import React from 'react'
import { View } from 'react-native'

import {
  halfRuns,
  homeRunLimitOf,
  homeRunsOverFence,
  runLimitOf
} from '../../common/scoring/rules'
import type { GameState } from '../../common/scoring/state'
import { Badge } from '../components/Badge'
import { lstrings, sprintf } from '../locales/strings'

/**
 * The game's limits as they stand, one chip each: a team's home runs over
 * the fence against its limit, away then home as the board lists them, and
 * the runs this half against the run limit in a capped half. Empty for a game
 * without limits, Baseball's included.
 */
export function ruleChips(
  state: GameState,
  teams: { away: string; home: string }
): string[] {
  const chips: string[] = []
  for (const side of ['away', 'home'] as const) {
    const limit = homeRunLimitOf(state, side)
    if (limit != null)
      chips.push(
        sprintf(
          lstrings.scoring_chip_home_runs,
          teams[side],
          homeRunsOverFence(state, side),
          limit
        )
      )
  }
  const runLimit = runLimitOf(state)
  if (runLimit != null)
    chips.push(sprintf(lstrings.scoring_chip_runs, halfRuns(state), runLimit))
  return chips
}

/** The chips in a row: status pills, read at a glance, never pressed. */
export function RuleChips({
  state,
  teams,
  align = 'flex-end'
}: {
  state: GameState
  /** The team names as the board writes them. */
  teams: { away: string; home: string }
  align?: 'flex-start' | 'flex-end'
}): React.ReactElement | null {
  const chips = ruleChips(state, teams)
  if (chips.length === 0) return null
  return (
    <View
      testID="ruleChips"
      pointerEvents="none"
      style={{
        flexDirection: 'row',
        flexWrap: 'wrap',
        justifyContent: align,
        gap: 4
      }}
    >
      {chips.map(chip => (
        <Badge key={chip} label={chip} compact />
      ))}
    </View>
  )
}
