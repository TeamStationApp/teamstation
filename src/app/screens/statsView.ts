import type { BattingRow, PitchingRow } from '../../common/api'
import type { StatFlags } from '../../common/statFlags'
import type { HeaderAction } from '../components/HeaderPill'
import { lstrings } from '../locales/strings'
import {
  advancedBattingColumnsFor,
  advancedPitchingColumnsFor,
  battingColumnsFor,
  pitchingColumnsFor,
  rispBattingColumnsFor,
  rispPitchingColumnsFor,
  type StatColumn
} from './statColumns'

export type { StatColumn }

/** Which figures a page's batting and pitching tables show. */
export type StatsView = 'simple' | 'advanced'

type Line = BattingRow | PitchingRow

/**
 * The view these lines are drawn in when `advanced` is chosen: the simple one
 * where none of them has an advanced figure, as before their games have been
 * counted. A section drawn so has no pill either.
 */
export function statsViewOf(
  rows: readonly Line[],
  advanced: boolean
): StatsView {
  return advanced && rows.some(row => row.advanced != null)
    ? 'advanced'
    : 'simple'
}

/**
 * The columns of a view's table, or of the scoring-position table under the
 * advanced one (`risp`). LBFP only where each row is one game.
 */
export function statColumnsOf(
  kind: 'batting' | 'pitching',
  view: StatsView | 'risp',
  flags: StatFlags,
  singleGame = false
): Array<StatColumn<Line>> {
  const batting = {
    simple: battingColumnsFor,
    advanced: advancedBattingColumnsFor,
    risp: rispBattingColumnsFor
  }
  const pitching = {
    simple: (of: StatFlags) => pitchingColumnsFor(of, { singleGame }),
    advanced: advancedPitchingColumnsFor,
    risp: rispPitchingColumnsFor
  }
  return (
    kind === 'batting' ? batting[view](flags) : pitching[view](flags)
  ) as Array<StatColumn<Line>>
}

/**
 * Whether a line has a figure with a runner in scoring position: a plate
 * appearance, or for a pitcher a pitch too, to a batter who finished his with
 * nobody there, or never did. Pitches not known are a figure, a dash, so the
 * rows listed are those their total was made of.
 */
export function inScoringPosition(row: Line): boolean {
  const risp = row.advanced?.risp
  if (risp == null) return false
  return 'bf' in risp ? risp.bf > 0 || risp.pitches !== 0 : risp.pa > 0
}

/**
 * The pill that switches the page's tables, named for the view a tap goes to.
 * It is one pill whatever it says, so it keeps its focus as it switches.
 */
export function advancedPill(
  kind: 'batting' | 'pitching',
  advanced: boolean,
  onAdvanced: (advanced: boolean) => void
): HeaderAction {
  const batting = kind === 'batting'
  return {
    id: 'stats-view',
    testID: `${kind}-stats-view`,
    label: advanced ? lstrings.stats_simple : lstrings.stats_advanced,
    accessibilityLabel: advanced
      ? batting
        ? lstrings.stats_simple_batting
        : lstrings.stats_simple_pitching
      : batting
        ? lstrings.stats_advanced_batting
        : lstrings.stats_advanced_pitching,
    onPress: () => {
      onAdvanced(!advanced)
    }
  }
}
