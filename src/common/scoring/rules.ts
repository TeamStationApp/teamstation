import type { GameRules } from '../gameRules/types'
import type {
  PitchCall,
  RunnerReason,
  ScoringAction,
  Trajectory
} from './actions'
import { runAheadReached } from './gameLength'
import { type GameRulesForGame, rulesOf } from './gameRules'
import {
  addPlayer,
  applyRoster,
  baseIds,
  battersOf,
  battingSide,
  begun,
  canSwitchBatter,
  emptySpotWaits,
  fieldingSide,
  freshGame,
  newSetup,
  type Override,
  overrideOf,
  recordsOverrideReplacement,
  refOf,
  type RosterPlayer,
  validateRoster
} from './lineup'
import { type HomeRunKind, homeRunKind, isFair, PARK } from './park'
import {
  copyState,
  type FielderRef,
  type GamePlay,
  type GameSetup,
  type GameState,
  isPosition,
  type Movement,
  type PlayEvent,
  type Position,
  type Resolution,
  type ResolutionOutcome,
  type Side
} from './state'

/**
 * Questions about a game the caller already has. Nothing here changes a game:
 * the scoring screen asks before it acts — to grey out a choice, filter a
 * list, or refuse a drag — and never works baseball out for itself.
 */

export {
  addPlayer,
  baseIds,
  battersOf,
  battingSide,
  canSwitchBatter,
  emptySpotWaits,
  fieldingSide,
  freshGame,
  homeRunKind,
  isFair,
  newSetup,
  overrideOf,
  PARK,
  refOf,
  validateRoster
}
export type { HomeRunKind, Override, RosterPlayer }

/** The latest runner error may move more runners before another pitch. */
export function previousRunnerError(
  state: GameState,
  reason: string | undefined,
  defender: FielderRef | undefined,
  eventIndex?: number
): number | undefined {
  const play = state.liveData.plays.currentPlay
  if (play == null || defender == null) return
  const lastPitch = play.playEvents.findLastIndex(event => event.isPitch)
  const charges = play.runners.filter(runner =>
    runner.credits.some(credit =>
      ['f_throwing_error', 'f_fielding_error'].includes(credit.credit)
    )
  )
  const latest =
    eventIndex ?? Math.max(...charges.map(r => r.details.playIndex ?? -1))
  const prior = charges.find(runner => runner.details.playIndex === latest)
  const kind =
    reason === 'Throwing Error'
      ? 'f_throwing_error'
      : reason === 'Fielding Error'
        ? 'f_fielding_error'
        : undefined
  if (
    prior?.details.playIndex != null &&
    prior.details.playIndex > lastPitch &&
    prior.credits.some(
      credit =>
        (isPosition(defender)
          ? credit.player == null && credit.position === defender
          : credit.player?.id === defender) && credit.credit === kind
    )
  )
    return prior.details.playIndex
}

/** Exact current order identity for transient lineup acceptance. */
export function battingLineupKey(state: GameState): string {
  const side = battingSide(state)
  return `${state.liveData.linescore.currentInning}:${side}:${state.liveData.boxscore.teams[side].battingOrder.join(',')}`
}
/** Readiness now; a supplied acceptance key also guards partial orders. */
export function currentSetupError(
  state: GameState,
  acceptedLineup?: string | null
): string | undefined {
  // Only a pitcher is needed: anyone else's position can be played by a
  // stand-in, whom nobody is credited for.
  if (state.liveData.boxscore.teams[fieldingSide(state)].defense.P == null)
    return 'Missing pitcher'
  const count =
    state.liveData.boxscore.teams[battingSide(state)].battingOrder.length
  if (count === 0) return 'No players in lineup'
  if (
    count < rulesOf(state).rules.fullLineup &&
    acceptedLineup !== undefined &&
    acceptedLineup !== battingLineupKey(state)
  )
    return 'Accept the current batting lineup before scoring.'
  // A choice the division pair left to game start decides the game's rules,
  // which lock at its first pitch.
  if (rulesOf(state).pending.length > 0 && !begun(state))
    return "Answer the game's rule choices before scoring"
}

