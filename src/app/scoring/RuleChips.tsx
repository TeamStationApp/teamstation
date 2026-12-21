import React from 'react'
import { View } from 'react-native'
import Animated, {
  Easing,
  FadingTransition,
  LayoutAnimationConfig,
  LinearTransition,
  ReduceMotion
} from 'react-native-reanimated'

import {
  halfRuns,
  homeRunLimitOf,
  homeRunsOverFence,
  runLimitOf
} from '../../common/scoring/rules'
import type { GameState } from '../../common/scoring/state'
import { Badge } from '../components/Badge'
import { FADE_IN, FADE_OUT } from '../components/presenceMotion'
import { useMotionPreference } from '../components/useMotionPreference'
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

/**
 * A chip's neighbours slide to their new places as a chip comes or goes, on
 * `EASE_OUT`'s curve (a bezier the web can play too). Reduce Motion is read
 * by the row, which cross-fades them instead.
 */
const SLIDE = LinearTransition.duration(220)
  .easing(Easing.bezier(0.2, 0.9, 0.3, 1))
  .reduceMotion(ReduceMotion.Never)
const CROSS_FADE = FadingTransition.duration(160).reduceMotion(
  ReduceMotion.Never
)

/** The chips' words (`ruleChipItems`). */
export function ruleChips(
  state: GameState,
  teams: { away: string; home: string }
): string[] {
  return ruleChipItems(state, teams).map(chip => chip.label)
}

/**
 * The chips in a row: status pills, read at a glance, never pressed. Each
 * stays as its count changes, the new count cross-fading over the old. A
 * chip that comes or goes (the Runs chip as the last inning starts) fades
 * where it stands while the others slide to their new places.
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
  const reduced = useMotionPreference(true)
  const chips = ruleChipItems(state, teams)
  if (chips.length === 0) return null
  return (
    // The chips drawn with the row stand at once; one that comes later
    // fades in, one that goes fades out, and the others slide aside.
    <LayoutAnimationConfig skipEntering>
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
          <Animated.View
            key={chip.key}
            entering={FADE_IN}
            exiting={FADE_OUT}
            layout={reduced ? CROSS_FADE : SLIDE}
          >
            <Badge label={chip.label} compact fade />
          </Animated.View>
        ))}
      </View>
    </LayoutAnimationConfig>
  )
}
