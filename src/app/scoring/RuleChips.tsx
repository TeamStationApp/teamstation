import React, { useMemo, useRef } from 'react'
import { View } from 'react-native'
import Animated, {
  Easing,
  FadingTransition,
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
import { FadeView } from '../components/FadeView'
import { useLeaving } from '../components/Reveal'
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
 * Whether the game draws any chip now (`ruleChipItems` is not empty), read
 * from its limits alone, without counting a play.
 */
export function hasRuleChips(state: GameState): boolean {
  return (
    homeRunLimitOf(state, 'away') != null ||
    homeRunLimitOf(state, 'home') != null ||
    runLimitOf(state) != null
  )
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

/** A chip's own key, which stays as its count changes. */
const chipKey = (chip: RuleChip): string => chip.key

/** Whether two lists of chips say the same. */
function sameChips(a: readonly RuleChip[], b: readonly RuleChip[]): boolean {
  return (
    a.length === b.length &&
    a.every((chip, i) => chip.key === b[i].key && chip.label === b[i].label)
  )
}

/**
 * The chips in a row: status pills, read at a glance, never pressed. Each
 * stays as its count changes, the new count cross-fading over the old. A
 * chip that comes or goes (the Runs chip as the last inning starts) fades
 * where it stands, and once it has gone the others slide to their new
 * places. The row going takes its chips with it as they stand.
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
  // The same list while the chips say the same, for `useLeaving`.
  // Counted once per game state, not on every render (a drag's frames).
  const now = useMemo(
    () => ruleChipItems(state, { away: teams.away, home: teams.home }),
    [state, teams.away, teams.home]
  )
  const chips = useRef(now)
  if (!sameChips(chips.current, now)) chips.current = now
  const { entries, gone } = useLeaving(chips.current, chipKey)
  if (entries.length === 0) return null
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
      {entries.map(entry => (
        <Animated.View key={entry.key} layout={reduced ? CROSS_FADE : SLIDE}>
          <FadeView
            shown={entry.shown}
            from={entry.fresh ? 0 : undefined}
            onHidden={() => {
              gone(entry.key)
            }}
          >
            <Badge label={entry.item.label} compact fade />
          </FadeView>
        </Animated.View>
      ))}
    </View>
  )
}