/** The over-the-fence home runs `side` may hit in this game; null is no limit. */
export function homeRunLimitOf(state: GameState, side: Side): number | null {
  return rulesOf(state).homeRunLimit[side]
}

/**
 * The game's plays so far: every filed one, and the current one while it is
 * open. A play just filed is in the list already, so it is not read twice.
 */
function playsSoFar(state: GameState): GamePlay[] {
  const { allPlays, currentPlay } = state.liveData.plays
  return currentPlay == null || currentPlay.about.isComplete
    ? allPlays
    : [...allPlays, currentPlay]
}

/** The team at bat in a play. */
const battedIn = (play: GamePlay): Side =>
  play.about.halfInning === 'top' ? 'away' : 'home'

/**
 * The kind of a home run `side` hit that was said to be neither: over the
 * fence when `side` has a limit, and in the park when it has none.
 */
export function unsaidHomeRunKind(state: GameState, side: Side): HomeRunKind {
  return homeRunLimitOf(state, side) == null ? 'in-park' : 'out-of-park'
}

/**
 * The home runs over the fence `side` has hit, from the game's plays, a home
 * run with no kind read by `unsaidHomeRunKind`. A home run returned to a
 * triple, or past the limit (`ts_hr_over_limit`), is no home run.
 */
export function homeRunsOverFence(state: GameState, side: Side): number {
  const unsaid = unsaidHomeRunKind(state, side)
  return playsSoFar(state).filter(
    play =>
      battedIn(play) === side &&
      play.result.eventType === 'home_run' &&
      (play.source.teamstation.homeRunKind ?? unsaid) === 'out-of-park'
  ).length
}

/** `side` has a home-run limit and has hit that many over the fence. */
export function atHomeRunLimit(state: GameState, side: Side): boolean {
  const limit = homeRunLimitOf(state, side)
  return limit != null && homeRunsOverFence(state, side) >= limit
}

/**
 * The runs the batting team may score this half, or null when the game's run
 * limit does not apply to this inning: there is none, the inning is not on
 * its list, or the limit spares the scheduled last inning and any after it.
 */
export function runLimitOf(state: GameState): number | null {
  const { runsPerHalfInning: limit, rules } = rulesOf(state)
  if (limit == null) return null
  const inning = state.liveData.linescore.currentInning
  if (limit.innings !== 'all' && !limit.innings.includes(inning)) return null
  if (
    limit.exemptLastAndExtra &&
    rules.scheduledInnings != null &&
    inning >= rules.scheduledInnings
  )
    return null
  return limit.runs
}

/**
 * The runs the batting team has scored this half, from its plays alone: the
 * open play, then the filed ones back from the last, up to the first play of
 * another half. A play the engine scored counts its runners who scored; a
 * run taken back is not one. A play read from its document (`appeared`, with
 * no runners) counts what the document's score added to the play's before
 * it, the filed play at the index before its own.
 */
export function halfRuns(state: GameState): number {
  const line = state.liveData.linescore
  const half = line.isTopInning ? 'top' : 'bottom'
  const score = line.isTopInning ? 'awayScore' : 'homeScore'
  const { allPlays, currentPlay } = state.liveData.plays
  const inHalf = (play: GamePlay): boolean =>
    play.about.inning === line.currentInning && play.about.halfInning === half
  const runsOf = (play: GamePlay, index: number): number =>
    play.appeared != null
      ? play.result[score] - (allPlays[index - 1]?.result[score] ?? 0)
      : play.runners.filter(runner => runner.movement.runScored === true).length
  // A play just filed is in the list already, so it is not read twice.
  let runs =
    currentPlay != null && !currentPlay.about.isComplete && inHalf(currentPlay)
      ? runsOf(currentPlay, allPlays.length)
      : 0
  for (let index = allPlays.length - 1; index >= 0; index--) {
    if (!inHalf(allPlays[index])) break
    runs += runsOf(allPlays[index], index)
  }
  return runs
}

/** The batting team's runs this half have reached the run limit. */
export function runLimitReached(state: GameState): boolean {
  const limit = runLimitOf(state)
  return limit != null && halfRuns(state) >= limit
}

