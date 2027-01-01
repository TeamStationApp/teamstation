import type { GameState } from './state'

/** Events that set a half up without starting it. */
export const SETUP_CODES: ReadonlySet<string> = new Set([
  'placed_runner',
  'ts_batting_order',
  'ts_courtesy_runner'
])

/**
 * The last play finished gave the home side the lead as it batted, in any
 * inning: the scorer may be about to end the game there, so nothing is played
 * after it until he plays on.
 */
export function wonByLastPlay(state: GameState): boolean {
  const { currentInning, isTopInning, teams } = state.liveData.linescore
  const last = state.liveData.plays.allPlays.at(-1)
  const lead = teams.home.runs - teams.away.runs
  if (
    isTopInning ||
    lead <= 0 ||
    last?.about.inning !== currentInning ||
    last.about.halfInning !== 'bottom'
  )
    return false
  return (
    lead <= last.runners.filter(row => row.movement.runScored === true).length
  )
}
