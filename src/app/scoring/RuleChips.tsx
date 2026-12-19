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

/** One chip: what it counts, which stays as its count changes, and its words. */
export interface RuleChip {
  /** The team's home runs (`hr:away`, `hr:home`), or the half's runs (`runs`). */
  key: string
  label: string
}

/**
 * The game's limits as they stand, one chip each: a team's home runs over
 * the fence against its limit, away then home as the board lists them, and
 * the runs this half against the run limit in a capped half. Empty for a game
 * without limits, Baseball's included.
 */
export function ruleChipItems(
  state: GameState,
  teams: { away: string; home: string }
): RuleChip[] {
  const chips: RuleChip[] = []
  for (const side of ['away', 'home'] as const) {
    const limit = homeRunLimitOf(state, side)
    if (limit != null)
      chips.push({
        key: `hr:${side}`,
        label: sprintf(
          lstrings.scoring_chip_home_runs,
          teams[side],
          homeRunsOverFence(state, side),
          limit
        )
      })
  }
  const runLimit = runLimitOf(state)
  if (runLimit != null)
    chips.push({
      key: 'runs',
      label: sprintf(lstrings.scoring_chip_runs, halfRuns(state), runLimit)
    })
  return chips
}

/** The chips' words (`ruleChipItems`). */
export function ruleChips(
  state: GameState,
  teams: { away: string; home: string }
): string[] {
  return ruleChipItems(state, teams).map(chip => chip.label)
}

/**
 * The chips in a row: status pills, read at a glance, never pressed. Each
 * stays as its count changes, the new count cross-fading over the old.
 */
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
  const chips = ruleChipItems(state, teams)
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
        <Badge key={chip.key} label={chip.label} compact fade />
      ))}
    </View>
  )
}