/** Why this roster could not be taken now, or undefined when it could. */
export function rosterError(
  state: GameState,
  setup: GameSetup,
  nextBatter?: number,
  /** Whether the save keeps each side's batting slot (`keepSlot`). */
  keepSlot = false
): string | undefined {
  return applyRoster(
    state,
    setup,
    nextBatter,
    {},
    false,
    keepSlot,
    recordsOverrideReplacement(state)
  ).error
}

export const ADVANCE_SAFE_REASONS = [
  'Steal',
  'Wild Pitch',
  'Passed Ball',
  'Throwing Error',
  'Fielding Error',
  'Defensive Indifference',
  'Other'
] as const
export const ADVANCE_OUT_REASONS = [
  'Caught Stealing',
  'Offensive Interference',
  'Out on Appeal',
  'Other'
] as const
export const STATIONARY_OUT_REASONS = [
  'Picked Off',
  'Offensive Interference',
  'Out on Appeal',
  'Other'
] as const

/** A runner who left his base on a ball caught in the air and was put out getting back. */
export const DID_NOT_TAG_UP = 'Did Not Tag Up'
/**
 * The reasons for a runner put out back at his base while the play of a ball
 * caught in the air is still open. A pickoff is a throw before a pitch, so it
 * is not among them.
 */
export const CAUGHT_BALL_RETURN_OUT_REASONS = [
  DID_NOT_TAG_UP,
  'Offensive Interference',
  'Out on Appeal',
  'Other'
] as const

/**
 * The reasons a scorer chooses from for a runner who moved between pitches,
 * or, with `caughtBall`, for one put out back at his base on a caught ball,
 * in a game played under `rules`: without the plays the rules turn off
 * (`ruledOut`), and with Left Base Early for an out where the rules make it
 * one. A list the rules leave as it is, as baseball's, is the list itself.
 */
export function runnerReasons(
  move: {
    decision?: 'safe' | 'out'
    from: number
    to: number
    caughtBall?: boolean
  },
  rules: GameRulesForGame
): readonly string[] {
  if (move.decision === 'safe')
    return reasonsUnder(ADVANCE_SAFE_REASONS, rules.rules, false)
  if (move.from !== move.to)
    return reasonsUnder(ADVANCE_OUT_REASONS, rules.rules, true)
  return move.caughtBall === true
    ? CAUGHT_BALL_RETURN_OUT_REASONS
    : reasonsUnder(STATIONARY_OUT_REASONS, rules.rules, true)
}

/**
 * `reasons` without the plays `rules` turn off, and for an out with Left
 * Base Early before Other where the rules make it an out. `reasons` itself
 * when nothing changes.
 */
export function reasonsUnder<T extends string>(
  reasons: readonly T[],
  rules: GameRules,
  out: boolean
): readonly string[] {
  const off: readonly string[] = ruledOut(rules)
  const kept: string[] = reasons.filter(reason => !off.includes(reason))
  if (out && rules.outReasons.includes('leftBaseEarly')) {
    const other = kept.indexOf('Other')
    kept.splice(other < 0 ? kept.length : other, 0, 'Left Base Early')
  }
  return kept.length === reasons.length &&
    kept.every((reason, i) => reason === reasons[i])
    ? reasons
    : kept
}

/** The engine's reason for a runner out the scorer chose from a menu. */
export function runnerOutReason(reason: string): RunnerReason {
  // Not tagging up on a catch is the batter's catch putting him out: doubled off.
  return reason === DID_NOT_TAG_UP ? 'Ball Caught' : (reason as RunnerReason)
}

/** How many bases each hit, and an error, gives every runner. */
export const HIT_BASES: Partial<Record<ResolutionOutcome, number>> = {
  Single: 1,
  Error: 1,
  Double: 2,
  Triple: 3,
  'Home Run': 4
}

/**
 * The batted outs made by a throw on the ground, which send every other
 * runner up a base when the result asks for it. A caught ball and batter
 * interference are not among them.
 */
export const GROUND_OUTS: readonly string[] = ['Ground Out', 'Out at First']

/**
 * Whether `id` can field a ball: a player on defense, or a stand-in at a
 * position of the game (`positions`) nobody plays.
 */
