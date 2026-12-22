import type { RunAheadStep } from '../gameRules/types'
import { rulesOf } from './gameRules'
import { type GameState, isEmptySpot, type Side } from './state'

/**
 * How long a game lasts under its rules: when a lead ends it, when it is a
 * regulation game, whether a tie may stand, and who starts an extra inning on
 * base. Questions only: nothing here changes a game.
 */

const battingSide = (state: GameState): Side =>
  state.liveData.linescore.isTopInning ? 'away' : 'home'

/** Events that set a half up without starting it. */
export const SETUP_CODES: ReadonlySet<string> = new Set([
  'placed_runner',
  'ts_batting_order',
  'ts_courtesy_runner'
])

/**
 * Nothing has been played in the half now up: no play, no pitch, no runner's
 * move. The automatic outs of empty spots due first are nobody's play.
 */
export function halfUnbegun(state: GameState): boolean {
  const { currentInning, isTopInning } = state.liveData.linescore
  const { allPlays, currentPlay } = state.liveData.plays
  const last = allPlays.findLast(
    play => play.result.eventType !== 'ts_automatic_out'
  )
  if (
    last?.about.inning === currentInning &&
    last.about.halfInning === (isTopInning ? 'top' : 'bottom')
  )
    return false
  return (
    currentPlay == null ||
    (currentPlay.result.eventType === '' &&
      currentPlay.playEvents.every(
        event =>
          event.isSubstitution === true || SETUP_CODES.has(event.details.code)
      ))
  )
}

/**
 * The innings each side's lead counts after: the visitors' after the full
 * innings played, the home side's also once the visitors have batted in the
 * inning, as the home side need not bat again.
 */
function inningsFor(state: GameState): Record<Side, number> {
  const { currentInning, isTopInning, outs } = state.liveData.linescore
  const over = outs >= 3
  return {
    away: !isTopInning && over ? currentInning : currentInning - 1,
    home: !isTopInning || over ? currentInning : currentInning - 1
  }
}

function leader(state: GameState): { side: Side; lead: number } | null {
  const { away, home } = state.liveData.linescore.teams
  if (away.runs === home.runs) return null
  return away.runs > home.runs
    ? { side: 'away', lead: away.runs - home.runs }
    : { side: 'home', lead: home.runs - away.runs }
}

/**
 * The run-ahead step that ends the game now, or null. It is met at the start
 * of a half, and while the home side bats the moment it leads by the margin.
 * Where the home side always bats, only a full inning ends the game. A step
 * the scorer dismissed is not met again in the same half.
 */
export function runAheadReached(state: GameState): RunAheadStep | null {
  if (state.final || state.pending != null) return null
  const { runAhead, runAheadHomeAlwaysBats } = rulesOf(state).rules
  if (runAhead.length === 0) return null
  const ahead = leader(state)
  if (ahead == null) return null
  const { currentInning, isTopInning } = state.liveData.linescore
  if (isTopInning) {
    if (!halfUnbegun(state)) return null
  } else if (ahead.side === 'away' || runAheadHomeAlwaysBats) return null
  const dismissed = state.meta.runAheadDismissed
  if (dismissed?.inning === currentInning && dismissed.top === isTopInning)
    return null
  const innings = inningsFor(state)[ahead.side]
  return (
    runAhead
      .filter(step => step.afterInning <= innings && step.lead <= ahead.lead)
      .sort((a, b) => b.afterInning - a.afterInning)
      .at(0) ?? null
  )
}

/**
 * The last play finished won the game for the home side as it batted: it took
 * the lead in the last scheduled inning or later, or a lead the run-ahead rule
 * ends the game at. Nothing is played after it unless the scorer plays on.
 */
export function wonByLastPlay(state: GameState): boolean {
  const { currentInning, isTopInning } = state.liveData.linescore
  const last = state.liveData.plays.allPlays.at(-1)
  const ahead = leader(state)
  if (
    isTopInning ||
    ahead?.side !== 'home' ||
    last?.about.inning !== currentInning ||
    last.about.halfInning !== 'bottom'
  )
    return false
  const scored = last.runners.filter(
    row => row.movement.runScored === true
  ).length
  const { scheduledInnings } = rulesOf(state).rules
  const step = runAheadReached(state)
  return (
    (scheduledInnings != null &&
      currentInning >= scheduledInnings &&
      ahead.lead <= scored) ||
    (step != null && ahead.lead - scored < step.lead)
  )
}

/**
 * Whether a game ended now is a regulation game, or null when its rules set
 * no such length. The home side's lead counts once the visitors have batted.
 */
export function regulationState(
  state: GameState
): 'regulation' | 'notYet' | null {
  const { regulationAfter } = rulesOf(state).rules
  if (regulationAfter == null) return null
  const innings = inningsFor(state)[leader(state)?.side ?? 'away']
  return innings >= regulationAfter ? 'regulation' : 'notYet'
}

/** The game is tied and its rules play on until there is a winner. */
export function asksAboutTie(state: GameState): boolean {
  return leader(state) == null && !rulesOf(state).rules.tiesAllowed
}

/**
 * The player the rules put on second to start the half now up, or null: the
 * one before the leadoff batter in the order, past any empty spots. A game
 * with a winner after its scheduled innings is over, so the visitors get no
 * runner to start another inning.
 */
export function extraInningRunnerOf(state: GameState): number | null {
  const { extraInningRunner: rule, scheduledInnings } = rulesOf(state).rules
  const { currentInning, isTopInning } = state.liveData.linescore
  if (rule == null || currentInning < rule.fromInning) return null
  if (
    isTopInning &&
    scheduledInnings != null &&
    currentInning > scheduledInnings &&
    leader(state) != null
  )
    return null
  const { battingOrder, battingIndex } =
    state.liveData.boxscore.teams[battingSide(state)]
  const due = battingOrder[battingIndex]
  for (let back = 1; back < battingOrder.length; back++) {
    const id =
      battingOrder[
        (battingIndex - back + battingOrder.length) % battingOrder.length
      ]
    if (id !== due && !isEmptySpot(id)) return id
  }
  return null
}