export function canField(
  defense: Readonly<Partial<Record<Position, { id: number } | null>>>,
  id: FielderRef,
  positions: readonly Position[]
): boolean {
  if (isPosition(id)) return positions.includes(id) && defense[id] == null
  return Object.values(defense).some(player => player?.id === id)
}

/** The trajectory a launch angle falls in, in the scorer's own terms. */
export function trajectoryOf(angle: number): Trajectory {
  const value = Math.round(angle)
  return value >= 48
    ? 'popup'
    : value >= 35
      ? 'fly_ball'
      : value >= 10
        ? 'line_drive'
        : value >= -25
          ? 'ground_ball'
          : 'chopper'
}

const TRAJECTORY_LABELS: Record<Trajectory, string> = {
  popup: 'Pop Fly',
  fly_ball: 'Fly Ball',
  line_drive: 'Line Drive',
  ground_ball: 'Ground Ball',
  chopper: 'Chopper'
}

/** What the scoring screen calls the trajectory of a launch angle. */
export function trajectoryLabel(angle: number): string {
  return TRAJECTORY_LABELS[trajectoryOf(angle)]
}

export function outcomeAvailable(
  outcome: string,
  hasRunners: boolean
): boolean {
  return outcome !== "Fielder's Choice" || hasRunners
}

/** The steepest a ball can leave the bat, in degrees. */
export const MAX_LAUNCH_ANGLE = 85

/**
 * A caught ball, and a ball over the fence, left the bat at 10° or more; every
 * ball left it between -45° and MAX_LAUNCH_ANGLE.
 */
export function allowedAngle(
  angle: number,
  outcome: string,
  kind?: HomeRunKind
): number {
  return Math.round(
    Math.max(
      outcome === 'Ball Caught' ||
        (outcome === 'Home Run' && kind === 'out-of-park')
        ? 10
        : -45,
      Math.min(MAX_LAUNCH_ANGLE, angle)
    )
  )
}

/** The pitch a delayed advance precedes in this plate appearance. */
export function nextPitchAfter(
  play: GamePlay,
  ref: NonNullable<GameState['recentPitch']>
): PlayEvent | undefined {
  const index = ref.atBatIndex === play.about.atBatIndex ? ref.index : -1
  return play.playEvents.find(event => event.isPitch && event.index > index)
}

/**
 * A wild pitch or passed ball needs a live ball the catcher could miss: a
 * ball, a called strike or a swinging strike, by the pitch's call.
 */
export function hasEligiblePitch(
  state: GameState,
  ref = state.recentPitch,
  runner?: number
): boolean {
  if (ref == null) return false
  const { currentPlay, allPlays } = state.liveData.plays
  const selected = currentPlay?.source.teamstation.retainedPitch
  const retained =
    (state.recentPitch?.atBatIndex === ref.atBatIndex &&
      state.recentPitch.index === ref.index) ||
    (runner != null &&
      selected?.atBatIndex === ref.atBatIndex &&
      selected.index === ref.index &&
      selected.runners.includes(runner))
  const play =
    currentPlay?.about.atBatIndex === ref.atBatIndex
      ? currentPlay
      : retained
        ? allPlays.at(-1)
        : undefined
  if (
    play?.about.atBatIndex !== ref.atBatIndex ||
    play.about.inning !== state.liveData.linescore.currentInning ||
    play.about.halfInning !==
      (state.liveData.linescore.isTopInning ? 'top' : 'bottom')
  )
    return false
  const pitch = play.playEvents[ref.index]
  return (
    pitch != null &&
    pitch.isPitch &&
    ['B', 'C', 'S'].includes(pitch.details.call?.code ?? '')
  )
}

/**
 * The play's last pitch was put in play. Actions after it — a runner, a
 * substitution — do not change that.
 */
export function inPlay(play: GamePlay | null | undefined): boolean {
  return (
    play?.playEvents.findLast(event => event.isPitch)?.details.isInPlay === true
  )
}

export type MoreAction =
  | 'Wild Pitch'
  | 'Passed Ball'
  | 'Balk'
  | 'Illegal Pitch'
  | 'Put Batter on Base'
  | 'Batter Out — Other'
  | 'Place a Runner (Tiebreaker)'
  | 'Hit by Pitch'
  | 'Intentional Walk'
  | "Catcher's Interference"
  | 'Dropped Third Strike'

/** Why the More menu does not offer a play the game's rules turn off. */
export const RULED_OUT = "Not used under this game's rules"

/** A baseball play a game's rules can turn off, by the name the menus use. */
export type RuledOutPlay =
  | 'Steal'
  | 'Caught Stealing'
  | 'Defensive Indifference'
  | 'Picked Off'
  | 'Safe from Pickoff'
  | 'Wild Pitch'
  | 'Passed Ball'
  | 'Balk'
  | 'Dropped Third Strike'

/**
 * The baseball plays `rules` turn off, by the names the More menu and the
 * runner reasons use; none for baseball. The More menu, the runner reasons,
 * dictation's tools and its prompt all read this one list.
 */
export function ruledOut(rules: GameRules): RuledOutPlay[] {
  const off: RuledOutPlay[] = []
  if (!rules.stealing)
    off.push('Steal', 'Caught Stealing', 'Defensive Indifference')
  if (!rules.pickoffs) off.push('Picked Off', 'Safe from Pickoff')
  if (!rules.wildPitchPassedBall) off.push('Wild Pitch', 'Passed Ball')
  if (rules.infraction === 'illegalPitch') off.push('Balk')
  if (!rules.droppedThirdStrike) off.push('Dropped Third Strike')
  return off
}

/**
 * Why the More menu does not offer one of its actions now, or undefined when
 * it does: `RULED_OUT` for a play the game's rules turn off (the illegal
 * pitch where they call it a balk), otherwise `playEligibility`. A menu rule:
 * the engine still applies such a play when it is posted.
 */
export function moreEligibility(
  state: GameState,
  action: MoreAction
): string | undefined {
  const rules = rulesOf(state).rules
  if (
    (ruledOut(rules) as string[]).includes(action) ||
    (action === 'Illegal Pitch' && rules.infraction === 'balk')
  )
    return RULED_OUT
  return playEligibility(state, action)
}

/**
 * Why one of the "more" actions cannot happen now, as far as the game goes, or
 * undefined when it can, under any rules. The screen adds its own reasons — a
 * play still being drawn, a gesture in progress — before it asks this. An
 * illegal pitch needs only a batter at the plate.
 */
export function playEligibility(
  state: GameState,
  action: MoreAction
): string | undefined {
  if (action === 'Place a Runner (Tiebreaker)') {
    const problem = tiebreakerSetupError(state)
    if (problem != null) return problem
  }
  if (action === 'Put Batter on Base' && baseIds(state).some(id => id != null))
    return 'Requires empty bases'
  if (state.liveData.plays.currentPlay == null)
    return 'Choose the next batter first'
  if (
    action === 'Dropped Third Strike' &&
    (state.liveData.linescore.strikes !==
      rulesOf(state).rules.strikesForOut - 1 ||
      (baseIds(state)[0] != null && state.liveData.linescore.outs < 2))
  )
    return 'Requires two strikes and first empty or two outs'
  if (
    (action === 'Wild Pitch' || action === 'Passed Ball') &&
    !hasEligiblePitch(state)
  )
    return 'Record an eligible pitch first'
  if (
    ['Wild Pitch', 'Passed Ball', 'Balk'].includes(action) &&
    !baseIds(state).some(id => id != null)
  )
    return 'No runners on base'
}

/** Setup actions do not start baseball play; a pitch or actual play does. */
export function tiebreakerSetupError(state: GameState): string | undefined {
  const line = state.liveData.linescore
  if (state.final) return 'The game is over'
  if (state.pending != null) return 'Finish the current play first'
  const { currentPlay, allPlays } = state.liveData.plays
  const { startBalls, startStrikes } = rulesOf(state).rules
  if (
    line.balls !== startBalls ||
    line.strikes !== startStrikes ||
    allPlays.some(
      play =>
        play.result.eventType !== 'ts_automatic_out' &&
        play.about.inning === line.currentInning &&
        play.about.halfInning === (line.isTopInning ? 'top' : 'bottom')
    ) ||
    (currentPlay != null &&
      (currentPlay.result.eventType !== '' ||
        currentPlay.playEvents.some(
          event =>
            event.isSubstitution !== true &&
            !['placed_runner', 'runner_placed', 'ts_batting_order'].includes(
              event.details.code
            )
        )))
  )
    return 'Available only before the half inning starts'
  if (currentPlay == null) return 'Choose the next batter first'
}

/** Some runner on the play has no base yet: the batter's choice is open. */
export function choiceOpen(state: GameState, countRelayCalls = false): boolean {
  const pending = state.pending
  return (
    pending != null &&
    state.liveData.linescore.outs < 3 &&
    pending.movements.some(
      move =>
        move.to < 4 &&
        move.decision === 'pending' &&
        (!countRelayCalls ||
          pending.answeredChoice?.calls.some(
            call => call.runner === move.playerId && call.replaced !== true
          ) !== true)
    )
  )
}

/**
 * Why a runner may not be called safe at `to`, or undefined when he may.
 * During the batter's choice the trailing runners must stay behind him;
 * otherwise the base must be free and nobody may be passed.
 */
export function runnerDecisionError(
  state: GameState,
  move: { playerId: number; from: number; to: number },
  legacyDroppedThirdStrike = false
): string | undefined {
  if (move.to === 0) return 'The batter must reach a base to be safe.'
  const bases = baseIds(state)
  const useLiveBases =
    state.pending?.choiceApplied === true &&
    !(
      legacyDroppedThirdStrike &&
      state.pending.outcome === 'Dropped Third Strike'
    )
  if (useLiveBases || !choiceOpen(state)) {
    if (bases[move.to - 1] != null && bases[move.to - 1] !== move.playerId)
      return 'That base is occupied. Move the lead runner first.'
    if (
      bases.some(
        (id, index) =>
          id != null &&
          id !== move.playerId &&
          index + 1 > move.from &&
          index + 1 < move.to
      )
    )
      return 'Move the lead runner first; runners cannot pass each other.'
  } else {
    const trailing = (state.pending?.movements ?? []).filter(
      other =>
        other.playerId !== move.playerId &&
        other.decision !== 'out' &&
        other.from < move.from
    )
    if (trailing.some(other => other.to >= move.to && move.to < 4))
      return 'Choose a base ahead of the trailing runners.'
  }
}

/**
 * Sending the lead runner headed home back to third, and every runner behind
 * him back one base where he must: the movements that would leave, or null
 * when some runner behind him cannot give ground.
 */
export function homeBackProposal(state: GameState): Movement[] | null {
  const pending = state.pending
  const id = state.homeQueue[0]
  if (pending == null || id == null) return null
  const moves = copyState(pending.movements)
  const lead = moves.find(move => move.playerId === id)
  if (lead == null || lead.from === 0) return null
  // A ground out sent him home: forced or not, he may go back to an empty third.
  if (lead.groundOffer === true) {
    if (moves.some(move => move.decision !== 'out' && move.to === 3))
      return null
  } else if (lead.force) return null
  lead.to = 3
  lead.decision = 'safe'
  lead.resolved = true
  let previous = 3
  for (const move of moves
    .filter(
      move =>
        move.playerId !== id && move.decision !== 'out' && move.from < lead.from
    )
    .sort((a, b) => b.from - a.from)) {
    if (move.to < previous) {
      previous = move.to
      continue
    }
    if (move.from === 0 || move.resolved === true) return null
    const to = previous - 1
    const minimum = pending.originalBases
      .slice(0, move.from)
      .every(other => other != null)
      ? move.from + 1
      : move.from
    if (to < minimum || to < move.to - 1) return null
    move.to = to
    move.decision = to === 4 ? 'pending' : 'safe'
    previous = to
  }
  const occupied = moves
    .filter(move => move.decision !== 'out' && move.to > 0 && move.to < 4)
    .map(move => move.to)
  return new Set(occupied).size === occupied.length ? moves : null
}

/** The batter has been put out on this play. */
export function batterRetired(state: GameState): boolean {
  const batter = state.liveData.plays.currentPlay?.matchup.batter.id
  return (
    state.pending?.movements.some(
      move => move.playerId === batter && move.decision === 'out'
    ) === true
  )
}

/**
 * The runner on `from` is forced to the next base: the batter is still
 * running on a ball in play he has not been put out on, and every base
 * behind the runner was taken when the ball was hit by a runner who has not
 * been put out on this play. Once a runner behind him is out, he must be
 * tagged.
 */
export function forcedFrom(state: GameState, from: number): boolean {
  const pending = state.pending
  if (pending == null || from < 1 || from > 3 || batterRetired(state))
    return false
  const batterRunning =
    GROUND_OUTS.includes(pending.outcome) ||
    (["Fielder's Choice", 'Error'].includes(pending.outcome) &&
      pending.movements.some(
        move => move.from === 0 && move.decision !== 'out'
      ))
  const out = new Set(
    pending.movements
      .filter(move => move.decision === 'out')
      .map(move => move.playerId)
  )
  return (
    batterRunning &&
    pending.originalBases.slice(0, from).every(id => id != null && !out.has(id))
  )
}

export type Decision =
  | 'awaitingBatter'
  | 'ready'
  | 'runAhead'
  | 'batterOut'
  | 'resolveBatter'
  | 'errorAttribution'
  | 'homeDecision'
  | 'close'
  | 'final'

/** Actions a decided play closes itself for, rather than refusing. */
const CLOSES_FIRST = new Set<ScoringAction['type']>([
  'pitch',
  'ballInPlay',
  'result',
  'baseRunning',
  'batteryEvent',
  'lineup'
])

/**
 * Whether applying `action` closes a decided play first: every game-flow
 * step but closing it, and the actions of the next at-bat.
 */
export function closesFirst(action: ScoringAction): boolean {
  return action.type === 'gameFlow'
    ? action.kind !== 'closePlay'
    : CLOSES_FIRST.has(action.type)
}

/**
 * What the game is waiting to be told next. `runAhead`: whether a lead the
 * rules end the game at ends it (`endGame`) or the teams play on
 * (`dismissRunAhead`); scoring on is not refused. `batterOut`: who put the batter
 * out. `resolveBatter`: where the batter and the runners behind the play went.
 * `errorAttribution`: who made the error. `homeDecision`: whether the lead
 * runner headed home was safe. `close`: the play is decided and only needs
 * closing.
 */
export function nextDecision(state: GameState): Decision {
  if (state.final) return 'final'
  const pending = state.pending
  const outs = state.liveData.linescore.outs
  if (pending == null) {
    if (runAheadReached(state) != null) return 'runAhead'
    return state.awaitingBatter != null ? 'awaitingBatter' : 'ready'
  }
  if (
    outs < 3 &&
    [...GROUND_OUTS, 'Batter Interference', 'Batter Out — Other'].includes(
      pending.outcome
    ) &&
    !batterRetired(state)
  )
    return 'batterOut'
  if (choiceOpen(state, true)) return 'resolveBatter'
  if (pending.errorPending === true) return 'errorAttribution'
  if (state.homeQueue.length > 0 && outs < 3) return 'homeDecision'
  return 'close'
}

/**
 * A ball is in play and its result has not been given, so only more about the
 * ball or its result can follow — not a pitch.
 */
export function awaitingResult(state: GameState): boolean {
  return state.pending == null && inPlay(state.liveData.plays.currentPlay)
}

/**
 * A decided play closes itself when there is nothing left a scorer would
 * correct: an award, nobody left on base, or the third out.
 */
export function closesAutomatically(state: GameState): boolean {
  return (
    nextDecision(state) === 'close' &&
    (state.pending?.automaticAward === true ||
      baseIds(state).every(id => id == null) ||
      state.liveData.linescore.outs >= 3)
  )
}

/**
 * The movement that left this runner with a one-base offer he can be dragged
 * back from: an unforced hit advance, or any ground-out advance, forced or not.
 */
export function hitOfferMovement(
  state: GameState,
  runnerId: number
): Movement | undefined {
  const move = state.pending?.movements.find(m => m.playerId === runnerId)
  if (move?.offeredTo == null || move.decision === 'out') return undefined
  if (move.force && move.groundOffer !== true) return undefined
  return move
}

/**
 * The ground-out advance that stands this runner on `base` now: the relay
 * that retires the batter may put him out there.
 */
export function groundOfferAt(
  state: GameState,
  runnerId: number,
  base: number
): Movement | undefined {
  const move = state.pending?.movements.find(m => m.playerId === runnerId)
  if (
    move?.groundOffer !== true ||
    move.decision !== 'safe' ||
    base < 1 ||
    base > 3 ||
    move.to !== base ||
    move.to !== move.offeredTo ||
    (move.start ?? move.from) === base
  )
    return undefined
  return move
}

/**
 * A one-base forward drop re-takes the unforced hit offer after a retreat
 * (second → third again on a single).
 */
export function completesHitOffer(
  state: GameState,
  runnerId: number,
  from: number,
  to: number
): boolean {
  const move = hitOfferMovement(state, runnerId)
  if (move == null) return false
  const start = move.start ?? move.from
  return to === from + 1 && to === move.offeredTo && from === start
}

/**
 * A one-base backward drop returns an auto-advanced unforced runner to the
 * start base on this play (third → second on a single with first open).
 */
export function undoesHitOffer(
  state: GameState,
  runnerId: number,
  from: number,
  to: number
): boolean {
  const move = hitOfferMovement(state, runnerId)
  if (move == null) return false
  const start = move.start ?? move.from
  return to === from - 1 && to === start && from === move.offeredTo
}

type RelayCalls = NonNullable<Resolution['answeredChoice']>['calls']

/** Confirmed putouts on a relay still awaiting their runner movement. */
export function pendingPutouts(calls: RelayCalls): number {
  return calls.filter(call => call.replaced !== true && call.putout != null)
    .length
}

/**
 * Runners whose saved relay calls come after the play's third out, counting
 * from `outs`. The engine stops applying calls there.
 */
export function callsAfterThirdOut(
  calls: RelayCalls,
  outs: number
): Set<number> {
  const late = new Set<number>()
  for (const [index, call] of calls.entries()) {
    if (call.replaced === true) continue
    if (outs + pendingPutouts(calls.slice(0, index)) >= 3) late.add(call.runner)
  }
  return late
}

/** What one pitch does to the count, read by `countAfterPitch`. */
export interface PitchCount {
  add: 'ball' | 'strike' | null
  detail?: 'foulOut' | 'ownBall'
  /** The pitch uses one of the batter's courtesy fouls. */
  courtesyFoulUsed?: true
}

/**
 * What a pitch adds to the count under the game's rules: a ball, a strike,
 * or nothing, and what strikes the batter out on it. Below two strikes every
 * call but a ball is a strike. With two strikes a foul tip, a called or a
 * swinging strike is strike three; a foul bunt is strike three only where
 * the rules make it one. A foul follows the two-strike foul rule: it stays,
 * strikes the batter out, or uses a courtesy foul until he has none left. A
 * batter hit by his own ball is struck out where the rules say so, and
 * otherwise his pitch is a foul. Pure: the engine's `pitch()` applies it,
 * and anything else that counts pitches reads the count the same way.
 */
export function countAfterPitch(
  count: { strikes: number; courtesyFoulsUsed?: number },
  call: PitchCall,
  rules: GameRules
): PitchCount {
  if (call === 'B') return { add: 'ball' }
  if (count.strikes < rules.strikesForOut - 1) return { add: 'strike' }
  if (call === 'L') return { add: rules.foulBuntOut ? 'strike' : null }
  if (call === 'U' && rules.ownBallStrikeWithTwoStrikes)
    return { add: 'strike', detail: 'ownBall' }
  if (call !== 'F' && call !== 'U') return { add: 'strike' }
  const foul = rules.twoStrikeFoul
  if (foul === 'stays') return { add: null }
  if (foul !== 'out' && (count.courtesyFoulsUsed ?? 0) < foul.courtesyFouls) {
    return { add: null, courtesyFoulUsed: true }
  }
  return { add: 'strike', detail: 'foulOut' }
}
