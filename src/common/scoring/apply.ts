import { isLaunchAngle } from '../launchAngle'
import { isPitchSpeed, isPitchZone } from '../pitchData'
import { foldsLikeBaseball } from '../servedGameRules'
import {
  type BallInPlayAction,
  type BaseRunningAction,
  type BatteryEventAction,
  cleanAction,
  destinationBase,
  DESTINATIONS,
  type FieldingPlayAction,
  type GameFlowAction,
  keepsAtBat,
  type LineupAction,
  PITCH_CALL_NAMES,
  type PitchAction,
  positionsNamed,
  type Problem,
  type ResultAction,
  type RunnerMovementAction,
  type ScoringAction
} from './actions'
import { errorCredit, fieldedCredit, fielderOf, outCredits } from './credits'
import {
  addErrorlessOut,
  type ChargeBook,
  chargeBook,
  chargeOf,
  countRbi,
  earnsRbi,
  errorlessOuts,
  halfPitcher,
  keepCharges,
  outsCorrected,
  REACHED_ON_ERROR_REASONS,
  runDecision,
  scoredOnError
} from './earnedRuns'
import { extraInningRunnerOf, halfUnbegun, wonByLastPlay } from './gameLength'
import { rulesOf } from './gameRules'
import {
  addPlayer,
  applyOverride,
  applyRoster,
  baseIds,
  battingSide,
  begun,
  canSwitchBatter,
  courtesyRunnerSaid,
  fieldingSide,
  isDefensiveLineupEvent,
  lineupChanges,
  NOBODY,
  openEmptySpot,
  ordinal,
  playerRef,
  recordsOverrideReplacement,
  resetCount,
  saidNames,
  startAppearance
} from './lineup'
import { homeRunKind, isFair } from './park'
import { pitchZone } from './pitchLocation'
import { pitchTypeOf } from './pitchType'
import {
  atHomeRunLimit,
  awaitingResult,
  canField,
  choiceOpen,
  closesFirst,
  completesHitOffer,
  countAfterPitch,
  currentSetupError,
  forcedFrom,
  GROUND_OUTS,
  groundOfferAt,
  halfRuns,
  hasEligiblePitch,
  HIT_BASES,
  homeBackProposal,
  inPlay,
  nextDecision,
  nextPitchAfter,
  pendingPutouts,
  playEligibility,
  previousRunnerError,
  runLimitOf,
  runLimitReached,
  runnerDecisionError,
  tiebreakerSetupError,
  trajectoryLabel,
  trajectoryOf,
  undoesHitOffer,
  unsaidHomeRunKind
} from './rules'
import {
  BASE_KEYS,
  copyGame,
  copyGameState,
  copyState,
  defensesWithin,
  EMPTY_SPOT,
  type FielderRef,
  type GamePlay,
  type GameSetup,
  type GameState,
  isEmptySpot,
  isPosition,
  lineupSideKey,
  lineupsOf,
  type Movement,
  type PitchData,
  type PlayerRef,
  type PlayEvent,
  type Point,
  type Position,
  positionsFor,
  type Resolution,
  type ResolutionOutcome,
  type RouteHop,
  RUNNER_OUT_EVENT,
  type RunnerCharge,
  type RunnerCredit,
  SELF_PITCH,
  SELF_PITCH_ID,
  setupOf,
  type Side,
  withoutUndefined
} from './state'
import type { Transition } from './transitions'

/**
 * `applyAction(state, action)` is the only way anything changes a game. It is
 * pure, synchronous and total: an action the game cannot take returns the
 * game unchanged with a problem, and never throws.
 *
 * A decided play stays open, so a scorer can still correct it, until
 * `closePlay` or the next action at the plate closes it.
 */
export interface Applied {
  state: GameState
  /** This action used scoring semantics introduced in record version 5. */
  liveScoring?: true
  /**
   * Surviving engine indexes when the action removed events of the play:
   * unused reserved events at its filing, or the event of a run taken back
   * past the run limit.
   */
  filedEventIndexes?: {
    atBatIndex: number
    indexes: ReadonlyMap<number, number>
  }
  /** What the screen animates, in order. No coordinates, no durations. */
  transitions: Transition[]
  /** The play the action touched: the current one, or the one it completed. */
  play: GamePlay | null
  /**
   * With an empty spot in either order: the plays the action filed before it
   * took effect, a play already decided and the automatic outs that came up,
   * and the setup it then found. Those plays are not of its making.
   */
  filedFirst?: { plays: number; setup: GameSetup }
  /** Anything the action asserted that the game forbids. */
  problems: Problem[]
}

class Refused extends Error {
  constructor(readonly problem: Problem) {
    super(problem.message)
  }
}
function refuse(code: Problem['code'], message: string): never {
  throw new Refused({ code, message })
}

interface Ctx {
  filedEventIndexes?: Applied['filedEventIndexes']
  liveScoring?: true
  state: GameState
  out: Transition[]
  replay: boolean
  filedFirst?: Applied['filedFirst']
  /** What each runner is charged with, while the action lands. */
  charges: ChargeBook
  /**
   * The reason of the last run past the run limit this action took back,
   * which names the at-bat when no run of its own reached the limit
   * (`endHalfAtRunLimit`).
   */
  runTakenBack?: string
}

/** The reason of a runner put on base to start a half. */
const PLACED = 'Place a Runner (Tiebreaker)'

/** What the play of an empty spot in the order is called. */
const AUTOMATIC_OUT = 'Automatic Out'

const line = (ctx: Ctx): GameState['liveData']['linescore'] =>
  ctx.state.liveData.linescore
const current = (ctx: Ctx): GamePlay => {
  const play = ctx.state.liveData.plays.currentPlay
  if (play == null) refuse('notNow', 'Choose the next batter first')
  return play
}
const count = (ctx: Ctx): { balls: number; strikes: number; outs: number } => ({
  balls: line(ctx).balls,
  strikes: line(ctx).strikes,
  outs: line(ctx).outs
})

function setBase(ctx: Ctx, id: number, to: number): void {
  const offense = line(ctx).offense
  for (const key of BASE_KEYS) if (offense[key]?.id === id) offense[key] = null
  if (to >= 1 && to <= 3) offense[BASE_KEYS[to - 1]] = playerRef(ctx.state, id)
}
function rebuildQueue(ctx: Ctx): void {
  ctx.state.homeQueue = (ctx.state.pending?.movements ?? [])
    .filter(move => move.to === 4 && move.decision === 'pending')
    .sort((a, b) => b.from - a.from)
    .map(move => move.playerId)
}
function moved(ctx: Ctx, move: Movement): void {
  ctx.out.push({
    type: 'runnerMoved',
    runner: move.playerId,
    from: move.from,
    to: move.to,
    pendingHome: move.to === 4 && move.decision === 'pending',
    automaticHome: move.automaticHome === true
  })
}

interface Recorded {
  /** The runner moved independently of the batter's pending result. */
  byAction?: boolean
  pitchReference?: RunnerMovementAction['pitchReference']
  reason: string
  /** A run this movement scores is batted in. */
  rbi?: boolean
  /** The play event that made it, when that event is already written. */
  playIndex?: number
  credits?: RunnerCredit[]
  route?: Array<{ id: FielderRef; point: Point }>
  thrower?: Point
  defender?: Point
  /**
   * A run this movement scores waits for the rest of the play's calls before
   * the run limit is settled, as a forced third out among them takes it back.
   */
  holdRunLimit?: boolean
}

/** What a runner entry says of who he is charged to. */
type RunnerChargeDetails = Pick<
  GamePlay['runners'][number]['details'],
  'responsiblePitcher' | 'chargedToTeam'
>
/**
 * A runner entry's charge: his pitcher's, or, when he reached against the
 * self-pitch stand-in, the fielding team's, with no pitcher at all. A runner
 * charged to a pitcher gets no `chargedToTeam` key, so his entry is written
 * as it was before the stand-in.
 */
function chargeDetails(pitcher: PlayerRef | null): RunnerChargeDetails {
  if (pitcher?.id === SELF_PITCH_ID)
    return { responsiblePitcher: null, chargedToTeam: true }
  const charge: Omit<RunnerChargeDetails, 'chargedToTeam'> = {
    responsiblePitcher: pitcher
  }
  return charge as RunnerChargeDetails
}

/**
 * Writes one runner's movement onto the current play. A run it scores
 * settles the run limit (`settleRunLimit`), which can end the half: the outs
 * go to 3, the play is marked `halfEndedBy` and `outsAdded`, and nobody else
 * is asked about home. `holdRunLimit` defers that to the caller, until the
 * rest of the play's calls are in. Returns whether the row stands: a run
 * past the limit is taken back with its row.
 */
function recordRunner(ctx: Ctx, movement: Movement, record: Recorded): boolean {
  const state = ctx.state
  const play = current(ctx)
  const out = movement.decision === 'out'
  const credits = record.credits ?? []
  const scored = !out && movement.to === 4
  const charge = chargeOf(state, ctx.charges, movement.playerId)
  // A movement made on a play points at the event the play came with. One an
  // action made between pitches points at that action's event, written next.
  const pending = state.pending
  const byAction = pending == null || record.byAction === true
  const playIndex =
    record.playIndex ??
    (byAction
      ? play.playEvents.length
      : (pending?.eventIndex ?? play.playEvents.length - 1))
  const run = scored
    ? runDecision(
        state,
        charge,
        scoredOnError(state.pending?.outcome, record.reason)
      )
    : { earned: false, teamUnearned: false }
  play.runners.push({
    movement: {
      originBase: movement.from,
      start: movement.from,
      end: movement.to,
      isOut: out,
      forceOut: out && movement.force,
      forced: !out && movement.force,
      runScored: !out && movement.to === 4,
      outNumber: out ? line(ctx).outs : undefined
    },
    details: {
      runner: playerRef(state, movement.playerId),
      movementReason: record.reason,
      ...chargeDetails(charge.pitcher),
      ...run,
      rbi: scored && record.rbi === true,
      playIndex,
      byAction
    },
    credits
  })
  countRbi(play)
  const runner = play.runners[play.runners.length - 1]
  play.source.teamstation.runnerActions ??= []
  play.source.teamstation.runnerActions.push({
    runner: runner.details.runner,
    origin: movement.from,
    destination: movement.to,
    reason: record.reason,
    pitchReference:
      ['Wild Pitch', 'Passed Ball'].includes(record.reason) &&
      hasEligiblePitch(state, record.pitchReference, movement.playerId)
        ? (record.pitchReference ?? state.recentPitch ?? undefined)
        : undefined,
    isOut: out,
    forceOut: out && movement.force,
    runScored: !out && movement.to === 4,
    credits,
    throwerLocation: record.thrower,
    defenderLocation: record.defender,
    defensiveRoute: record.route?.map(hop => routeHop(state, hop.id, hop.point))
  })
  const retained = play.source.teamstation.retainedPitch
  if (retained?.runners.includes(movement.playerId) === true) {
    retained.runners = retained.runners.filter(id => id !== movement.playerId)
    if (retained.runners.length === 0)
      delete play.source.teamstation.retainedPitch
  }
  play.count = count(ctx)
  if (scored && record.holdRunLimit !== true && line(ctx).outs < 3)
    settleRunLimit(ctx)
  return play.runners.includes(runner)
}

/**
 * A run this play scored waits while a runner ahead of its scorer is still
 * headed home: that runner crosses first, or is put out, so the trailing
 * runner's run cannot take the limiting run ahead of him.
 */
function leadStillHome(ctx: Ctx): boolean {
  const { pending, homeQueue } = ctx.state
  if (pending == null || homeQueue.length === 0) return false
  const lead = pending.movements.find(move => move.playerId === homeQueue[0])!
  return current(ctx)
    .runners.slice(pending.originalRunnerRecordCount)
    .some(
      row => row.movement.runScored === true && row.movement.start < lead.from
    )
}

/**
 * Settles the run limit once the play's runs so far are known: the run that
 * brings the half's runs to the limit ends the half (`limitEndsHalf`), and
 * the runs past it are taken back, the trailing runners' first, so the lead
 * runners, who crossed first, keep theirs. With the third out already made
 * the runs past the limit are taken back and nothing is marked. Nothing is
 * settled while a runner ahead of a run is still headed home.
 */
function settleRunLimit(ctx: Ctx): void {
  const limit = runLimitOf(ctx.state)
  if (limit == null || leadStillHome(ctx)) return
  const over = halfRuns(ctx.state) - limit
  if (over < 0) return
  if (over > 0) takeBackRunsPast(ctx, over)
  limitEndsHalf(ctx, 'runLimit')
}

/**
 * Takes back `over` of the runs this play scored, the trailing runners'
 * first. A runner past the run limit does not score, and has no row on the
 * play, as on a home run or a wild pitch: his row goes, and he is left
 * headed home, undecided, until the half's end clears him. Between pitches,
 * in a half read from documents already at the limit, the only run that is
 * the action's own is the one just recorded: its row goes, with no event of
 * its own, and nothing is pending to leave him in. An event that named his
 * row passes to another runner it moved, or, with none, goes with it.
 */
function takeBackRunsPast(ctx: Ctx, over: number): void {
  const pending = ctx.state.pending
  const play = current(ctx)
  const trailing = play.runners
    .slice(pending?.originalRunnerRecordCount ?? -1)
    .filter(row => row.movement.runScored === true)
    .sort((a, b) => a.movement.start - b.movement.start)
    .slice(0, over)
  const dropped = new Set<number>()
  for (const row of trailing) {
    const index = play.runners.indexOf(row)
    play.runners.splice(index, 1)
    play.source.teamstation.runnerActions!.splice(index, 1)
    for (const event of play.playEvents) {
      const entry = event.details.runnerEntry
      // The events of the rows after it point one row earlier.
      if (entry == null || entry < index) continue
      if (entry > index) {
        event.details.runnerEntry = entry - 1
        continue
      }
      // The event his advance wrote, or a reserved advance he took. Another
      // runner it moved takes it over; one still reserved for runners to come
      // is open again; otherwise it goes, as no runner made it.
      const joined = play.runners.findIndex(
        other => other.details.playIndex === event.index
      )
      if (joined >= 0) {
        event.details.runnerEntry = joined
        event.player = play.runners[joined].details.runner
      } else if (
        play.source.teamstation.chainErrors?.some(
          group => group.event === event.index
        ) === true
      )
        delete event.details.runnerEntry
      else dropped.add(event.index)
    }
    ctx.runTakenBack = row.details.movementReason
    if (pending != null)
      pending.movements.find(
        move => move.playerId === row.details.runner.id
      )!.decision = 'pending'
  }
  dropEvents(ctx, dropped)
  countRbi(play)
  line(ctx).teams[battingSide(ctx.state)].runs -= trailing.length
  if (trailing.length > 0)
    ctx.out.push({ type: 'runsTakenBack', runs: trailing.length })
}

/**
 * A limit ends the half: the outs become 3, as a third out leaves them, so
 * everything that stops at the third out stops here, and nobody else is
 * asked about home. The play marks what ended it and the outs it added,
 * which no runner made. With 3 out already there is nothing to add.
 */
function limitEndsHalf(ctx: Ctx, by: 'runLimit' | 'homeRunLimit'): void {
  const l = line(ctx)
  if (l.outs >= 3) return
  const play = current(ctx)
  play.source.teamstation.halfEndedBy = by
  play.source.teamstation.outsAdded = 3 - l.outs
  l.outs = 3
  play.count.outs = 3
  ctx.state.homeQueue = []
}
/** A runner's movement as an event of its own, after its runner entry. */
function actionEvent(
  ctx: Ctx,
  id: number,
  reason: string,
  selectedPitch?: RunnerMovementAction['pitchReference']
): void {
  const ref = selectedPitch ?? ctx.state.recentPitch
  const play = current(ctx)
  const pitchPlay =
    ref == null
      ? undefined
      : play.about.atBatIndex === ref.atBatIndex
        ? play
        : ctx.state.liveData.plays.allPlays.find(
            p => p.about.atBatIndex === ref.atBatIndex
          )
  const previousPitch =
    ref == null ? undefined : pitchPlay?.playEvents[ref.index]
  const catcher = previousPitch?.catcher ?? line(ctx).defense.C
  const event: PlayEvent = {
    index: play.playEvents.length,
    isPitch: false,
    type: 'action',
    details: {
      description: reason,
      code:
        reason === 'Wild Pitch'
          ? 'wild_pitch'
          : reason === 'Passed Ball'
            ? 'passed_ball'
            : 'runner_action',
      runnerEntry: play.runners.length - 1
    },
    count:
      selectedPitch != null && previousPitch != null
        ? {
            ...previousPitch.count,
            outs:
              nextPitchAfter(play, selectedPitch)?.count.outs ?? line(ctx).outs
          }
        : count(ctx),
    player: playerRef(ctx.state, id),
    ...(reason === 'Passed Ball' && catcher != null ? { catcher } : {}),
    pitcher: ['Passed Ball', 'Wild Pitch'].includes(reason)
      ? (previousPitch?.player ?? play.matchup.pitcher)
      : play.matchup.pitcher
  }
  play.playEvents.push(event)
}
function countPitch(ctx: Ctx): void {
  const play = current(ctx)
  // The self-pitch stand-in throws no pitches of its own to count.
  if (play.matchup.pitcher.id === SELF_PITCH_ID) return
  const counts =
    ctx.state.liveData.boxscore.teams[fieldingSide(ctx.state)].pitchCounts
  counts[play.matchup.pitcher.id] = (counts[play.matchup.pitcher.id] ?? 0) + 1
}
/**
 * A pitch, and the count it left. The in-play pitch keeps the count it was
 * thrown in, and a pitch's own out is not counted until the play is.
 */
function pitchEvent(
  ctx: Ctx,
  code: string,
  description: string,
  left = count(ctx)
): void {
  const play = current(ctx)
  const event: PlayEvent = {
    index: play.playEvents.length,
    isPitch: true,
    type: 'pitch',
    details: {
      call: { code, description },
      code,
      description,
      isInPlay: code === 'X'
    },
    count: left,
    ...(line(ctx).defense.C == null ? {} : { catcher: line(ctx).defense.C! }),
    player: play.matchup.pitcher
  }
  play.playEvents.push(event)
}
/**
 * What a pitch's action says of the pitch itself, as Gumbo's `pitchData`:
 * its speed to a tenth of a mile an hour, its zone — the one given as a
 * number, else the one its location falls in for this batter — and the
 * location as said. A speed or zone out of range is dropped rather than
 * refused, so a saved play that holds one still replays: the pitch is thrown
 * without it.
 */
function pitchDataOf(
  play: GamePlay,
  action: PitchAction | BallInPlayAction
): PitchData | undefined {
  const startSpeed = isPitchSpeed(action.speed)
    ? Math.round(action.speed * 10) / 10
    : undefined
  const zone = isPitchZone(action.zone)
    ? action.zone
    : action.pitchLocation == null
      ? undefined
      : pitchZone(action.pitchLocation, play.matchup.batSide.code)
  const location =
    action.pitchLocation == null ? undefined : { ...action.pitchLocation }
  if (startSpeed == null && zone == null && location == null) return undefined
  return withoutUndefined({ startSpeed, zone, location })
}
/** The kind of pitch an action named, as Gumbo's `details.type`. */
function typeOf(
  action: PitchAction | BallInPlayAction
): PlayEvent['details']['type'] {
  return action.pitchType == null ? undefined : pitchTypeOf(action.pitchType)
}

/**
 * What the play came to without a pitch: an award, a balk, a placed runner.
 * It names the pitcher, or the runner it is about (`player`).
 */
function playAction(
  ctx: Ctx,
  code: string,
  description: string,
  player?: PlayerRef
): void {
  const play = current(ctx)
  const event: PlayEvent = {
    index: play.playEvents.length,
    isPitch: false,
    type: 'action',
    details: { code, description },
    count: count(ctx),
    player: player ?? play.matchup.pitcher
  }
  play.playEvents.push(event)
}

/** The batter reached where the defence would have put him out. */
function batterReachedOnError(ctx: Ctx): void {
  const pending = ctx.state.pending
  if (pending == null || pending.batterReachedOnError === true) return
  pending.batterReachedOnError = true
  addErrorlessOut(ctx.state)
}

function newResolution(
  ctx: Ctx,
  outcome: ResolutionOutcome,
  extra: Partial<Resolution> = {}
): Resolution {
  const play = current(ctx)
  return {
    outcome,
    eventIndex: play.playEvents.length - 1,
    originalRunnerRecordCount: play.runners.length,
    originalBases: baseIds(ctx.state),
    originalRuns: line(ctx).teams[battingSide(ctx.state)].runs,
    originalOuts: line(ctx).outs,
    movements: [],
    ...extra
  }
}

function nextHalf(ctx: Ctx): void {
  const state = ctx.state
  const l = line(ctx)
  ctx.out.push({
    type: 'halfEnded',
    inning: l.currentInning,
    half: l.isTopInning ? 'top' : 'bottom'
  })
  if (!l.isTopInning) l.currentInning++
  l.isTopInning = !l.isTopInning
  l.inningState = l.isTopInning ? 'Top' : 'Bottom'
  l.currentInningOrdinal = ordinal(l.currentInning)
  resetCount(state)
  l.outs = 0
  l.offense = { batter: null, first: null, second: null, third: null }
  delete l.errorlessOuts
  ctx.charges.clear()
  state.pending = null
  state.homeQueue = []
  state.recentPitch = null
  state.awaitingBatter = startAppearance(state)
  if (extraInningRunnerOf(state) == null) delete state.automaticRunner
  else state.automaticRunner = { runner: null }
  ctx.out.push({
    type: 'batterChanged',
    batter: l.offense.batter?.id ?? null
  })
  placeAutomaticRunner(ctx)
}

/** Puts `runner` on `base`, as the tiebreaker does: an event and a row of his own. */
function placeOnBase(ctx: Ctx, runner: number, base: number): void {
  const state = ctx.state
  state.recentPitch = null
  // It names the runner placed, as a runner's own actions do.
  playAction(ctx, 'placed_runner', PLACED, playerRef(state, runner))
  line(ctx).offense[BASE_KEYS[base - 1]] = playerRef(state, runner)
  ctx.charges.set(runner, placedCharge(state))
  keepPlacement(ctx, base - 1, runner)
  const movement: Movement = {
    playerId: runner,
    from: 0,
    to: base,
    force: false,
    decision: 'safe'
  }
  recordRunner(ctx, movement, {
    reason: PLACED,
    playIndex: current(ctx).playEvents.length - 1
  })
  moved(ctx, movement)
  // A pitcher who came in before him is the one who begins the half.
  rechargePlacedRunners(ctx)
}

/**
 * The extra-innings runner is taken to have reached on an error, and is
 * charged to the pitcher who began the half, or to the fielding team, with no
 * pitcher, where the rules say so.
 */
function placedCharge(state: GameState): RunnerCharge {
  return {
    pitcher: rulesOf(state).rules.tiebreakerRunChargedToTeam
      ? SELF_PITCH
      : halfPitcher(state),
    reachedOnError: true
  }
}

/** Puts the half's automatic runner on second once its first play is open. */
function placeAutomaticRunner(ctx: Ctx): void {
  const due = ctx.state.automaticRunner
  if (due?.runner !== null || ctx.state.liveData.plays.currentPlay == null)
    return
  const runner = extraInningRunnerOf(ctx.state)
  // A runner already standing in the half was put there by the scorer.
  if (
    runner == null ||
    !halfUnbegun(ctx.state) ||
    baseIds(ctx.state).some(id => id != null)
  ) {
    delete ctx.state.automaticRunner
    return
  }
  due.runner = runner
  placeOnBase(ctx, runner, 2)
}

/**
 * The half's automatic runner, or the man put in his place, while nothing has
 * been played since he was placed: the scorer may still put another man there,
 * and a pitcher who comes in is the one who begins the half.
 */
export function untouchedAutomaticRunner(state: GameState): number | null {
  const runner = state.automaticRunner?.runner
  return runner != null &&
    halfUnbegun(state) &&
    state.liveData.linescore.offense.second?.id === runner
    ? runner
    : null
}

/**
 * Takes the automatic runner off second, with his row and his event, and those
 * of the courtesy runners who led from him to `runner`: they ran for a man who
 * is no longer there. A half whose first spot was empty placed him in that
 * spot's play, which is filed and keeps his.
 */
function takeBackAutomaticRunner(ctx: Ctx, runner: number): void {
  const play = current(ctx)
  const dropped = new Set<number>()
  let ranFor = runner
  for (const event of [...play.playEvents].reverse()) {
    if (event.replacedPlayer == null || event.player.id !== ranFor) continue
    ranFor = event.replacedPlayer.id
    // A pinch runner took a place in the order, and keeps it.
    if (event.details.code === 'ts_courtesy_runner') dropped.add(event.index)
  }
  const at = play.runners.findIndex(
    row => row.details.movementReason === PLACED && row.movement.end === 2
  )
  if (at >= 0) {
    const event = play.runners[at].details.playIndex
    play.runners.splice(at, 1)
    play.source.teamstation.runnerActions?.splice(at, 1)
    if (event != null) dropped.add(event)
  }
  dropEvents(ctx, dropped)
  setBase(ctx, runner, 0)
  ctx.charges.delete(runner)
  delete ctx.state.automaticRunner
}

/**
 * The runners on base who were put there to start a half the rules start with
 * a runner, until its first pitch. Nobody has batted yet, so a charge that
 * reads as reached on an error can only be a placed man's (`placedCharge`),
 * and the game keeps it with his base: a man an override brings from another
 * half, or corrects onto a base, has none.
 */
function placedToStart(ctx: Ctx): number[] {
  const { state } = ctx
  if (extraInningRunnerOf(state) == null || !halfUnbegun(state)) return []
  return baseIds(state).filter(
    (id): id is number =>
      id != null && chargeOf(state, ctx.charges, id).reachedOnError
  )
}

/**
 * An override has set a half with nothing played as it starts: nobody out but
 * the empty spots due first, and no count yet.
 */
function setAtStart(state: GameState): boolean {
  const { currentInning, isTopInning, outs, balls, strikes } =
    state.liveData.linescore
  const { startBalls, startStrikes } = rulesOf(state).rules
  const half = isTopInning ? 'top' : 'bottom'
  const automaticOuts = state.liveData.plays.allPlays.filter(
    play =>
      play.result.eventType === 'ts_automatic_out' &&
      play.about.inning === currentInning &&
      play.about.halfInning === half
  ).length
  return (
    outs <= automaticOuts && balls === startBalls && strikes === startStrikes
  )
}

/**
 * Whom an override put on base to start a half the rules start with a runner:
 * - whoever takes the untouched automatic runner's place on second, whatever
 *   else the override corrects;
 * - in a half set as it starts, anybody new beside the men placed before;
 * - in a half set as it starts with nobody placed yet, one man alone on
 *   second. In a half the override itself turns to, he is the runner the
 *   rules would have put there.
 * Anybody else was already running when the scorer caught up.
 */
function placedByOverride(ctx: Ctx, before: GameState): number[] {
  const { state } = ctx
  const automatic = extraInningRunnerOf(state)
  if (automatic == null || !halfUnbegun(state)) return []
  const was = before.liveData.linescore
  const now = state.liveData.linescore
  const sameHalf =
    was.currentInning === now.currentInning &&
    was.isTopInning === now.isTopInning
  const earlier = sameHalf ? baseIds(before).filter(id => id != null) : []
  const on = baseIds(state)
  const second = on[1]
  const added = on.filter(
    (id): id is number => id != null && !earlier.includes(id)
  )
  const untouched = sameHalf ? untouchedAutomaticRunner(before) : null
  if (!setAtStart(state))
    return second != null &&
      added.includes(second) &&
      untouched != null &&
      !on.includes(untouched)
      ? [second]
      : []
  if (earlier.length === 0)
    return second != null &&
      added.length === 1 &&
      added[0] === second &&
      (sameHalf || second === automatic)
      ? added
      : []
  return earlier.every(id => chargeOf(before, ctx.charges, id).reachedOnError)
    ? added
    : []
}

/**
 * A pitcher changed at the start of a half the rules start with a runner
 * begins it: its counts start again with him, and the men placed to start it
 * are charged to him, whatever the outs and the count are corrected to. Any
 * other runner stays with his pitcher.
 */
function rechargePlacedRunners(ctx: Ctx): void {
  const placed = placedToStart(ctx)
  if (placed.length === 0) return
  const pitcher = ctx.state.liveData.linescore.defense.P
  if (pitcher == null || halfPitcher(ctx.state)?.id === pitcher.id) return
  delete line(ctx).errorlessOuts
  errorlessOuts(ctx.state)
  const charge = placedCharge(ctx.state)
  for (const runner of placed) {
    ctx.charges.set(runner, charge)
    const row = ctx.state.liveData.plays.currentPlay?.runners.find(
      each => each.details.runner.id === runner
    )
    if (row == null) continue
    delete row.details.chargedToTeam
    Object.assign(row.details, chargeDetails(charge.pitcher))
  }
}

/**
 * Ending an unfinished chain keeps its pitches and its answered advances.
 * Remove any reserved event whose runner never moved, keeping the surviving
 * runners and pitches linked to the same events after their indexes change.
 */
function discardUnusedChainEvents(ctx: Ctx): void {
  const play = current(ctx)
  const detail = play.source.teamstation
  const groups = detail.chainErrors
  if (groups == null) return
  delete detail.chainErrors
  const omitted = new Set(
    groups.flatMap(group => {
      const event =
        group.event == null ? undefined : play.playEvents[group.event]
      return event != null && event.details.runnerEntry == null
        ? [event.index]
        : []
    })
  )
  dropEvents(ctx, omitted)
}

/**
 * Removes the current play's events `omitted` names, keeping the surviving
 * runners, pitches and reservations linked to the same events after their
 * indexes change. The indexes the action left (`filedEventIndexes`) map each
 * surviving event from where it stood before the action.
 */
function dropEvents(ctx: Ctx, omitted: ReadonlySet<number>): void {
  if (omitted.size === 0) return
  const play = current(ctx)
  const detail = play.source.teamstation
  const indexes = new Map<number, number>()
  play.playEvents = play.playEvents.filter(event => !omitted.has(event.index))
  play.playEvents.forEach((event, index) => {
    indexes.set(event.index, index)
    event.index = index
  })
  const earlier = ctx.filedEventIndexes
  if (earlier?.atBatIndex === play.about.atBatIndex) {
    const composed = new Map<number, number>()
    for (const [original, intermediate] of earlier.indexes) {
      const index = indexes.get(intermediate)
      if (index != null) composed.set(original, index)
    }
    ctx.filedEventIndexes = { ...earlier, indexes: composed }
  } else ctx.filedEventIndexes = { atBatIndex: play.about.atBatIndex, indexes }
  for (const runner of play.runners) {
    const prior = runner.details.playIndex
    if (prior != null) runner.details.playIndex = indexes.get(prior)
  }
  for (const group of detail.chainErrors ?? [])
    if (group.event != null) group.event = indexes.get(group.event)
  const remapPitch = (
    ref: NonNullable<GameState['recentPitch']>
  ): typeof ref =>
    ref.atBatIndex === play.about.atBatIndex
      ? { ...ref, index: indexes.get(ref.index)! }
      : ref
  for (const record of detail.runnerActions ?? [])
    if (record.pitchReference != null)
      record.pitchReference = remapPitch(record.pitchReference)
  if (ctx.state.recentPitch != null)
    ctx.state.recentPitch = remapPitch(ctx.state.recentPitch)
  if (ctx.state.pending?.eventIndex != null)
    ctx.state.pending.eventIndex = indexes.get(ctx.state.pending.eventIndex)
}

/** Files the current play exactly as scored, including the runs already counted. */
function filePlay(ctx: Ctx): void {
  discardUnusedChainEvents(ctx)
  const play = current(ctx)
  delete play.source.teamstation.retainedPitch
  play.about.isComplete = true
  play.result.awayScore = line(ctx).teams.away.runs
  play.result.homeScore = line(ctx).teams.home.runs
  countRbi(play)
  ctx.state.liveData.plays.allPlays.push(copyState(play))
  ctx.out.push({
    type: 'playClosed',
    atBatIndex: play.about.atBatIndex,
    eventType: play.result.eventType
  })
}

/**
 * Files the calls already made while a result is still waiting on the scorer.
 * A run held for a lead runner still headed home settles the run limit now:
 * that runner never crosses, so nobody is left headed home, the runs past the
 * limit are taken back from the trailing runners, and the half ends at it. So
 * does a run held for a dropped third strike's batter who was never called.
 */
function filePartialResult(ctx: Ctx): void {
  const pending = ctx.state.pending!
  current(ctx).source.teamstation.partialResult = true
  if (pending.errorPending === true)
    line(ctx).teams[fieldingSide(ctx.state)].errors++
  if (pending.outcome === 'Dropped Third Strike') {
    const batter = pending.movements.find(move => move.from === 0)
    if (batter?.decision === 'pending') setBase(ctx, batter.playerId, 0)
  }
  fileChoiceMovements(ctx)
  fileThirdOutChoiceBatter(ctx)
  // A run held for a lead runner still headed home, or for a dropped third
  // strike's batter never called, settles now.
  if (leadStillHome(ctx)) {
    ctx.state.homeQueue = []
    settleRunLimit(ctx)
  } else if (pending.outcome === 'Dropped Third Strike') settleRunLimit(ctx)
  filePlay(ctx)
}

/**
 * Applies confirmed relay calls in their original order. The calls describe
 * one defensive sequence, so the run limit is settled only once all of them
 * are applied (`settleRunLimit`): a forced third out among them takes their
 * runs back first, as with no limit, whichever order they were called in, and
 * the runs still past the limit are then taken back from the trailing
 * runners, so the lead runners keep theirs. With `settleNow` false, an out
 * that follows the calls on the same play is made first, and the action's
 * `settle` settles the limit after it.
 */
function applyAnsweredChoice(ctx: Ctx, settleNow = true): void {
  const pending = ctx.state.pending!
  const answered = pending.answeredChoice
  if (answered == null) return
  delete pending.answeredChoice
  const ordinaryOuts = line(ctx).outs
  const earlierCalls = new Map<number, number>()
  let routeStart = 0
  for (const call of answered.calls) {
    if (line(ctx).outs >= 3) break
    const start = routeStart
    if (call.putout != null) routeStart = call.putout
    if (call.replaced === true) continue
    const move = pending.movements.find(move => move.playerId === call.runner)!
    if (call.putout != null) {
      if (call.outsBefore != null && call.outsBefore < ordinaryOuts)
        earlierCalls.set(call.runner, call.outsBefore)
      const route = answered.route.slice(start, call.putout + 1)
      finishOut(ctx, {
        runner: call.runner,
        from: move.from,
        to: call.to,
        reason: 'Out',
        fielders: route.map(hop => hop.id),
        locations: route.map(hop => hop.point),
        runnerLocation: call.location
      })
    } else {
      move.to = call.to
      move.decision = 'safe'
      move.force = call.to === move.from + 1 && forcedFrom(ctx.state, move.from)
      if (pending.choiceApplied === true && call.to < 4) {
        setBase(ctx, call.runner, call.to)
        recordRunner(ctx, move, { reason: pending.outcome })
      } else if (call.to === 4) {
        const reason = 'Safe at home'
        const rbi = earnsRbi(pending.outcome, reason)
        setBase(ctx, call.runner, 0)
        scoreRun(ctx, call.runner, rbi)
        recordRunner(ctx, move, { reason, rbi, holdRunLimit: true })
      }
    }
  }
  if (earlierCalls.size > 0) orderChoiceOuts(ctx, earlierCalls)
  if (settleNow) settleRunLimit(ctx)
}

/** A later ordinary out can already have a row when a relay putout is filed.
 * Keep each out's runner, credits and event together in the order it was called.
 */
function orderChoiceOuts(ctx: Ctx, earlierCalls: Map<number, number>): void {
  const pending = ctx.state.pending!
  const play = current(ctx)
  const actions = play.source.teamstation.runnerActions!
  const slots = play.runners.flatMap((runner, index) => {
    if (index < pending.originalRunnerRecordCount || !runner.movement.isOut)
      return []
    const event = play.playEvents.find(
      event => event.details.runnerEntry === index
    )!
    return [{ index, event: event.index }]
  })
  const outs = slots
    .map(slot => {
      const runner = play.runners[slot.index]
      const id = runner.details.runner.id
      const move = pending.movements.find(move => move.playerId === id)!
      move.decision = 'pending'
      return {
        runner,
        move,
        action: actions[slot.index],
        event: play.playEvents[slot.event],
        // An ordinary out already precedes any later relay call tied with it.
        order: earlierCalls.get(id) ?? runner.movement.outNumber!
      }
    })
    .sort((a, b) => a.order - b.order)
  for (const [index, out] of outs.entries()) {
    const slot = slots[index]
    const number = pending.originalOuts + index + 1
    const { start, end } = out.runner.movement
    const force =
      (end === start + 1 && forcedFrom(ctx.state, start)) ||
      (start === 0 && end <= 1)
    out.move.force = force
    out.move.decision = 'out'
    out.runner.movement.forceOut = force
    out.action.forceOut = force
    out.runner.movement.outNumber = number
    out.event.count.outs = number
    out.event.details.runnerEntry = slot.index
    out.event.index = slot.event
    play.runners[slot.index] = out.runner
    actions[slot.index] = out.action
    play.playEvents[slot.event] = out.event
  }
}

/**
 * Places the choice advances after applying each remaining relay call, the
 * run limit settled as `applyAnsweredChoice` says.
 */
function fileChoiceMovements(ctx: Ctx, settleNow = true): void {
  const pending = ctx.state.pending!
  applyAnsweredChoice(ctx, settleNow)
  // A choice normally places its safe runners together once everyone has a
  // destination. Outs already have entries, and home needs its separate call.
  if (pending.outcome === "Fielder's Choice" && pending.choiceApplied !== true)
    for (const move of pending.movements) {
      if (move.decision !== 'safe' || move.from === move.to || move.to >= 4)
        continue
      setBase(ctx, move.playerId, move.to)
      recordRunner(ctx, move, {
        reason: pending.outcome,
        credits: fielded(ctx, move)
      })
    }
}

/**
 * A fielder's choice whose putout made the third out never reaches
 * `commitChoiceIfResolved`, so the batter, safe on the play, has no row. File
 * his, safe at the base he was sent to, or at first when he was never called,
 * whether the play closes or the game ends on it. On a plain close other
 * runners' safe advances stay unfiled, the half being over; where
 * `fileChoiceMovements` ran first (an answered relay, or End game) it has
 * filed them, and the batter's row with them.
 */
function fileThirdOutChoiceBatter(ctx: Ctx): void {
  const pending = ctx.state.pending
  if (pending?.outcome !== "Fielder's Choice" || line(ctx).outs < 3) return
  const batter = pending.movements.find(move => move.from === 0)
  if (batter == null || batter.decision === 'out') return
  // An applied choice filed every mover short of home; a batter it left
  // waiting on his home call has none, and the third out means it never
  // comes.
  if (
    pending.choiceApplied === true &&
    !(batter.to === 4 && batter.decision === 'pending')
  )
    return
  const filed = current(ctx)
    .runners.slice(pending.originalRunnerRecordCount)
    .some(
      runner =>
        runner.details.runner.id === batter.playerId &&
        runner.movement.start === 0
    )
  if (filed) return
  // A batter never called, or one sent home and still pending, is filed safe
  // at first, the base a fielder's choice gives him: the third out ends the
  // half before any run he could score is decided.
  const safe =
    batter.decision === 'safe' && batter.to >= 1 && batter.to <= 3
      ? batter
      : { ...batter, to: 1, decision: 'safe' as const }
  // Only the row, no `runnerMoved`: the half is over and the bases are
  // cleared, so a move would show him standing on a base nobody holds.
  recordRunner(ctx, safe, {
    reason: pending.outcome,
    credits: fielded(ctx, safe)
  })
}

/** Moves the order on past a finished turn: the next batter, or the next half. */
function nextInOrder(ctx: Ctx): void {
  const state = ctx.state
  const battingLineup = state.liveData.boxscore.teams[battingSide(state)]
  battingLineup.battingIndex =
    (battingLineup.battingIndex + 1) % battingLineup.battingOrder.length
  if (line(ctx).outs >= 3) nextHalf(ctx)
  else {
    resetCount(state)
    state.awaitingBatter = startAppearance(state)
    ctx.out.push({
      type: 'batterChanged',
      batter: line(ctx).offense.batter?.id ?? null
    })
  }
}

/**
 * Takes the automatic out of each empty spot now due: a play of its own with
 * nobody at bat, no plate appearance and no putout, which moves the order on
 * and may end the half. It waits for a pitcher, and for the at-bat of a
 * batter who has left his spot empty.
 */
function takeAutomaticOuts(ctx: Ctx): void {
  while (ctx.state.pending == null && !ctx.state.final) {
    const state = ctx.state
    const { battingOrder, battingIndex } =
      state.liveData.boxscore.teams[battingSide(state)]
    if (!isEmptySpot(battingOrder[battingIndex])) return
    const { plays } = state.liveData
    if (plays.currentPlay == null) openEmptySpot(state)
    if (plays.currentPlay?.matchup.batter.id !== NOBODY.id) return
    // A half that opens on an empty spot has its runner first.
    placeAutomaticRunner(ctx)
    const play = current(ctx)
    line(ctx).outs++
    addErrorlessOut(state)
    play.result.event = AUTOMATIC_OUT
    play.result.eventType = 'ts_automatic_out'
    play.result.description = AUTOMATIC_OUT
    play.count.outs = line(ctx).outs
    state.recentPitch = null
    filePlay(ctx)
    nextInOrder(ctx)
  }
}

/**
 * The game as its next batter finds it: an empty spot that leads off is out
 * before the first pitch. For a reader of the batter a pitch is about, before
 * the pitch is applied; the game itself takes the out with the pitch.
 */
export function withAutomaticOutsTaken(state: GameState): GameState {
  const { battingOrder, battingIndex } =
    state.liveData.boxscore.teams[battingSide(state)]
  if (
    state.liveData.plays.currentPlay != null ||
    !isEmptySpot(battingOrder[battingIndex])
  )
    return state
  const copy = copyGame(state)
  const ctx: Ctx = {
    state: copy,
    out: [],
    charges: chargeBook(copy),
    replay: false
  }
  takeAutomaticOuts(ctx)
  return ctx.state
}

/**
 * Takes back the automatic outs that came up after the last thing played, for
 * a game that ends there: the spots never batted. Only the half now up is
 * read, so an out that ended a half stands.
 */
function takeBackAutomaticOuts(ctx: Ctx): void {
  const { state } = ctx
  const { allPlays } = state.liveData.plays
  const l = line(ctx)
  const team = state.liveData.boxscore.teams[battingSide(state)]
  const count = team.battingOrder.length
  for (;;) {
    const last = allPlays.at(-1)
    if (
      last?.result.eventType !== 'ts_automatic_out' ||
      // A play read from its document is not this game's to take back.
      last.lineups == null ||
      last.about.inning !== l.currentInning ||
      last.about.halfInning !== (l.isTopInning ? 'top' : 'bottom')
    )
      return
    allPlays.pop()
    l.outs = Math.max(0, l.outs - 1)
    const before = (team.battingIndex - 1 + count) % Math.max(1, count)
    if (isEmptySpot(team.battingOrder[before])) team.battingIndex = before
    for (const row of last.runners) {
      setBase(ctx, row.details.runner.id, 0)
      ctx.charges.delete(row.details.runner.id)
      delete state.automaticRunner
    }
  }
}

/** Ends the decided play, moves the order on, and brings up the next batter. */
function closePlay(ctx: Ctx): void {
  const state = ctx.state
  if (state.pending?.answeredChoice != null) fileChoiceMovements(ctx)
  fileThirdOutChoiceBatter(ctx)
  refineEventType(current(ctx), state.pending)
  filePlay(ctx)
  state.pending = null
  state.homeQueue = []
  nextInOrder(ctx)
  const deferred = ctx.state.deferredLineups ?? []
  delete ctx.state.deferredLineups
  for (const action of deferred) {
    const next: Ctx = {
      ...ctx,
      state: copyGame(ctx.state),
      out: [],
      charges: new Map(ctx.charges)
    }
    try {
      lineup(next, action)
      rechargePlacedRunners(next)
      ctx.state = next.state
      ctx.charges = next.charges
      ctx.out.push(...next.out)
    } catch (error) {
      if (!(error instanceof Refused)) throw error
      ctx.state.lineupWarning = `A coach lineup change could not follow the corrected play: ${error.problem.message}`
    }
  }
}

/**
 * The event type a closed play carries, from what the play came to, as MLB
 * types it. Only the outs and runs the play itself made count: a runner
 * caught stealing earlier in the plate appearance does not make its ground
 * ball a double play.
 *
 * - A strikeout that also retired a runner is a strikeout double play.
 * - With the batter safe and one runner put out, the play is a `force_out`
 *   when that runner was forced, and a `fielders_choice_out` when he was
 *   not. A fielder's choice that put nobody out stays `fielders_choice`.
 * - A fly ball caught with fewer than two out that scored a run is a
 *   sacrifice fly.
 * - A bunt that put the batter out and moved a runner up, with fewer than two
 *   out, is a sacrifice bunt.
 * - Two or three outs on a ground ball are a ground-ball double or triple
 *   play; on anything else, a double or triple play.
 */
function refineEventType(play: GamePlay, pending: Resolution | null): void {
  // An illegal bunt is the batter's out and nothing more.
  if (play.source.teamstation.illegalBunt === true) return
  const made = play.runners.filter(runner => runner.details.byAction !== true)
  const outs = made.filter(runner => runner.movement.isOut).length
  const type = play.result.eventType
  if (type === 'strikeout' && outs >= 2)
    play.result.eventType =
      outs >= 3 ? 'strikeout_triple_play' : 'strikeout_double_play'
  if ((type !== 'field_out' && type !== 'fielders_choice') || pending == null)
    return
  const batter = play.matchup.batter.id
  const batterOut = made.some(
    runner => runner.movement.isOut && runner.details.runner.id === batter
  )
  const scored = made.some(
    runner => runner.movement.runScored === true && !runner.movement.isOut
  )
  const advanced = made.some(
    runner =>
      runner.details.runner.id !== batter &&
      !runner.movement.isOut &&
      runner.movement.end > runner.movement.start
  )
  const grounder =
    GROUND_OUTS.includes(pending.outcome) ||
    pending.outcome === "Fielder's Choice"
  const forced = made.some(
    runner => runner.movement.isOut && runner.movement.forceOut
  )
  if (outs === 0) return
  if (!batterOut && outs === 1 && grounder)
    play.result.eventType = forced ? 'force_out' : 'fielders_choice_out'
  else if (
    pending.outcome === 'Ball Caught' &&
    pending.originalOuts < 2 &&
    scored
  )
    play.result.eventType = outs >= 2 ? 'sac_fly_double_play' : 'sac_fly'
  else if (
    pending.contactKind === 'bunt' &&
    GROUND_OUTS.includes(pending.outcome) &&
    batterOut &&
    advanced &&
    pending.originalOuts < 2
  )
    play.result.eventType = outs >= 2 ? 'sac_bunt_double_play' : 'sac_bunt'
  else if (outs >= 3)
    play.result.eventType = grounder
      ? 'grounded_into_triple_play'
      : 'triple_play'
  else if (outs === 2)
    play.result.eventType = grounder
      ? 'grounded_into_double_play'
      : 'double_play'
}

/**
 * The event type of a play a runner's third out ended between pitches: a
 * caught stealing or a pickoff names the base, anything else is a runner out.
 */
function betweenEventType(reason: string, from: number, to: number): string {
  if (reason === 'Caught Stealing') return `caught_stealing_${stealTarget(to)}`
  if (reason === 'Picked Off' && from >= 1 && from <= 3)
    return to > from
      ? `pickoff_caught_stealing_${stealTarget(to)}`
      : `pickoff_${from}b`
  return 'other_out'
}
/** The base a steal was headed for, as MLB's event types name it. */
function stealTarget(base: number): string {
  return base >= 4 ? 'home' : `${Math.max(2, base)}b`
}

/**
 * The event type of a runner's own action, when that action is what an
 * unfinished at-bat is saved as. An out uses `betweenEventType`. It names
 * what the play came to, so it differs from `actionType` in `document.ts`,
 * which names each runner's and each event's action: a pickoff throw the
 * runner beat is `pickoff_<n>b` there, as MLB names the attempt, but a play
 * whose result is `pickoff_<n>b` is a runner picked off.
 */
function safeActionEventType(reason: string, to: number): string {
  if (reason === 'Steal') return `stolen_base_${stealTarget(to)}`
  if (reason === 'Wild Pitch') return 'wild_pitch'
  if (reason === 'Passed Ball') return 'passed_ball'
  if (reason === 'Balk') return 'balk'
  if (reason === 'Illegal Pitch') return 'illegal_pitch'
  if (reason === 'Defensive Indifference') return 'defensive_indiff'
  if (reason === 'Throwing Error' || reason === 'Fielding Error') return 'error'
  return 'other_advance'
}

/**
 * Events a play holds that change only who is on the field or where: the
 * extra-innings runner placed, a pinch runner who leaves the order as it is,
 * a change of the batting order. None puts an at-bat under way.
 */
const LINEUP_EVENT_CODES = new Set([
  'placed_runner',
  'ts_courtesy_runner',
  'ts_batting_order'
])

/**
 * A pitch or a runner's play has happened, so the at-bat is no longer only a
 * lineup. Placing the extra-innings runner, a courtesy runner or a change of
 * the order starts nothing: a half ended before the first pitch after one
 * saves no play.
 */
export function atBatUnderWay(play: GamePlay): boolean {
  return (
    play.runners.some(runner => runner.details.movementReason !== PLACED) ||
    play.playEvents.some(
      event =>
        event.isSubstitution !== true &&
        !LINEUP_EVENT_CODES.has(event.details.code ?? '')
    )
  )
}

/**
 * What an at-bat ended by hand is stored as: the out, if a runner was put
 * out, otherwise the steal or other running play, otherwise
 * `ts_at_bat_ended`, which keeps the pitches without charging the batter a
 * plate appearance.
 */
function interruptedEvent(play: GamePlay): {
  event: string
  eventType: string
} {
  const out = [...play.runners].reverse().find(runner => runner.movement.isOut)
  if (out != null)
    return {
      event: RUNNER_OUT_EVENT,
      eventType: betweenEventType(
        out.details.movementReason,
        out.movement.start,
        out.movement.end
      )
    }
  // The batter never finished, so every runner moved between pitches: a balk
  // is the one award that keeps the same plate appearance. A row that moved
  // nobody (a runner back safe on a pickoff throw, a correction sending one
  // back) or placed one names no running play.
  const moves = play.runners.filter(
    runner =>
      runner.movement.start !== runner.movement.end &&
      runner.details.movementReason !== 'Back' &&
      runner.details.movementReason !== PLACED
  )
  const named =
    [...moves].reverse().find(runner => runner.movement.runScored === true) ??
    moves.at(-1)
  if (named == null)
    return { event: 'At Bat Ended', eventType: 'ts_at_bat_ended' }
  return {
    event: named.details.movementReason,
    eventType: safeActionEventType(
      named.details.movementReason,
      named.movement.end
    )
  }
}

/**
 * Saves the at-bat in progress without sending the batter to the dugout.
 * The pitches, the steals and the putouts stay on the play. The batting
 * order is left where it is, so he is up again next inning.
 */
function closeInterruptedAtBat(ctx: Ctx): void {
  const play = current(ctx)
  const named = interruptedEvent(play)
  play.result.event = named.event
  play.result.eventType = named.eventType
  play.result.description = named.event
  filePlay(ctx)
}

/** The scorebook entry End Game will make for the live appearance. */
export function endGameFiling(
  state: GameState
):
  | { kind: 'decided' | 'batted' | 'begun' | 'unbegun' }
  | { kind: 'partial'; result: string } {
  const play = state.liveData.plays.currentPlay
  if (play == null || state.final) return { kind: 'unbegun' }
  if (nextDecision(state) === 'close') return { kind: 'decided' }
  if (state.pending != null)
    return { kind: 'partial', result: play.source.teamstation.outcome }
  if (inPlay(play)) return { kind: 'batted' }
  return { kind: atBatUnderWay(play) ? 'begun' : 'unbegun' }
}

function chargedBases(
  ctx: Ctx
): NonNullable<GameState['beforeRunning']>['bases'] {
  return baseIds(ctx.state).map(id =>
    id == null ? null : { id, charge: chargeOf(ctx.state, ctx.charges, id) }
  )
}

/** A placement takes precedence over an omitted advance or putout of the same runner. */
function keepPlacement(ctx: Ctx, index: number, id: number): void {
  const saved = ctx.state.beforeRunning
  if (saved == null) return
  saved.bases = saved.bases.map((runner, base) => {
    if (base === index)
      return { id, charge: chargeOf(ctx.state, ctx.charges, id) }
    return runner?.id === id ? null : runner
  })
}

/** A replacement keeps the outgoing runner's base even if his advances are omitted. */
function replaceRunner(ctx: Ctx, leaving: number, incoming: number): void {
  ctx.charges.set(incoming, chargeOf(ctx.state, ctx.charges, leaving))
  ctx.charges.delete(leaving)
  const index = ctx.state.beforeRunning?.bases.findIndex(
    base => base?.id === leaving
  )
  if (index != null && index >= 0) keepPlacement(ctx, index, incoming)
  if (ctx.state.automaticRunner?.runner === leaving && halfUnbegun(ctx.state))
    ctx.state.automaticRunner = { runner: incoming }
}

/**
 * A ball without a result leaves no pitches in the book. If a runner already
 * scored independently, his running play still accounts for the run.
 */
function omitBattedBall(ctx: Ctx): void {
  discardUnusedChainEvents(ctx)
  const play = current(ctx)
  const counts =
    ctx.state.liveData.boxscore.teams[fieldingSide(ctx.state)].pitchCounts
  const kept: PlayEvent[] = []
  const indexes = new Map<number, number>()
  resetCount(ctx.state)
  const { balls, strikes } = line(ctx)
  for (const event of play.playEvents) {
    if (event.isPitch) {
      const pitcher = event.player.id
      if (counts[pitcher] > 1) counts[pitcher]--
      else Reflect.deleteProperty(counts, pitcher)
    } else {
      indexes.set(event.index, kept.length)
      kept.push({
        ...event,
        index: kept.length,
        count: { ...event.count, balls, strikes }
      })
    }
  }
  if (!play.runners.some(runner => runner.movement.runScored === true)) {
    // No play is filed when the unfinished batter has no independent run.
    delete ctx.filedEventIndexes
    const saved = ctx.state.beforeRunning
    if (saved != null) {
      const { currentInning: inning, isTopInning: top, outs } = line(ctx)
      BASE_KEYS.forEach((key, index) => {
        const runner = saved.bases[index]
        line(ctx).offense[key] =
          runner == null ? null : playerRef(ctx.state, runner.id)
        if (runner != null) ctx.charges.set(runner.id, runner.charge)
      })
      line(ctx).outs = saved.outs
      line(ctx).teams[fieldingSide(ctx.state)].errors = saved.errors
      outsCorrected(ctx.state, { inning, top, outs })
    }
    return
  }

  if (ctx.filedEventIndexes != null) {
    // The first map removed unused reservations. Remove pitches from its
    // destinations as well, preserving each surviving event's original key.
    const filed = new Map<number, number>()
    for (const [original, intermediate] of ctx.filedEventIndexes.indexes) {
      const finalIndex = indexes.get(intermediate)
      if (finalIndex != null) filed.set(original, finalIndex)
    }
    ctx.filedEventIndexes.indexes = filed
  }
  play.playEvents = kept
  play.count = count(ctx)
  for (const runner of play.runners) {
    const original = runner.details.playIndex
    if (original != null) runner.details.playIndex = indexes.get(original)
  }
  const detail = play.source.teamstation
  delete detail.contactKind
  delete detail.homeRunKind
  delete detail.landingHeight
  delete detail.trajectory
  delete detail.launchAngle
  delete detail.launchAngleSet
  for (const runner of detail.runnerActions ?? [])
    if (runner.pitchReference?.atBatIndex === play.about.atBatIndex)
      delete runner.pitchReference
  delete play.hitData
  closeInterruptedAtBat(ctx)
}

/** Three outs between pitches: the play ends as the runner's out, and so does the half. */
function finishBetween(
  ctx: Ctx,
  reason: string,
  from: number,
  to: number
): void {
  if (line(ctx).outs < 3) return
  const play = current(ctx)
  play.about.isComplete = true
  play.result.description = reason
  play.result.event = RUNNER_OUT_EVENT
  play.result.eventType = betweenEventType(reason, from, to)
  play.result.awayScore = line(ctx).teams.away.runs
  play.result.homeScore = line(ctx).teams.home.runs
  ctx.state.liveData.plays.allPlays.push(copyState(play))
  ctx.out.push({
    type: 'playClosed',
    atBatIndex: play.about.atBatIndex,
    eventType: play.result.eventType
  })
  nextHalf(ctx)
}

/**
 * A run between pitches, or on an award that keeps the appearance, reached
 * the run limit: the at-bat is filed as the play that scored that run, and
 * the half ends. A run past the limit, in a half read from documents already
 * at it, was taken back: the at-bat is filed as the play that would have
 * scored it. In such a half an `award` that scores nobody ends it too, and
 * names the at-bat. The batter at the plate leads off his team's next half.
 */
function endHalfAtRunLimit(ctx: Ctx, award?: string): void {
  const play = current(ctx)
  const reason =
    ctx.runTakenBack ??
    play.runners.findLast(runner => runner.movement.runScored === true)?.details
      .movementReason ??
    award!
  play.result.event = reason
  play.result.description = reason
  play.result.eventType = safeActionEventType(reason, 4)
  filePlay(ctx)
  nextHalf(ctx)
}

/** A run counts for the side; whether it was batted in is the runner's `rbi`. */
function scoreRun(ctx: Ctx, runner: number, rbi: boolean): void {
  line(ctx).teams[battingSide(ctx.state)].runs++
  ctx.out.push({ type: 'runScored', runner, rbi })
}

/** Runners who score by right score once nobody ahead of them is still to be decided. */
function resolveAutomaticHomes(ctx: Ctx): void {
  const pending = ctx.state.pending
  if (pending == null) return
  for (const move of pending.movements) {
    if (move.automaticHome !== true || move.resolved === true) continue
    if (line(ctx).outs >= 3) {
      move.resolved = true
      continue
    }
    if (ctx.state.homeQueue.length > 0) continue
    move.homeReleased = true
    move.resolved = true
    const reason =
      pending.automaticAward === true &&
      pending.outcome !== 'Balk' &&
      pending.outcome !== 'Illegal Pitch'
        ? current(ctx).result.event
        : pending.outcome
    const rbi = earnsRbi(pending.outcome, reason)
    scoreRun(ctx, move.playerId, rbi)
    recordRunner(ctx, move, { reason, rbi })
  }
}

/** The batter's choice is decided: everyone takes the base he was given. */
function commitChoiceIfResolved(ctx: Ctx): void {
  const pending = ctx.state.pending
  if (
    pending == null ||
    pending.choiceApplied === true ||
    !["Fielder's Choice", 'Error', 'Dropped Third Strike'].includes(
      pending.outcome
    ) ||
    line(ctx).outs >= 3 ||
    pending.movements.some(move => move.to < 4 && move.decision === 'pending')
  )
    return
  pending.choiceApplied = true
  for (const key of BASE_KEYS) line(ctx).offense[key] = null
  for (const move of pending.movements) {
    if (move.decision === 'out') continue
    if (move.to === 4) move.decision = 'pending'
    else setBase(ctx, move.playerId, move.to)
  }
  rebuildQueue(ctx)
  for (const move of pending.movements)
    if (move.decision !== 'out' && move.from !== move.to) {
      if (move.to < 4)
        recordRunner(ctx, move, {
          reason: pending.outcome,
          credits: fielded(ctx, move)
        })
      moved(ctx, move)
    }
}

/** A fielded-ball credit on the batter's own record, when the play has a fielder. */
function fielded(ctx: Ctx, move: Movement): RunnerCredit[] {
  const pending = ctx.state.pending
  return move.from === 0 && pending?.fielder != null
    ? [fieldedCredit(ctx.state, pending.fielder)]
    : []
}

/** Everything that follows by rule once an action has landed. */
function settle(ctx: Ctx): void {
  const pending = ctx.state.pending
  if (pending == null || choiceOpen(ctx.state)) return
  commitChoiceIfResolved(ctx)
  resolveAutomaticHomes(ctx)
  // A run held for the play's calls, or for a runner ahead of it still headed
  // home, settles the run limit once nothing holds it.
  settleRunLimit(ctx)
  if (pending.sameAppearance === true && nextDecision(ctx.state) === 'close') {
    ctx.state.pending = null
    if (current(ctx).source.teamstation.halfEndedBy === 'runLimit')
      endHalfAtRunLimit(ctx, pending.outcome)
    else finishBetween(ctx, pending.outcome, 0, 0)
  }
}

function prepareHit(ctx: Ctx): void {
  const pending = ctx.state.pending!
  const bases = HIT_BASES[pending.outcome]
  if (bases == null) return
  const batter = current(ctx).matchup.batter.id
  const runners = pending.originalBases
    .map((id, index) => ({ id, from: index + 1 }))
    .filter((row): row is { id: number; from: number } => row.id != null)
    .reverse()
  pending.movements = [...runners, { id: batter, from: 0 }].map(row => {
    const offeredTo = Math.min(4, row.from + bases)
    const forced =
      row.from === 0 ||
      pending.originalBases.slice(0, row.from).every(id => id != null)
    const force = forced && offeredTo === row.from + 1
    const automaticHome = pending.outcome === 'Home Run'
    // Unforced one-base advances short of home still place the runner
    // (2→3 on a single with first open), but keep offeredTo so correction
    // can drag him back to the start base with no Safe/Out strip.
    const hitOffer =
      row.from > 0 && !force && offeredTo < 4 && offeredTo === row.from + 1
    return {
      playerId: row.id,
      start: row.from,
      from: row.from,
      to: offeredTo,
      offeredTo: hitOffer ? offeredTo : undefined,
      automaticHome,
      force,
      decision: offeredTo === 4 && !automaticHome ? 'pending' : 'safe',
      resolved: false
    }
  })
  rebuildQueue(ctx)
  for (const key of BASE_KEYS) line(ctx).offense[key] = null
  for (const movement of pending.movements) {
    if (movement.to < 4) {
      setBase(ctx, movement.playerId, movement.to)
      recordRunner(ctx, movement, {
        reason: pending.outcome,
        credits: fielded(ctx, movement)
      })
    }
    moved(ctx, movement)
  }
  if (pending.outcome !== 'Error')
    line(ctx).teams[battingSide(ctx.state)].hits++
}

/**
 * A ground out with fewer than two out sends every other runner up one base,
 * lead runner first. Each keeps the base he started from, so the scorer can
 * drag him back there, forced or not; the runner from third waits on the home
 * call, and his run counts only once he is safe. With two out the batter's
 * out ends the half and nobody moves.
 */
function prepareGroundOut(ctx: Ctx): void {
  const pending = ctx.state.pending!
  if (!GROUND_OUTS.includes(pending.outcome) || pending.originalOuts >= 2)
    return
  const runners = pending.originalBases
    .map((id, index) => ({ id, from: index + 1 }))
    .filter((row): row is { id: number; from: number } => row.id != null)
    .reverse()
  pending.movements = runners.map(row => ({
    playerId: row.id,
    start: row.from,
    from: row.from,
    to: row.from + 1,
    offeredTo: row.from + 1,
    groundOffer: true,
    force: forcedFrom(ctx.state, row.from),
    decision: row.from + 1 === 4 ? 'pending' : 'safe',
    resolved: false
  }))
  rebuildQueue(ctx)
  for (const key of BASE_KEYS) line(ctx).offense[key] = null
  for (const movement of pending.movements) {
    if (movement.to < 4) {
      setBase(ctx, movement.playerId, movement.to)
      recordRunner(ctx, movement, { reason: 'Ground Out' })
    }
    moved(ctx, movement)
  }
}

/**
 * Puts each runner of an award where it sends him. Only the batter and the
 * runners he forced move; a runner the award did not force stays on his base
 * and, as in the feed, has no entry on the play.
 */
function applyAwardMovements(ctx: Ctx, reason: string): void {
  const pending = ctx.state.pending!
  rebuildQueue(ctx)
  for (const key of BASE_KEYS) line(ctx).offense[key] = null
  for (const movement of pending.movements) {
    if (movement.to < 4) {
      setBase(ctx, movement.playerId, movement.to)
      if (movement.to !== movement.from) recordRunner(ctx, movement, { reason })
    }
    moved(ctx, movement)
  }
}

/** The batter's side of a play: an out made at once, a choice to resolve, or nothing more. */
function prepareBatterResult(ctx: Ctx): void {
  const pending = ctx.state.pending!
  const batter = current(ctx).matchup.batter.id
  if (pending.outcome === 'Error') {
    pending.errorPending = true
    pending.choiceApplied = true
  } else if (pending.outcome === 'Dropped Third Strike') {
    // Forced runners take their base at once and a runner forced home waits
    // for the home call. The batter heads for first and waits for his own
    // call, except with the bases loaded, when he is taken to be safe.
    const loaded = pending.originalBases.every(id => id != null)
    pending.choiceApplied = true
    pending.movements = [
      {
        playerId: batter,
        from: 0,
        to: 1,
        force: true,
        decision: loaded ? 'safe' : 'pending',
        resolved: loaded
      }
    ]
    let forced = true
    pending.originalBases.forEach((id, index) => {
      if (id == null) {
        forced = false
        return
      }
      const to = index + 1 + (forced ? 1 : 0)
      pending.movements.push({
        playerId: id,
        from: index + 1,
        to,
        force: forced,
        decision: to === 4 ? 'pending' : 'safe',
        resolved: to !== 4
      })
    })
    for (const key of BASE_KEYS) line(ctx).offense[key] = null
    rebuildQueue(ctx)
    for (const move of pending.movements) {
      if (move.to < 4) setBase(ctx, move.playerId, move.to)
      if (move.from !== move.to) {
        if (move.decision === 'safe')
          recordRunner(ctx, move, { reason: pending.outcome })
        moved(ctx, move)
      }
    }
  } else if (pending.outcome === "Fielder's Choice") {
    pending.movements = pending.originalBases
      .map((id, index) => ({ id, from: index + 1 }))
      .filter((row): row is { id: number; from: number } => row.id != null)
      .map(row => ({
        playerId: row.id,
        from: row.from,
        to: row.from,
        force: false,
        decision: 'safe' as const,
        resolved: true
      }))
    pending.movements.push({
      playerId: batter,
      from: 0,
      to: 0,
      force: true,
      decision: 'pending'
    })
  } else if (pending.outcome === 'Ball Caught' && pending.fielder != null) {
    finishOut(ctx, {
      runner: batter,
      from: 0,
      to: 0,
      reason: 'Ball Caught',
      fielders: [pending.fielder]
    })
  }
}

interface OutCall {
  betweenPitches?: boolean
  runner: number
  from: number
  to: number
  reason: string
  fielders: FielderRef[]
  locations?: Point[]
  runnerLocation?: Point
  /** Position of the confirmed putout being submitted by the scoring controls. */
  relayCall?: { index: number; outsBefore?: number }
}

/**
 * A runner is out. A third out that was a force takes back every run the play
 * scored, and ends the half for everyone still headed home.
 */
function finishOut(ctx: Ctx, call: OutCall): void {
  const pending = ctx.state.pending
  const l = line(ctx)
  const relay = pending?.answeredChoice
  if (relay != null) {
    // Completion resubmits the confirmed putouts in order. An independent out
    // follows every saved call, but a resubmitted out precedes the later calls.
    const earlier = relay.calls.slice(0, call.relayCall?.index)
    if (l.outs + pendingPutouts(earlier) + 1 >= 3) {
      relay.calls = earlier
      // The scoring controls place their safe advances as the play completes.
      // The run limit waits for this out, which ends the half with the calls:
      // forced, it takes back the runs they scored. The action's `settle`
      // settles the limit after it.
      if (call.relayCall == null) fileChoiceMovements(ctx, false)
      else applyAnsweredChoice(ctx, false)
    }
  }
  if (l.outs >= 3) return
  const old = pending?.movements.find(move => move.playerId === call.runner)
  // Put out at the next base while the batter is still running, and with
  // every base behind him taken, a runner is forced: the lead runner of a
  // double play, retired before the batter.
  const force =
    (call.to === call.from + 1 && forcedFrom(ctx.state, call.from)) ||
    (pending?.outcome !== "Fielder's Choice" &&
      old?.force === true &&
      old.decision === 'pending') ||
    (call.from === 0 && call.to <= 1)
  l.outs++
  // A batter who reached on an error and is then put out on the same play
  // makes the one out his error already counted.
  if (
    pending?.batterReachedOnError !== true ||
    call.runner !== current(ctx).matchup.batter.id
  )
    addErrorlessOut(ctx.state)
  const movement: Movement = {
    playerId: call.runner,
    from: call.from,
    to: call.to,
    force,
    decision: 'out',
    resolved: true
  }
  if (old != null) Object.assign(old, movement)
  else pending?.movements.push(movement)
  setBase(ctx, call.runner, 0)
  for (let i = 1; i < call.fielders.length; i++)
    ctx.out.push({
      type: 'throwMade',
      from: call.fielders[i - 1],
      to: call.fielders[i]
    })
  const route =
    call.locations == null
      ? undefined
      : call.fielders.map((id, i) => ({
          id,
          point: call.locations?.[i] ?? call.locations?.at(-1) ?? { x: 0, z: 0 }
        }))
  recordRunner(ctx, movement, {
    reason: call.reason,
    byAction: call.betweenPitches,
    credits: outCredits(ctx.state, call.fielders),
    route,
    thrower: call.locations?.[0],
    defender: call.runnerLocation ?? call.locations?.at(-1)
  })
  actionEvent(ctx, call.runner, call.reason)
  ctx.out.push({
    type: 'outRecorded',
    runner: call.runner,
    from: call.from,
    at: call.to,
    outs: l.outs
  })
  const outsBefore = call.relayCall?.outsBefore
  if (outsBefore != null && outsBefore < l.outs - 1)
    orderChoiceOuts(ctx, new Map([[call.runner, outsBefore]]))
  ctx.state.homeQueue = ctx.state.homeQueue.filter(id => id !== call.runner)
  if (l.outs >= 3) {
    if (pending != null && force) {
      const taken = l.teams[battingSide(ctx.state)].runs - pending.originalRuns
      l.teams[battingSide(ctx.state)].runs = pending.originalRuns
      const play = current(ctx)
      for (const record of play.runners.slice(
        pending.originalRunnerRecordCount
      )) {
        record.movement.runScored = false
        record.details.rbi = false
        record.details.earned = false
        record.details.teamUnearned = false
      }
      countRbi(play)
      for (const record of (play.source.teamstation.runnerActions ?? []).slice(
        pending.originalRunnerRecordCount
      ))
        record.runScored = false
      if (taken > 0) ctx.out.push({ type: 'runsTakenBack', runs: taken })
    }
    ctx.state.homeQueue = []
  }
}

// ---- The actions ----

/**
 * A trailing runner can earn an advance before a pitch even though the lead
 * runner still occupies his destination. File the event at its actual count.
 * The eventual lead-first movements attach their rows to this event.
 */
function reserveBeforePitch(ctx: Ctx, pitch: PitchAction): void {
  const play = current(ctx)
  const detail = play.source.teamstation
  const bases = baseIds(ctx.state)
  const lineScore = line(ctx)
  const rules = rulesOf(ctx.state).rules
  const inningEnds =
    countAfterPitch(lineScore, pitch.call, rules).add === 'strike' &&
    lineScore.strikes === rules.strikesForOut - 1 &&
    lineScore.outs === 2
  if (inningEnds) return
  for (const group of pitch.beforeAdvances ?? pitch.beforeErrors ?? []) {
    const isError =
      group.reason === 'Throwing Error' || group.reason === 'Fielding Error'
    if (isError !== (group.error != null))
      refuse('illegal', 'Choose a defender only for an error')
    if (group.error != null && !isFielder(ctx, group.error))
      refuse('unknownPlayer', 'Choose a defender for the error')
    if (new Set(group.runners).size !== group.runners.length)
      refuse('illegal', 'Choose each advancing runner once')
    const runners = group.runners.filter(id => {
      const base = bases.indexOf(id)
      if (
        base < 0 ||
        detail.chainErrors?.some(
          e => e.chainStart === group.chainStart && e.runners.includes(id)
        ) === true
      )
        refuse('illegal', 'Choose a runner still awaiting his advance')
      // On ball four a forced runner takes his award instead.
      return (
        pitch.call !== 'B' ||
        lineScore.balls !== rules.ballsForWalk - 1 ||
        bases.slice(0, base).some(id => id == null)
      )
    })
    if (runners.length === 0) continue
    let event = group.event
    if (event == null) {
      event = play.playEvents.length
      actionEvent(ctx, runners[0], group.reason)
      delete play.playEvents[event].details.runnerEntry
    } else if (
      previousRunnerError(ctx.state, group.reason, group.error, event) !== event
    )
      refuse('illegal', 'That error is no longer available for this advance')
    detail.chainErrors ??= []
    detail.chainErrors.push({ ...group, runners, event })
  }
}

/** What a pitch adds to the count (`countAfterPitch`), using a courtesy foul it takes. */
function countCall(
  ctx: Ctx,
  call: PitchAction['call']
): { add: 'ball' | 'strike' | null; detail?: 'foulOut' | 'ownBall' } {
  const l = line(ctx)
  const { courtesyFoulUsed, ...counted } = countAfterPitch(
    l,
    call,
    rulesOf(ctx.state).rules
  )
  if (courtesyFoulUsed) l.courtesyFoulsUsed = (l.courtesyFoulsUsed ?? 0) + 1
  return counted
}

function pitch(ctx: Ctx, action: PitchAction): void {
  if (ctx.state.pending != null)
    refuse('notNow', 'Finish the current play first')
  const play = current(ctx)
  if (inPlay(play)) refuse('notNow', 'A ball in play needs its result')
  const l = line(ctx)
  const outs = l.outs
  const { ballsForWalk, strikesForOut } = rulesOf(ctx.state).rules
  if (action.retainPitchFor != null) {
    const ref = ctx.state.recentPitch
    if (
      ref == null ||
      ref.atBatIndex === play.about.atBatIndex ||
      !hasEligiblePitch(ctx.state) ||
      action.retainPitchFor.some(id => !baseIds(ctx.state).includes(id))
    )
      refuse('illegal', 'Choose a runner and the preceding batter’s last pitch')
    play.source.teamstation.retainedPitch = {
      ...ref,
      runners: action.retainPitchFor
    }
  }
  if (action.beforeAdvances != null || action.beforeErrors != null)
    reserveBeforePitch(ctx, action)
  countPitch(ctx)
  const counted = countCall(ctx, action.call)
  if (counted.add === 'ball') l.balls++
  else if (counted.add === 'strike') l.strikes++
  pitchEvent(ctx, action.call, PITCH_CALL_NAMES[action.call], {
    balls: l.balls,
    strikes: l.strikes,
    outs
  })
  const thrown = play.playEvents[play.playEvents.length - 1]
  const pitchData = pitchDataOf(play, action)
  if (pitchData != null) thrown.pitchData = pitchData
  const type = typeOf(action)
  if (type != null) thrown.details.type = type
  ctx.out.push({
    type: 'pitchThrown',
    call: action.call,
    pitcher: play.matchup.pitcher.id
  })
  ctx.state.recentPitch =
    action.call === 'F'
      ? null
      : { atBatIndex: play.about.atBatIndex, index: play.playEvents.length - 1 }
  if (l.balls >= ballsForWalk || l.strikes >= strikesForOut) {
    const walk = l.balls >= ballsForWalk
    const originalBases = baseIds(ctx.state)
    const pending = newResolution(ctx, walk ? 'Walk' : 'Strikeout', {
      automaticAward: walk
    })
    ctx.state.pending = pending
    play.result.event = walk ? 'Walk' : 'Strikeout'
    play.result.eventType = walk ? 'walk' : 'strikeout'
    play.result.description = play.result.event
    play.source.teamstation.outcome = play.result.event
    if (!walk && counted.detail != null)
      play.source.teamstation[counted.detail] = true
    if (walk) {
      let carry: number | null = play.matchup.batter.id
      for (let base = 1; base <= 3 && carry != null; base++) {
        const id: number = carry
        carry = originalBases[base - 1]
        setBase(ctx, id, base)
        pending.movements.push({
          playerId: id,
          from: base - 1,
          to: base,
          force: true,
          decision: 'safe'
        })
      }
      if (carry != null)
        pending.movements.push({
          playerId: carry,
          from: 3,
          to: 4,
          force: true,
          decision: 'safe',
          automaticHome: true
        })
      for (const movement of pending.movements) {
        if (movement.to < 4) recordRunner(ctx, movement, { reason: 'Walk' })
        moved(ctx, movement)
      }
    } else {
      l.outs++
      addErrorlessOut(ctx.state)
      const batter = play.matchup.batter.id
      const movement: Movement = {
        playerId: batter,
        from: 0,
        to: 0,
        force: false,
        decision: 'out',
        resolved: true
      }
      pending.movements.push(movement)
      recordRunner(ctx, movement, { reason: 'Strikeout' })
      ctx.out.push({
        type: 'outRecorded',
        runner: batter,
        from: 0,
        at: 0,
        outs: l.outs
      })
    }
  }
  play.count = count(ctx)
}

const TRAJECTORY_ANGLES = {
  ground_ball: -10,
  line_drive: 20,
  fly_ball: 40,
  popup: 60,
  chopper: -35
} as const

function ballInPlay(ctx: Ctx, action: BallInPlayAction): void {
  if (ctx.state.pending != null)
    refuse('notNow', 'Finish the current play first')
  const play = current(ctx)
  // The ball already in play: this says more about it, and throws no pitch.
  const again = inPlay(play)
  if (!again) {
    ctx.state.recentPitch = null
    countPitch(ctx)
    pitchEvent(
      ctx,
      'X',
      action.contact === 'bunt' ? 'Bunt in Play' : 'Ball in Play'
    )
    ctx.out.push({
      type: 'pitchThrown',
      call: 'X',
      pitcher: play.matchup.pitcher.id
    })
  } else if (play.source.teamstation.contactKind !== action.contact)
    refuse('illegal', 'The ball is already in play as a different contact')
  play.source.teamstation.contactKind = action.contact
  // The pitch the batter hit, which a second ball in play says more of.
  const pitchData = pitchDataOf(play, action)
  const hit = play.playEvents.findLast(event => event.details.isInPlay === true)
  if (pitchData != null && hit != null)
    hit.pitchData = { ...hit.pitchData, ...pitchData }
  const type = typeOf(action)
  if (type != null && hit != null) hit.details.type = type
  // A launch angle is from -90 to 90 degrees. Any other is dropped rather
  // than refused, so a saved play that holds one still replays: the ball is
  // in play without it.
  const given = isLaunchAngle(action.launchAngle)
    ? action.launchAngle
    : undefined
  const angle =
    given ??
    (action.trajectory == null
      ? undefined
      : TRAJECTORY_ANGLES[action.trajectory])
  if (action.fielder != null) {
    if (!isFielder(ctx, action.fielder))
      refuse('unknownPlayer', 'That player is not in the field')
    ctx.out.push({ type: 'ballFielded', fielder: action.fielder })
  }
  if (angle != null || action.location != null || action.fielder != null) {
    // A stand-in at an empty position leaves the fielder out: only his
    // position is known.
    const fielder =
      action.fielder == null ? undefined : fielderOf(ctx.state, action.fielder)
    play.hitData = withoutUndefined({
      launchAngle: angle,
      trajectory: angle == null ? undefined : trajectoryLabel(angle),
      coordinates: action.location == null ? undefined : { ...action.location },
      fielder: fielder?.player,
      position: fielder?.position
    })
    // The scorer's own pick, which the label and MLB's list both lose.
    const detail = play.source.teamstation
    if (angle == null) {
      delete detail.trajectory
      delete detail.launchAngle
      delete detail.launchAngleSet
    } else {
      detail.trajectory = action.trajectory ?? trajectoryOf(angle)
      detail.launchAngle = angle
      if (given != null && action.launchAngleDragged === true)
        detail.launchAngleSet = true
      else delete detail.launchAngleSet
    }
  }
  const kind =
    action.homeRunKind ??
    (action.location == null ? undefined : homeRunKind(action.location))
  if (kind != null) play.source.teamstation.homeRunKind = kind
  if (action.landingHeight != null)
    play.source.teamstation.landingHeight = action.landingHeight
}

/**
 * Whether a fielder is in the field now: a player on the defense, or a
 * stand-in at a position of the game nobody is playing.
 */
function isFielder(ctx: Ctx, id: FielderRef): boolean {
  return canField(line(ctx).defense, id, positionsFor(rulesOf(ctx.state).rules))
}

/** One hop of a stored route: the player, or a stand-in's position. */
function routeHop(state: GameState, id: FielderRef, location: Point): RouteHop {
  return isPosition(id)
    ? { position: id, location }
    : { player: playerRef(state, id), location }
}

const BATTED: Partial<Record<ResultAction['eventType'], ResolutionOutcome>> = {
  single: 'Single',
  double: 'Double',
  triple: 'Triple',
  home_run: 'Home Run',
  field_error: 'Error',
  fielders_choice: "Fielder's Choice"
}
const OUT_OUTCOMES = {
  throw: 'Ground Out',
  catch: 'Ball Caught',
  interference: 'Batter Interference',
  first: 'Out at First'
} as const
const AWARDS = {
  hit_by_pitch: 'Hit by Pitch',
  intent_walk: 'Intentional Walk',
  catcher_interference: "Catcher's Interference"
} as const

function result(ctx: Ctx, action: ResultAction): void {
  if (ctx.state.pending != null)
    refuse('notNow', 'Finish the current play first')
  const play = current(ctx)
  const type = action.eventType
  const batted =
    BATTED[type] ??
    (type === 'field_out' ? OUT_OUTCOMES[action.outBy ?? 'throw'] : undefined)
  if (batted != null) {
    battedResult(ctx, action, batted)
    return
  }
  if (inPlay(play))
    refuse('notNow', 'A ball in play needs a batted-ball result')
  const rules = rulesOf(ctx.state).rules
  // Where the rules count a hit batter as a ball or a strike, he takes no
  // base: the pitch counts, a strike when it was in his zone.
  if (type === 'hit_by_pitch' && rules.hitBatter === 'ballOrStrike') {
    pitch(ctx, { type: 'pitch', call: action.inZone === true ? 'C' : 'B' })
    return
  }
  ctx.state.recentPitch = null
  if (type === 'strikeout') {
    if (playEligibility(ctx.state, 'Dropped Third Strike') != null)
      refuse('illegal', 'Requires two strikes and first empty or two outs')
    const strikes = rules.strikesForOut
    countPitch(ctx)
    // Strike three the catcher did not hold: a strike, not a ball in play.
    pitchEvent(ctx, 'S', 'Dropped Third Strike', { ...count(ctx), strikes })
    play.result.event = 'Strikeout'
    play.result.eventType = 'strikeout'
    play.result.description = 'Dropped Third Strike'
    play.source.teamstation.outcome = 'Dropped Third Strike'
    line(ctx).strikes = strikes
    play.count.strikes = strikes
    ctx.state.pending = newResolution(ctx, 'Dropped Third Strike')
    prepareBatterResult(ctx)
    return
  }
  if (type === 'other_out') {
    playAction(ctx, 'other_out', 'Batter Out — Other')
    play.result.event = 'Batter Out — Other'
    play.result.eventType = 'other_out'
    play.result.description = 'Batter Out — Other'
    play.source.teamstation.outcome = 'Batter Out — Other'
    ctx.state.pending = newResolution(ctx, 'Batter Out — Other')
    return
  }
  const occupied = baseIds(ctx.state)
  const batter = play.matchup.batter.id
  const movements: Movement[] = []
  let label: string
  if (type === 'manual_placement') {
    if (occupied.some(id => id != null))
      refuse('illegal', 'Requires empty bases')
    const base = destinationBase(action.base ?? '1B')
    label = 'Put Batter on Base'
    playAction(ctx, 'manual_placement', label)
    movements.push({
      playerId: batter,
      from: 0,
      to: base,
      force: false,
      decision: 'safe'
    })
    ctx.state.pending = newResolution(ctx, 'Manual placement', {
      automaticAward: true
    })
  } else {
    label = AWARDS[type as keyof typeof AWARDS]
    if (type === 'hit_by_pitch') {
      countPitch(ctx)
      pitchEvent(ctx, 'H', label)
    } else playAction(ctx, type, label)
    ctx.state.pending = newResolution(ctx, 'Walk', { automaticAward: true })
    // Catcher's interference is an error: the batter might have been out.
    if (type === 'catcher_interference') batterReachedOnError(ctx)
    movements.push({
      playerId: batter,
      from: 0,
      to: 1,
      force: true,
      decision: 'safe'
    })
    let forced = true
    occupied.forEach((id, index) => {
      if (id == null) {
        forced = false
        return
      }
      const to = forced ? index + 2 : index + 1
      movements.push({
        playerId: id,
        from: index + 1,
        to,
        force: forced,
        decision: 'safe'
      })
    })
  }
  for (const movement of movements) movement.automaticHome = movement.to === 4
  play.result.event = label
  play.result.eventType = type
  play.result.description = label
  play.source.teamstation.outcome = label
  ctx.state.pending.movements = movements
  applyAwardMovements(ctx, label)
}

function battedResult(
  ctx: Ctx,
  action: ResultAction,
  outcome: ResolutionOutcome
): void {
  const play = current(ctx)
  if (!inPlay(play)) ballInPlay(ctx, { type: 'ballInPlay', contact: 'swing' })
  const contact = play.source.teamstation.contactKind ?? 'swing'
  if (contact === 'bunt' && !rulesOf(ctx.state).rules.bunting) {
    illegalBunt(ctx)
    return
  }
  if (contact === 'bunt' && outcome === 'Home Run')
    refuse('illegal', 'A bunt cannot be a home run')
  if (
    outcome === "Fielder's Choice" &&
    !baseIds(ctx.state).some(id => id != null)
  )
    refuse('illegal', "A fielder's choice needs a runner on base")
  // A home run said to be neither is read as the batting team's limit has it.
  const side = battingSide(ctx.state)
  const kind =
    play.source.teamstation.homeRunKind ?? unsaidHomeRunKind(ctx.state, side)
  if (
    outcome === 'Home Run' &&
    kind === 'out-of-park' &&
    atHomeRunLimit(ctx.state, side)
  ) {
    homeRunOverLimit(ctx, contact)
    return
  }
  // A stand-in at an empty position is known by his position alone.
  const standIn = play.hitData?.position
  const fielder =
    play.hitData?.fielder?.id ?? (isPosition(standIn) ? standIn : undefined)
  ctx.state.pending = newResolution(ctx, outcome, {
    contactKind: contact,
    fielder,
    ...(outcome === 'Home Run' ? { homeRunKind: kind } : {})
  })
  if (outcome === 'Error') batterReachedOnError(ctx)
  play.result.event = outcome
  play.result.eventType = action.eventType
  play.result.description = outcome
  play.source.teamstation.outcome = outcome
  if (GROUND_OUTS.includes(outcome) || outcome === 'Ball Caught')
    play.source.teamstation.outSubtype = outcome
  if (outcome === 'Home Run') play.source.teamstation.homeRunKind = kind
  else {
    delete play.source.teamstation.homeRunKind
    delete play.source.teamstation.landingHeight
  }
  const landed = play.hitData?.coordinates
  const foul =
    action.foulCaught ?? (landed != null && fielder != null && !isFair(landed))
  if (foul && outcome === 'Ball Caught') {
    play.source.teamstation.foulCaught = true
    play.result.description = 'Foul ball caught'
  }
  prepareHit(ctx)
  if (action.advance === 'ground') prepareGroundOut(ctx)
  prepareBatterResult(ctx)
}

/**
 * A bunt where the rules allow none, whatever result was posted for it: the
 * batter is out, the catcher's putout, and the runners hold. It is no hit
 * and no sacrifice.
 */
function illegalBunt(ctx: Ctx): void {
  const play = current(ctx)
  const detail = play.source.teamstation
  play.result.event = 'Illegal Bunt'
  play.result.eventType = 'field_out'
  play.result.description = 'Illegal Bunt'
  detail.outcome = 'Illegal Bunt'
  detail.illegalBunt = true
  delete detail.homeRunKind
  delete detail.landingHeight
  ctx.state.pending = newResolution(ctx, 'Batter Out — Other', {
    contactKind: 'bunt',
    automaticAward: true
  })
  finishOut(ctx, {
    runner: play.matchup.batter.id,
    from: 0,
    to: 0,
    reason: 'Illegal Bunt',
    fielders: [line(ctx).defense.C?.id ?? 'C']
  })
}

/**
 * A home run over the fence with the batting team at its limit: the batter
 * is out, the catcher's putout, and the runners hold. It is no hit, scores
 * nobody and does not count toward the limit. Where the rules make it an
 * inning-ending out, the half ends with it, the outs it added marked.
 */
function homeRunOverLimit(ctx: Ctx, contactKind: 'swing' | 'bunt'): void {
  const play = current(ctx)
  const detail = play.source.teamstation
  play.result.event = 'Home Run Over Limit'
  play.result.eventType = 'ts_hr_over_limit'
  play.result.description = 'Home Run Over Limit'
  detail.outcome = 'Home Run Over Limit'
  // The ball left the park, and the field still draws where it went.
  detail.homeRunKind = 'out-of-park'
  ctx.state.pending = newResolution(ctx, 'Batter Out — Other', {
    contactKind,
    automaticAward: true
  })
  finishOut(ctx, {
    runner: play.matchup.batter.id,
    from: 0,
    to: 0,
    reason: 'Home Run Over Limit',
    fielders: [line(ctx).defense.C?.id ?? 'C']
  })
  if (rulesOf(ctx.state).rules.overLimit === 'inningEndingOut')
    limitEndsHalf(ctx, 'homeRunLimit')
}

function fieldingPlay(ctx: Ctx, action: FieldingPlayAction): void {
  const pending = ctx.state.pending
  const call = action.choiceCall
  if (call != null) {
    const from = (pending?.originalBases.indexOf(call.runner) ?? -1) + 1
    if (
      pending?.outcome !== "Fielder's Choice" ||
      pending.choiceApplied === true ||
      action.error != null ||
      from === 0 ||
      !Number.isInteger(call.to) ||
      call.to <= from ||
      call.to > 4 ||
      !Number.isFinite(call.location.x) ||
      !Number.isFinite(call.location.z) ||
      pending.movements.some(
        move => move.playerId === call.runner && move.decision === 'out'
      ) ||
      pending.answeredChoice?.calls.some(
        other => other.runner === call.runner && other.replaced !== true
      ) === true ||
      action.locations?.length !== action.fielders.length
    )
      refuse('illegal', 'Choose a runner and a destination on this relay')
    const route = action.fielders.map((id, index) => ({
      id,
      point: action.locations![index]
    }))
    const previous = pending.answeredChoice
    const lastPutout =
      previous?.calls.findLast(other => other.putout != null)?.putout ?? 0
    if (
      (previous != null &&
        (previous.route.length !== route.length ||
          previous.route.some(
            (hop, index) =>
              hop.id !== route[index].id ||
              hop.point.x !== route[index].point.x ||
              hop.point.z !== route[index].point.z
          ))) ||
      (call.putout != null &&
        (!Number.isInteger(call.putout) ||
          call.putout < lastPutout ||
          call.putout >= route.length))
    )
      refuse('illegal', 'Choose a fielder on the same relay')
    saveChoiceRoute(ctx, route)
    pending.answeredChoice = {
      route,
      calls: [
        ...(previous?.calls ?? []),
        { ...call, outsBefore: line(ctx).outs }
      ]
    }
    ctx.liveScoring = true
    return
  }
  if (pending?.errorPending !== true || action.error == null)
    refuse('notNow', 'No error is waiting to be charged')
  if (!action.fielders.includes(action.error))
    refuse('illegal', 'The fielder charged must have handled the ball')
  for (const id of action.fielders)
    if (!isFielder(ctx, id))
      refuse('unknownPlayer', 'That player is not in the field')
  const play = current(ctx)
  const charged = fielderOf(ctx.state, action.error)
  play.source.teamstation.errorCredit = {
    ...(charged.player == null
      ? { position: action.error as Position }
      : { player: charged.player }),
    defensiveRoute: action.fielders.map((id, i) =>
      routeHop(ctx.state, id, action.locations?.[i] ?? { x: 0, z: 0 })
    )
  }
  const batterRecord = play.runners.find(
    runner =>
      runner.details.runner.id === play.matchup.batter.id &&
      runner.movement.start === 0
  )
  batterRecord?.credits.push(
    errorCredit(ctx.state, action.error, action.errorKind)
  )
  line(ctx).teams[fieldingSide(ctx.state)].errors++
  pending.errorPending = false
  ctx.out.push({ type: 'errorCharged', fielder: action.error })
}

/** Where a runner is now: a base, the plate, or headed home. */
function locate(ctx: Ctx, runner: number): number {
  const base = baseIds(ctx.state).indexOf(runner) + 1
  if (base > 0) return base
  if (ctx.state.homeQueue.includes(runner)) return 4
  if (current(ctx).matchup.batter.id === runner) return 0
  return -1
}

/** Whole-play relay metadata is separate from a particular out's credits. */
function saveChoiceRoute(
  ctx: Ctx,
  route: NonNullable<RunnerMovementAction['fieldingRoute']>
): void {
  if (ctx.state.pending?.outcome !== "Fielder's Choice")
    refuse('notNow', 'A whole fielding route belongs to a fielder’s choice')
  if (
    route.length === 0 ||
    route.some(
      hop =>
        !isFielder(ctx, hop.id) ||
        !Number.isFinite(hop.point.x) ||
        !Number.isFinite(hop.point.z)
    )
  )
    refuse('illegal', 'Choose the fielders and their locations')
  current(ctx).source.teamstation.fieldingRoute = route.map(hop =>
    routeHop(ctx.state, hop.id, { ...hop.point })
  )
}

/**
 * `joining` is the event of the action this movement is part of, when that
 * action has already written it: the second runner a wild pitch moved.
 */
function runnerMovement(
  ctx: Ctx,
  action: RunnerMovementAction,
  joining?: number
): void {
  const state = ctx.state
  // A run that would reach the run limit before the ball in play has its
  // result would end the half without that result: the result comes first.
  const limit = runLimitOf(state)
  if (
    limit != null &&
    action.out !== true &&
    destinationBase(action.to) === 4 &&
    awaitingResult(state) &&
    halfRuns(state) + 1 >= limit
  )
    refuse('notNow', 'A ball in play needs its result')
  if (action.error != null) {
    if (
      action.out === true ||
      !['Throwing Error', 'Fielding Error'].includes(action.reason ?? '')
    )
      refuse('illegal', 'Charge a defender only for an advance on an error')
    if (!isFielder(ctx, action.error))
      refuse('unknownPlayer', 'That player is not in the field')
  }
  if (
    action.pitchReference != null &&
    (!['Wild Pitch', 'Passed Ball'].includes(action.reason ?? '') ||
      !hasEligiblePitch(state, action.pitchReference, action.runner))
  )
    refuse('illegal', 'Choose a pitch the catcher could miss')
  // Only this runner's reserved event can be claimed across a later pitch.
  const detail = current(ctx).source.teamstation
  const selectedEvent = action.advanceEvent ?? action.errorEvent
  const reserved =
    selectedEvent == null
      ? undefined
      : detail.chainErrors?.find(
          group =>
            group.runners.includes(action.runner) &&
            group.reason === action.reason &&
            group.error === action.error &&
            selectedEvent === group.event
        )
  if (reserved?.event != null) {
    // A stored reservation names an event of this play, never another key.
    const event = Number.isInteger(reserved.event)
      ? current(ctx).playEvents.at(reserved.event)
      : undefined
    if (reserved.event < 0 || event == null)
      refuse('illegal', 'Choose a reserved advance for this runner')
    joining = reserved.event
    if (event.details.runnerEntry == null) {
      // The first advancing runner owns the reserved event and any error credit.
      const { errorEvent, ...charge } = action
      action = charge
      event.player = playerRef(state, action.runner)
      event.details.runnerEntry = current(ctx).runners.length
    }
    reserved.runners = reserved.runners.filter(id => id !== action.runner)
    detail.chainErrors = detail.chainErrors!.filter(
      group => group.runners.length > 0
    )
    if (detail.chainErrors.length === 0) delete detail.chainErrors
  } else if (action.advanceEvent != null) {
    refuse('illegal', 'Choose a reserved advance for this runner')
  } else if (action.errorEvent != null) {
    if (
      !Number.isInteger(action.errorEvent) ||
      action.errorEvent < 0 ||
      action.errorEvent !==
        previousRunnerError(
          state,
          action.reason,
          action.error,
          action.errorEvent
        )
    )
      refuse('illegal', 'That error is no longer available for this advance')
    joining = action.errorEvent
  }
  const pending = state.pending
  const to = destinationBase(action.to)
  let relayCall: OutCall['relayCall']
  if (pending?.answeredChoice != null) {
    const calls = pending.answeredChoice.calls
    const index = calls.findLastIndex(call => call.runner === action.runner)
    if (index >= 0) {
      const call = calls[index]
      if (
        action.fieldingRoute != null &&
        action.out === true &&
        call.putout != null &&
        call.to === to &&
        call.replaced !== true
      ) {
        relayCall = { index, outsBefore: call.outsBefore }
        // Later confirmations now have this putout in their recorded out count.
        for (const later of calls.slice(index + 1))
          if (later.outsBefore != null) later.outsBefore++
      }
      // Keep the relay boundary for the next putout until its runner is scored.
      call.replaced = true
      if (calls.every(call => call.replaced === true))
        delete pending.answeredChoice
    }
  }
  if (action.reason === 'Back' && returnHitAdvance(ctx, action, to)) return
  let where = locate(ctx, action.runner)
  if (where < 0) refuse('unknownPlayer', 'That runner is not on the play')
  const decision = nextDecision(state)
  if (decision === 'errorAttribution')
    refuse('notNow', 'Charge the error first')
  if (action.fieldingRoute != null) saveChoiceRoute(ctx, action.fieldingRoute)
  // A separate advance comes after every saved call. File an earlier third out
  // before accepting a new destination, even if the batter is still undecided.
  if (
    action.out !== true &&
    action.fieldingRoute == null &&
    pending?.answeredChoice != null &&
    line(ctx).outs + pendingPutouts(pending.answeredChoice.calls) >= 3
  ) {
    fileChoiceMovements(ctx)
    settle(ctx)
    return
  }
  // Choice calls may describe a home crossing after the third out. The
  // defensive sequence still belongs to this play, but the half has ended.
  if (
    pending?.outcome === "Fielder's Choice" &&
    line(ctx).outs >= 3 &&
    action.out !== true &&
    to === 4
  )
    return
  // Nothing moves on after the third out: the half ended with it. A stored
  // record replays as it was saved, and a fielder's choice's calls describe
  // one defensive sequence rather than its order.
  if (
    !ctx.replay &&
    pending?.outcome !== "Fielder's Choice" &&
    line(ctx).outs >= 3 &&
    action.out !== true &&
    to > where
  )
    refuse(
      'illegal',
      `The third out ended the half: ${state.gameData.players[action.runner]?.fullName ?? 'the runner'} cannot ${to === 4 ? 'score' : 'advance'}`
    )
  // A late relay may repeat a Safe call without advancing that runner again.
  if (
    action.out !== true &&
    action.fieldingRoute != null &&
    pending?.outcome === "Fielder's Choice" &&
    where > 0 &&
    where < 4 &&
    where === to &&
    pending.movements.some(
      move => move.playerId === action.runner && move.decision === 'safe'
    )
  )
    return
  // The batter of a dropped third strike already stands on first, still
  // waiting for his call there: he runs from the plate.
  const droppedBatter =
    pending?.outcome === 'Dropped Third Strike' &&
    pending.movements.some(
      move =>
        move.playerId === action.runner &&
        move.from === 0 &&
        move.decision === 'pending'
    )
  if (droppedBatter) where = 0
  if (where === 4) {
    homeMovement(ctx, action, to, relayCall)
    return
  }
  // Hit-offer retreat / re-take is allowed even while a lead runner waits on
  // home — the trailer on third can still be sent back to second (and forward
  // again). Occupancy still applies on retreat: the start base must be free.
  if (to < where && undoesHitOffer(state, action.runner, where, to)) {
    const occupied = runnerDecisionError(state, {
      playerId: action.runner,
      from: where,
      to
    })
    if (occupied != null) refuse('illegal', occupied)
    undoHitOffer(ctx, action.runner, where, to)
    return
  }
  const retakingOffer = completesHitOffer(state, action.runner, where, to)
  if (
    decision === 'homeDecision' &&
    !retakingOffer &&
    !(pending?.outcome === "Fielder's Choice" && action.out === true)
  )
    refuse('notNow', 'Decide the runner headed home first')
  if (where === 0) {
    const batterTurn =
      decision === 'batterOut' ||
      (decision === 'resolveBatter' &&
        pending?.movements.some(move => move.playerId === action.runner) ===
          true)
    if (!batterTurn) refuse('notNow', 'The batter is not running')
  } else if (to < where) {
    refuse('illegal', 'A runner cannot go back')
  }
  if (decision === 'batterOut' && action.out !== true && !retakingOffer)
    refuse('notNow', 'Say who put the batter out')
  if (action.out === true) {
    // Put out on the base a ground out sent him to, he is out going there
    // from his own base: the advance he never made leaves the play.
    const offer =
      to === where ? groundOfferAt(state, action.runner, where) : undefined
    if (offer != null) {
      const start = offer.start ?? offer.from
      removeAdvanceRow(current(ctx), action.runner, start, where)
      where = start
    }
    finishOut(ctx, {
      runner: action.runner,
      from: where,
      to,
      reason:
        action.reason ??
        (decision === 'batterOut' || droppedBatter ? pending!.outcome : 'Out'),
      fielders: action.fielders ?? [],
      locations: action.locations,
      runnerLocation: action.runnerLocation,
      betweenPitches: action.betweenPitches,
      relayCall
    })
    if (pending == null) finishBetween(ctx, action.reason ?? 'Out', where, to)
    settle(ctx)
    return
  }
  const error = runnerDecisionError(
    state,
    { playerId: action.runner, from: where, to },
    action.legacyDroppedThirdStrike
  )
  if (error != null) refuse('illegal', error)
  // Older choice actions carried the complete relay on the Safe batter.
  if (
    action.fieldingRoute == null &&
    pending?.outcome === "Fielder's Choice" &&
    where === 0 &&
    action.fielders != null
  ) {
    if (action.locations?.length !== action.fielders.length)
      refuse('illegal', 'Choose the fielders and their locations')
    saveChoiceRoute(
      ctx,
      action.fielders.map((id, index) => ({
        id,
        point: action.locations![index]
      }))
    )
  }
  commitSafe(ctx, action, where, to, joining)
}

/** An explicit correction edits the hit's movement, without an action event. */
function returnHitAdvance(
  ctx: Ctx,
  action: RunnerMovementAction,
  to: number
): boolean {
  const pending = ctx.state.pending
  if (pending == null || HIT_BASES[pending.outcome] == null) return false
  if (
    pending.outcome === 'Home Run' &&
    current(ctx).matchup.batter.id !== action.runner
  )
    refuse('illegal', 'A home run awards every preceding runner home')
  const move = pending.movements.find(item => item.playerId === action.runner)
  if (
    move == null ||
    move.force ||
    move.decision !== 'safe' ||
    action.out === true ||
    to < 1 ||
    to !== move.to - 1 ||
    to < (move.start ?? move.from) ||
    baseIds(ctx.state)[to - 1] != null
  )
    return false
  // A runner already called safe from third to home is not sent back one base.
  if (move.start === 3 && move.to === 4) return false
  const play = current(ctx)
  const row = [...play.runners]
    .reverse()
    .find(
      item =>
        item.details.runner.id === action.runner &&
        !item.movement.isOut &&
        item.movement.end === move.to &&
        item.details.byAction !== true
    )
  if (row?.movement.start == null || row.movement.start > to) return false
  const from = move.to
  const source = [...(play.source.teamstation.runnerActions ?? [])]
    .reverse()
    .find(
      item =>
        item.runner.id === action.runner &&
        item.origin === row.movement.start &&
        item.destination === from &&
        !item.isOut
    )
  if (row.movement.runScored === true) {
    line(ctx).teams[battingSide(ctx.state)].runs--
    ctx.out.push({ type: 'runsTakenBack', runs: 1 })
  }
  if (row.movement.start === to) removeAdvanceRow(play, action.runner, to, from)
  else {
    row.movement.end = to
    row.movement.runScored = false
    row.details.rbi = false
    row.details.earned = false
    row.details.teamUnearned = false
    if (source != null) {
      source.destination = to
      source.runScored = false
    }
  }
  // Returning the hit itself also corrects the batter's extra-base credit.
  if (row.movement.start === 0 && play.matchup.batter.id === action.runner) {
    const old = pending.outcome
    const outcome = (['Single', 'Double', 'Triple'] as const)[to - 1]
    pending.outcome = outcome
    play.result.event = outcome
    play.result.eventType = (['single', 'double', 'triple'] as const)[to - 1]
    play.result.description = outcome
    play.source.teamstation.outcome = outcome
    delete play.source.teamstation.homeRunKind
    delete play.source.teamstation.landingHeight
    for (const item of play.runners)
      if (item.details.movementReason === old)
        item.details.movementReason = outcome
    for (const item of play.source.teamstation.runnerActions ?? [])
      if (item.reason === old) item.reason = outcome
  }
  move.to = to
  move.resolved = true
  move.automaticHome = false
  setBase(ctx, action.runner, to)
  countRbi(play)
  // Taking back the run that reached the run limit takes back the outs it
  // added, and the runners still headed home are asked about again.
  const detail = play.source.teamstation
  if (
    detail.halfEndedBy === 'runLimit' &&
    detail.outsAdded != null &&
    !runLimitReached(ctx.state)
  ) {
    line(ctx).outs -= detail.outsAdded
    play.count.outs = line(ctx).outs
    delete detail.halfEndedBy
    delete detail.outsAdded
    rebuildQueue(ctx)
  }
  ctx.out.push({ type: 'runnerReturned', runner: action.runner, from, to })
  return true
}

function commitSafe(
  ctx: Ctx,
  action: RunnerMovementAction,
  from: number,
  to: number,
  joining?: number
): void {
  const pending = ctx.state.pending
  const movement: Movement = {
    playerId: action.runner,
    from,
    to,
    force: false,
    decision: 'safe',
    resolved: true
  }
  if (pending != null && choiceOpen(ctx.state)) {
    const old = pending.movements.find(move => move.playerId === action.runner)
    if (old == null) refuse('notNow', 'That runner is not part of the choice')
    movement.force =
      to === from + 1 &&
      (from === 0 ||
        (pending.outcome === "Fielder's Choice"
          ? forcedFrom(ctx.state, from)
          : pending.originalBases.slice(0, from).every(id => id != null))) &&
      pending.movements.some(move => move.from === 0 && move.decision !== 'out')
    Object.assign(old, movement)
    if (pending.outcome === 'Dropped Third Strike') {
      // Strike three the catcher dropped, and the batter reached on a passed
      // ball or an error: he would have been out.
      if (
        from === 0 &&
        action.reason != null &&
        REACHED_ON_ERROR_REASONS.has(action.reason)
      )
        batterReachedOnError(ctx)
      // Forced advances and the provisional batter are already on the field.
      // A safe call updates that placement immediately, including a run home.
      if (action.legacyDroppedThirdStrike !== true) {
        ctx.liveScoring = true
        if (locate(ctx, action.runner) !== to) {
          setBase(ctx, action.runner, to)
          if (to === 4) scoreRun(ctx, action.runner, false)
          moved(ctx, movement)
        }
      }
      // A run scored while the batter is undecided waits for his call: an out
      // at first that is the third out takes it back (a force), as in any
      // order of the calls.
      recordRunner(ctx, movement, {
        reason: pending.outcome,
        holdRunLimit: choiceOpen(ctx.state)
      })
      if (action.legacyDroppedThirdStrike !== true) {
        if (!choiceOpen(ctx.state)) settleRunLimit(ctx)
        return
      }
    }
    let required = 0
    for (const other of [...pending.movements]
      .filter(move => move.decision !== 'out')
      .sort((a, b) => a.from - b.from)) {
      if (other.to < required) other.decision = 'pending'
      required = Math.min(4, Math.max(required, other.to) + 1)
    }
    settle(ctx)
    return
  }
  if (pending != null && from === to)
    refuse('illegal', 'The runner is already there')
  // Between pitches, a runner who stays where he is was safe on a pickoff;
  // nothing else leaves him on his base.
  if (
    from === to &&
    (action.reason ?? 'Safe from Pickoff') !== 'Safe from Pickoff'
  )
    refuse('illegal', `That runner is already on ${DESTINATIONS[to]}`)
  const hitOffer = completesHitOffer(ctx.state, action.runner, from, to)
  const reason =
    action.reason ??
    (hitOffer && pending?.outcome != null
      ? pending.outcome
      : pending == null && from === to
        ? 'Safe from Pickoff'
        : 'Advance')
  // Several runners advanced on the same missed pitch are one WP/PB event.
  if (
    joining == null &&
    ['Wild Pitch', 'Passed Ball'].includes(reason) &&
    hasEligiblePitch(ctx.state, action.pitchReference, action.runner)
  ) {
    const play = current(ctx)
    const ref = action.pitchReference ?? ctx.state.recentPitch!
    const index =
      play.source.teamstation.runnerActions?.findIndex(
        record =>
          record.reason === reason &&
          record.pitchReference?.atBatIndex === ref.atBatIndex &&
          record.pitchReference.index === ref.index
      ) ?? -1
    if (index >= 0) joining = play.runners[index].details.playIndex
  }
  setBase(ctx, action.runner, to)
  const byAction =
    joining != null ||
    action.pitchReference != null ||
    pending == null ||
    action.betweenPitches === true
  // Ball four has already credited any run it forced home.
  const rbi =
    to === 4 &&
    !byAction &&
    pending?.outcome !== 'Walk' &&
    earnsRbi(pending?.outcome, reason)
  if (to === 4 && from !== 4) scoreRun(ctx, action.runner, rbi)
  const old = pending?.movements.find(move => move.playerId === action.runner)
  if (old != null) {
    const start = old.start ?? old.from
    const offeredTo = old.offeredTo
    Object.assign(old, movement)
    old.start = start
    if (offeredTo != null) old.offeredTo = offeredTo
    // Re-taking the auto-advance must stay unresolved so homeBackProposal can
    // still send the trailer back when the lead is waved home → third.
    if (hitOffer) old.resolved = false
  } else pending?.movements.push(movement)
  // A failed pickoff records the throw, without any putout or assist credit.
  const locations = action.locations
  const route =
    from === to &&
    reason === 'Safe from Pickoff' &&
    locations != null &&
    locations.length === action.fielders?.length
      ? action.fielders.map((id, i) => ({
          id,
          point: locations[i]
        }))
      : undefined
  const stands = recordRunner(ctx, movement, {
    reason,
    rbi,
    credits:
      action.error == null || action.errorEvent != null
        ? undefined
        : [
            errorCredit(
              ctx.state,
              action.error,
              reason === 'Throwing Error' ? 'throwing' : 'fielding'
            )
          ],
    playIndex: joining,
    pitchReference: action.pitchReference,
    byAction,
    route,
    thrower: route?.[0]?.point,
    defender: route?.at(-1)?.point
  })
  // The team's error goes with the fielder's credit on the row, so a run
  // taken back past the run limit charges neither.
  if (stands && action.error != null && action.errorEvent == null)
    line(ctx).teams[fieldingSide(ctx.state)].errors++
  // A hit-offer advance belongs on the in-play pitch, not a new action event,
  // and a run taken back past the run limit has no row for one to name.
  if (stands && joining == null && !hitOffer)
    actionEvent(ctx, action.runner, reason, action.pitchReference)
  moved(ctx, movement)
  settle(ctx)
}

/**
 * Returns an unforced runner who took his hit offer back to the start base and
 * drops the advance row so the stored play matches "never advanced".
 */
function undoHitOffer(
  ctx: Ctx,
  runnerId: number,
  from: number,
  to: number
): void {
  const pending = ctx.state.pending
  if (pending == null) refuse('notNow', 'Finish the current play first')
  const move = pending.movements.find(m => m.playerId === runnerId)
  if (move?.offeredTo == null) refuse('illegal', 'A runner cannot go back')
  const start = move.start ?? to
  const play = current(ctx)
  removeAdvanceRow(play, runnerId, start, from)
  for (const key of BASE_KEYS) line(ctx).offense[key] = null
  move.to = to
  move.from = start
  move.decision = 'safe'
  move.resolved = true
  for (const other of pending.movements) {
    if (other.decision === 'out') continue
    if (other.to > 0 && other.to < 4) setBase(ctx, other.playerId, other.to)
  }
  ctx.out.push({ type: 'runnerReturned', runner: runnerId, from, to })
  settle(ctx)
}

function removeAdvanceRow(
  play: GamePlay,
  runnerId: number,
  start: number,
  end: number
): void {
  for (let i = play.runners.length - 1; i >= 0; i--) {
    const row = play.runners[i]
    if (
      row.details.runner.id === runnerId &&
      !row.movement.isOut &&
      row.movement.end === end &&
      row.movement.start === start
    ) {
      play.runners.splice(i, 1)
      const actions = play.source.teamstation.runnerActions
      if (actions != null) {
        for (let j = actions.length - 1; j >= 0; j--) {
          if (
            actions[j].runner.id === runnerId &&
            actions[j].destination === end &&
            actions[j].origin === start
          ) {
            actions.splice(j, 1)
            break
          }
        }
      }
      break
    }
  }
  countRbi(play)
}

/** The lead runner headed home: safe, out, or sent back to third. */
function homeMovement(
  ctx: Ctx,
  action: RunnerMovementAction,
  to: number,
  relayCall?: OutCall['relayCall']
): void {
  const state = ctx.state
  const pending = state.pending!
  // Choice calls carry their own play order, including a tag out or a Safe
  // crossing before another arrival. Other outcomes still resolve the lead.
  if (
    state.homeQueue[0] !== action.runner &&
    !(pending.outcome === "Fielder's Choice" && to === 4)
  )
    refuse('notNow', 'Decide the lead runner headed home first')
  const movement = pending.movements.find(
    move => move.playerId === action.runner
  )!
  if (action.out === true) {
    finishOut(ctx, {
      runner: action.runner,
      from: movement.from,
      to: 4,
      reason: action.reason ?? 'Out at home',
      fielders: action.fielders ?? [],
      locations: action.locations,
      runnerLocation: action.runnerLocation,
      betweenPitches: action.betweenPitches,
      relayCall
    })
    settle(ctx)
    return
  }
  if (to === 4) {
    movement.decision = 'safe'
    movement.resolved = true
    const reason = action.reason ?? 'Safe at home'
    const rbi = earnsRbi(pending.outcome, reason)
    scoreRun(ctx, action.runner, rbi)
    recordRunner(ctx, movement, { reason, rbi })
    state.homeQueue = state.homeQueue.filter(id => id !== action.runner)
    settle(ctx)
    return
  }
  const proposal = homeBackProposal(state)
  if (proposal == null || to !== 3)
    refuse('illegal', 'The runners behind him cannot give ground')
  const before = pending.movements
  pending.movements = proposal
  for (const key of BASE_KEYS) line(ctx).offense[key] = null
  rebuildQueue(ctx)
  for (const move of proposal)
    if (move.decision !== 'out' && move.to < 4) {
      setBase(ctx, move.playerId, move.to)
      const old = before.find(item => item.playerId === move.playerId)!
      if (old.to !== move.to) {
        // A return to the starting base is no advance in the saved play.
        if (move.from !== move.to) recordRunner(ctx, move, { reason: 'Back' })
        else removeAdvanceRow(current(ctx), move.playerId, move.from, old.to)
        ctx.out.push({
          type: 'runnerReturned',
          runner: move.playerId,
          from: old.to,
          to: move.to
        })
      }
    }
  settle(ctx)
}

function baseRunning(ctx: Ctx, action: BaseRunningAction): void {
  if (ctx.state.pending != null)
    refuse('notNow', 'Finish the current play first')
  const from = baseIds(ctx.state).indexOf(action.runner) + 1
  if (from === 0) refuse('unknownPlayer', 'That runner is not on base')
  const next = Math.min(4, from + 1)
  const target = action.to == null ? next : destinationBase(action.to)
  // A steal, or a runner let go, is to a base ahead of him.
  if (
    target === from &&
    action.kind !== 'pickoff' &&
    action.kind !== 'pickoff_safe'
  )
    refuse('illegal', `That runner is already on ${DESTINATIONS[from]}`)
  const move = (
    to: number,
    out: boolean,
    reason: RunnerMovementAction['reason']
  ): void => {
    runnerMovement(ctx, {
      type: 'runnerMovement',
      runner: action.runner,
      to: (['batter', '1B', '2B', '3B', 'home'] as const)[to],
      out,
      reason,
      fielders: action.fielders
    })
  }
  if (action.kind === 'steal') move(target, false, 'Steal')
  else if (action.kind === 'caught_stealing')
    move(target, true, 'Caught Stealing')
  else if (action.kind === 'pickoff') move(from, true, 'Picked Off')
  else if (action.kind === 'pickoff_safe')
    move(from, false, 'Safe from Pickoff')
  else move(target, false, 'Defensive Indifference')
}

function batteryEvent(ctx: Ctx, action: BatteryEventAction): void {
  if (ctx.state.pending != null)
    refuse('notNow', 'Finish the current play first')
  const label = BATTERY_LABELS[action.kind]
  // Whatever the rules turn off, a posted play the game allows applies.
  const why = playEligibility(ctx.state, label)
  if (why != null) refuse('illegal', why)
  if (action.kind === 'illegal_pitch') {
    illegalPitch(ctx)
    return
  }
  if (action.kind !== 'balk') {
    const advances = action.advances ?? []
    if (advances.length === 0) refuse('malformed', 'Say where each runner went')
    const lead = [...advances].sort(
      (a, b) =>
        baseIds(ctx.state).indexOf(b.runner) -
        baseIds(ctx.state).indexOf(a.runner)
    )
    // One pitch the catcher did not hold is one event, however many runners
    // it moved: the lead runner writes or reuses it, and the rest join that
    // actual event, which may have been recorded by an earlier runner drag.
    let event: number | undefined
    for (const advance of lead) {
      // A run that reached the run limit, or one past it taken back, ended
      // the half: the runners behind it stand where they were.
      if (line(ctx).outs >= 3) break
      runnerMovement(
        ctx,
        {
          type: 'runnerMovement',
          runner: advance.runner,
          to: advance.to,
          reason: action.kind === 'wild_pitch' ? 'Wild Pitch' : 'Passed Ball'
        },
        event
      )
      event = current(ctx).runners.at(-1)?.details.playIndex
    }
    return
  }
  ctx.state.recentPitch = null
  playAction(ctx, 'balk', 'Balk')
  const pending = newResolution(ctx, 'Balk', {
    automaticAward: true,
    sameAppearance: true
  })
  ctx.state.pending = pending
  everyRunnerUp(ctx, pending)
  applyAwardMovements(ctx, 'Balk')
}

/** Every runner on base one base up, as a balk or an illegal pitch sends him. */
function everyRunnerUp(ctx: Ctx, pending: Resolution): void {
  baseIds(ctx.state).forEach((id, index) => {
    if (id != null)
      pending.movements.push({
        playerId: id,
        from: index + 1,
        to: index + 2,
        force: true,
        decision: 'safe',
        automaticHome: index === 2
      })
  })
}

const BATTERY_LABELS = {
  wild_pitch: 'Wild Pitch',
  passed_ball: 'Passed Ball',
  balk: 'Balk',
  illegal_pitch: 'Illegal Pitch'
} as const

/**
 * The pitcher's illegal pitch, with or without runners: where the penalty
 * moves them, each runner takes a base, as on a balk, and the award closes;
 * then the ball counts, and may walk the batter. The engine sees no swing,
 * so a ball unless swung at is a ball, and until the manager's choice is
 * asked a manager's choice moves the runners.
 */
function illegalPitch(ctx: Ctx): void {
  ctx.state.recentPitch = null
  playAction(ctx, 'illegal_pitch', 'Illegal Pitch')
  const held = current(ctx)
  const penalty = rulesOf(ctx.state).rules.illegalPitchPenalty
  if (
    (penalty === 'ballAndAdvance' || penalty === 'managerChoice') &&
    baseIds(ctx.state).some(id => id != null)
  ) {
    const pending = newResolution(ctx, 'Illegal Pitch', {
      automaticAward: true,
      sameAppearance: true
    })
    ctx.state.pending = pending
    everyRunnerUp(ctx, pending)
    applyAwardMovements(ctx, 'Illegal Pitch')
    // The fielding side's pitcher, read before the award can end the half.
    const counts =
      ctx.state.liveData.boxscore.teams[fieldingSide(ctx.state)].pitchCounts
    const pitcher = held.matchup.pitcher.id
    // The award is closed before the ball, which needs no play open.
    settle(ctx)
    // Its run reached the run limit and ended the half: the pitch counts,
    // and no ball follows.
    if (held.about.isComplete) {
      // The self-pitch stand-in has no pitch count.
      if (pitcher !== SELF_PITCH_ID)
        counts[pitcher] = (counts[pitcher] ?? 0) + 1
      return
    }
  }
  pitch(ctx, { type: 'pitch', call: 'B' })
}

/** The runner a pinch runner runs for: the side at bat's man on the base. */
function pinchedFor(ctx: Ctx, action: LineupAction): number {
  if (action.base == null || action.player == null)
    refuse('malformed', 'Say who runs, and for the runner on which base')
  const runner = baseIds(ctx.state)[destinationBase(action.base) - 1]
  if (runner == null) refuse('illegal', `Nobody is on ${action.base}`)
  if (action.side !== battingSide(ctx.state))
    refuse('illegal', 'A pinch runner runs for the side at bat')
  return runner
}

/**
 * A pinch runner who leaves the batting order as it is: he takes the base,
 * and the charges, of the man he runs for, who keeps his place in the order
 * and on the field. The play writes it as `ts_courtesy_runner`, not as a
 * substitution, so nothing reads him as having taken that man's place.
 */
function courtesyRunner(ctx: Ctx, action: LineupAction): void {
  const state = ctx.state
  const play = current(ctx)
  const incoming = action.player
  if (action.base == null || incoming == null)
    refuse('malformed', 'Say who runs, and for the runner on which base')
  const side = battingSide(state)
  if (action.side !== side)
    refuse('illegal', 'A pinch runner runs for the side at bat')
  const bases = baseIds(state)
  const index = destinationBase(action.base) - 1
  const runner = bases[index]
  if (runner == null) refuse('illegal', `Nobody is on ${action.base}`)
  const player = state.gameData.players[incoming]
  if (player?.teamId !== state.gameData.teams[side].id)
    refuse('unknownPlayer', `Player ${incoming} is not on the side at bat`)
  if (bases.includes(incoming) || incoming === play.matchup.batter.id)
    refuse('illegal', `${player.fullName} is already batting or on base`)
  const team = state.liveData.boxscore.teams[side]
  if (!team.players.includes(incoming)) team.players.push(incoming)
  // He takes the charges of the man he runs for (9.16).
  replaceRunner(ctx, runner, incoming)
  const replaced = playerRef(state, runner)
  line(ctx).offense[BASE_KEYS[index]] = playerRef(state, incoming)
  play.source.teamstation.lineupChanged = true
  play.playEvents.push({
    index: play.playEvents.length,
    isPitch: false,
    type: 'action',
    details: {
      description: courtesyRunnerSaid(
        saidNames(id => state.gameData.players[id]?.fullName),
        incoming,
        runner
      ),
      code: 'ts_courtesy_runner'
    },
    isSubstitution: false,
    replacedPlayer: replaced,
    count: count(ctx),
    player: playerRef(state, incoming)
  })
  ctx.out.push({
    type: 'batterChanged',
    batter: line(ctx).offense.batter?.id ?? null
  })
}

function lineup(ctx: Ctx, action: LineupAction): void {
  const state = ctx.state
  const index =
    state.liveData.plays.currentPlay?.about.atBatIndex ??
    state.liveData.plays.allPlays.length
  if (
    action.effectiveAtBat != null &&
    (action.effectiveAtBat > index || state.pending != null)
  ) {
    ;(state.deferredLineups ??= []).push({
      ...action,
      effectiveAtBat: Math.max(
        action.effectiveAtBat,
        index + (state.pending == null ? 0 : 1)
      )
    })
    return
  }
  if (state.pending != null) refuse('notNow', 'Finish the current play first')
  if (action.kind === 'runner') {
    courtesyRunner(ctx, action)
    return
  }
  if (action.kind === 'batterSide') {
    const side = action.batSide
    const play = state.liveData.plays.currentPlay
    if (side == null || play == null || !canSwitchBatter(state))
      refuse(
        'notNow',
        'The batter can change sides only before the first pitch'
      )
    play.matchup.batSide.code = side
    play.source.teamstation.lineupChanged = true
    return
  }
  let setup = action.setup ?? setupOf(state)
  if (action.setup != null && action.effectiveSides != null) {
    setup = setupOf(state)
    for (const side of action.effectiveSides) {
      setup.sides[side] = copyState(action.setup.sides[side])
      for (const id of setup.sides[side].players) {
        setup.players[id] = copyState(action.setup.players[id])
        if (!setup.tagOrder.includes(id)) setup.tagOrder.push(id)
      }
    }
  }
  // A posted setup fields only the game's positions.
  setup = {
    ...setup,
    sides: defensesWithin(setup.sides, positionsFor(rulesOf(state).rules))
  }
  // Who took whose place in the order: a substitute bats when his man was due.
  const replaced: Record<number, number> = {}
  if (
    action.setup != null &&
    action.kind === 'roster' &&
    action.replaces != null
  ) {
    const side = battingSide(state)
    const before = state.liveData.boxscore.teams[side]
    const after = setup.sides[side].battingOrder
    const slot = before.battingIndex
    if (
      action.player == null ||
      before.battingOrder[slot] !== action.replaces ||
      after[slot] !== action.player ||
      before.battingOrder.length !== after.length ||
      !after.every(
        (id, index) => index === slot || id === before.battingOrder[index]
      )
    )
      refuse(
        'illegal',
        'The pinch hitter must replace the selected batting slot'
      )
    replaced[action.replaces] = action.player
  }
  if (action.setup == null) {
    const sideName = action.side
    // A visible throw, not refuse(), so static analysis sees the side is away
    // or home before setup.sides is indexed with it.
    if (sideName !== 'away' && sideName !== 'home')
      throw new Refused({ code: 'malformed', message: 'Say which team' })
    const team = setup.sides[sideName]
    if (action.kind === 'battingOrder') {
      if (action.order == null) refuse('malformed', 'Give the whole order')
      team.battingOrder = [...action.order]
    } else if (action.kind === 'vacate') {
      const slot =
        action.player == null ? -1 : team.battingOrder.indexOf(action.player)
      if (slot < 0) refuse('illegal', 'Say which batter leaves the order')
      team.battingOrder[slot] = EMPTY_SPOT
      for (const [position, id] of Object.entries(team.defense))
        if (id === action.player)
          team.defense[position as keyof typeof team.defense] = null
    } else if (action.kind === 'addPlayer') {
      if (action.player == null)
        refuse('malformed', 'Create the player before adding him to the game')
      const existing = setup.players[action.player]
      if (existing == null)
        addPlayer(
          {
            gameData: { teams: state.gameData.teams, players: setup.players },
            liveData: { boxscore: { teams: setup.sides } },
            meta: { tagOrder: setup.tagOrder }
          },
          sideName,
          action.player,
          action.name ?? 'New Player',
          action.jersey ?? ''
        )
      else {
        // A merged guest can resolve to someone already in this game.
        // Keep that person's profile and activate them on their own side.
        if (existing.teamId !== state.gameData.teams[sideName].id)
          refuse('illegal', 'Player belongs to the other team')
        if (!team.players.includes(action.player))
          team.players.push(action.player)
      }
      // A late arrival takes the first spot left empty.
      const empty = team.battingOrder.findIndex(isEmptySpot)
      if (empty >= 0 && !team.battingOrder.includes(action.player))
        team.battingOrder[empty] = action.player
    } else if (action.kind === 'position') {
      if (action.position == null || action.player == null)
        refuse('malformed', 'Give a position and a player')
      // The self-pitch stand-in pitches only, and only where the rules do
      // not fold like Baseball; elsewhere it is no member of the team.
      if (
        action.player === SELF_PITCH_ID &&
        (action.position !== 'P' || foldsLikeBaseball(rulesOf(state)))
      )
        refuse(
          'illegal',
          `${state.gameData.teams[sideName].name} has an invalid or duplicate defender.`
        )
      for (const [position, id] of Object.entries(team.defense))
        if (id === action.player)
          team.defense[position as keyof typeof team.defense] = null
      team.defense[action.position] = action.player
    } else if (action.kind === 'substitute' || action.kind === 'pinchRunner') {
      const incoming = action.player
      const leaving =
        action.kind === 'substitute' ? action.replaces : pinchedFor(ctx, action)
      if (incoming == null || leaving == null)
        refuse('malformed', 'Say who comes in and who leaves')
      if (!team.players.includes(incoming)) team.players.push(incoming)
      team.battingOrder = team.battingOrder.map(id =>
        id === leaving ? incoming : id
      )
      for (const [position, id] of Object.entries(team.defense))
        if (id === leaving)
          team.defense[position as keyof typeof team.defense] = incoming
      replaced[leaving] = incoming
    } else refuse('malformed', 'A roster change carries its setup')
  }
  const recordReplacement =
    recordsOverrideReplacement(state) ||
    (action.setup != null &&
      action.kind === 'roster' &&
      action.replaces != null)
  const applied = applyRoster(
    state,
    setup,
    action.nextBatter,
    replaced,
    ctx.replay,
    action.keepSlot === true,
    recordReplacement,
    action.effectiveAtBat != null
  )
  if (applied.state == null)
    refuse('illegal', applied.error ?? 'Invalid lineup')
  ctx.state = applied.state
  if (
    action.setup != null &&
    action.kind === 'roster' &&
    action.replaces != null
  )
    ctx.state.overrideLineupSetup = true
  // A pinch runner takes the charges of the man he runs for (9.16).
  const was = baseIds(state)
  baseIds(ctx.state).forEach((id, index) => {
    const runner = was[index]
    if (id == null || runner == null || id === runner) return
    replaceRunner(ctx, runner, id)
  })
  const play = ctx.state.liveData.plays.currentPlay
  if (play != null || recordReplacement) {
    if (play != null) play.source.teamstation.lineupChanged = true
    for (const change of lineupChanges(
      state,
      ctx.state,
      applied.takers,
      recordReplacement
    )) {
      // Later changes for a waiting team/role must not overtake its queue.
      const waiting =
        ctx.state.pendingLineupEvents?.some(
          event =>
            ctx.state.gameData.players[event.player.id]?.teamId ===
              ctx.state.gameData.players[change.player.id].teamId &&
            isDefensiveLineupEvent(event.details.code) ===
              isDefensiveLineupEvent(change.eventType)
        ) === true
      const events =
        play != null && !waiting
          ? play.playEvents
          : (ctx.state.pendingLineupEvents ??= [])
      events.push(
        withoutUndefined({
          index: events.length,
          isPitch: false,
          type: 'action',
          details: {
            description: change.description,
            code: change.eventType,
            fromPosition: change.fromPosition
          },
          isSubstitution: true,
          position: change.position,
          battingOrder: change.battingOrder,
          replacedPlayer: change.replacedPlayer,
          moved: change.moved,
          count: count(ctx),
          player: change.player
        })
      )
    }
  }
  for (const side of ['away', 'home'] as const)
    if (ctx.state.liveData.boxscore.teams[side].defense.P != null)
      delete ctx.state.overridePitchers?.[side]
  ctx.out.push({
    type: 'batterChanged',
    batter: ctx.state.liveData.linescore.offense.batter?.id ?? null
  })
}

function gameFlow(ctx: Ctx, action: GameFlowAction): void {
  const state = ctx.state
  if (action.kind === 'closePlay') {
    if (nextDecision(state) !== 'close')
      refuse('notNow', 'The play is not decided yet')
    closePlay(ctx)
    return
  }
  if (action.kind === 'endGame') {
    // A decided play has already closed through closesFirst. Only the
    // remaining appearance can need an interrupted or partial entry.
    const play = state.liveData.plays.currentPlay
    // This is the boundary the previous release enforced after closing any
    // decided play. Its reader cannot reproduce an ending beyond it.
    if (
      state.pending != null ||
      (play != null &&
        (play.playEvents.some(event => event.isSubstitution !== true) ||
          play.runners.length > 0 ||
          play.source.teamstation.lineupChanged === true))
    )
      ctx.liveScoring = true
    const filing = endGameFiling(state)
    if (filing.kind === 'partial') filePartialResult(ctx)
    else if (filing.kind === 'begun') closeInterruptedAtBat(ctx)
    else if (filing.kind === 'batted') omitBattedBall(ctx)
    else takeBackAutomaticOuts(ctx)
    state.liveData.plays.currentPlay = null
    state.pending = null
    state.homeQueue = []
    state.recentPitch = null
    delete state.beforeRunning
    state.final = true
    ctx.out.push({ type: 'gameEnded' })
    return
  }
  if (state.pending != null) refuse('notNow', 'Finish the current play first')
  if (action.kind === 'endHalf') {
    const play = state.liveData.plays.currentPlay
    // A strikeout or a walk would still be pending, and is refused above, so
    // the at-bat in progress never finished the batter's turn: it is saved —
    // the steal, the pickoff, the pitches — and the same batter is due next
    // inning. An older endHalf dropped it, and replays as it was scored.
    if (keepsAtBat(action) && play != null) {
      if (inPlay(play)) refuse('notNow', 'A ball in play needs its result')
      if (atBatUnderWay(play)) closeInterruptedAtBat(ctx)
    }
    nextHalf(ctx)
    return
  }
  if (action.kind === 'dismissRunAhead') {
    const { currentInning: inning, isTopInning: top } = line(ctx)
    state.meta.runAheadDismissed = { inning, top }
    return
  }
  if (action.kind === 'placeRunner') {
    const play = current(ctx)
    const base = action.base == null ? 0 : destinationBase(action.base)
    const runner = action.runner
    // The man the scorer names stands in place of the automatic runner.
    const automatic = untouchedAutomaticRunner(state)
    if (automatic != null) {
      if (runner === automatic && base === 2) return
      if (runner === automatic || base === 2)
        takeBackAutomaticRunner(ctx, automatic)
    }
    const occupied = baseIds(state)
    if (
      base === 0 ||
      runner == null ||
      occupied[base - 1] != null ||
      runner === play.matchup.batter.id ||
      occupied.includes(runner) ||
      !state.liveData.boxscore.teams[battingSide(state)].players.includes(
        runner
      )
    )
      refuse(
        'illegal',
        'Place a batting-team player who is not batting on an empty base'
      )
    placeOnBase(ctx, runner, base)
    if (automatic != null && base === 2) state.automaticRunner = { runner }
    return
  }
  const { currentInning, isTopInning } = line(ctx)
  const inning = action.inning ?? currentInning
  const top = action.top ?? isTopInning
  const sameHalf = inning === currentInning && top === isTopInning
  // Without the mark, left-out bases are empty, as they were before fold 8.
  const bases =
    action.bases ??
    (action.keepBases === true && sameHalf ? baseIds(state) : [])
  const applied = applyOverride(state, {
    inning,
    top,
    awayScore: action.awayScore ?? line(ctx).teams.away.runs,
    homeScore: action.homeScore ?? line(ctx).teams.home.runs,
    balls: action.balls ?? line(ctx).balls,
    strikes: action.strikes ?? line(ctx).strikes,
    outs: action.outs ?? line(ctx).outs,
    batter: action.batter ?? line(ctx).offense.batter?.id ?? null,
    batterIndex: action.batterIndex,
    pitcher:
      action.clearPitcher === true
        ? null
        : (action.pitcher ?? line(ctx).defense.P?.id ?? null),
    bases: [bases[0] ?? null, bases[1] ?? null, bases[2] ?? null]
  })
  // With the batter due on base nobody is up, so an override that names no
  // batter has none: what is missing is the lineup change, not his name.
  if (applied.state == null)
    refuse(
      'illegal',
      state.awaitingBatter != null && action.batter == null
        ? BATTER_DUE_ON_BASE
        : (applied.error ?? 'Invalid game state')
    )
  ctx.state = applied.state
  const before = state.liveData.linescore
  // A half the scorer sets by hand starts with the runners he gives it.
  if (
    before.currentInning !== line(ctx).currentInning ||
    before.isTopInning !== line(ctx).isTopInning
  )
    delete ctx.state.automaticRunner
  const side = battingSide(ctx.state)
  const changedHalf = before.isTopInning !== line(ctx).isTopInning
  const selectedTurn =
    action.batterIndex != null &&
    action.batterIndex !== state.liveData.boxscore.teams[side].battingIndex
  if ((changedHalf && action.clearPitcher === true) || selectedTurn) {
    ctx.state.overrideLineupSetup = true
    if (begun(state)) ctx.state.overridePlayStarted = true
  }
  if (changedHalf && action.clearPitcher === true) {
    const defense = fieldingSide(ctx.state)
    const pitcher = state.liveData.boxscore.teams[defense].defense.P
    if (pitcher != null) (ctx.state.overridePitchers ??= {})[defense] = pitcher
  }
  outsCorrected(ctx.state, {
    inning: before.currentInning,
    top: before.isTopInning,
    outs: before.outs
  })
  // Runners put on base in a new half are charged to its pitcher.
  if (line(ctx).errorlessOuts == null) ctx.charges.clear()
  // Those put on to start an extra half are charged as one placed by hand is.
  for (const runner of placedByOverride(ctx, state))
    ctx.charges.set(runner, placedCharge(ctx.state))
  // The man set on second in place of the untouched automatic runner stands
  // in for him, as one placed by hand does.
  const automatic = untouchedAutomaticRunner(state)
  const second = line(ctx).offense.second?.id
  if (
    automatic != null &&
    ctx.state.automaticRunner != null &&
    second !== automatic
  ) {
    if (second == null || !placedToStart(ctx).includes(second))
      delete ctx.state.automaticRunner
    else ctx.state.automaticRunner = { runner: second }
  }
  rechargePlacedRunners(ctx)
  const saved = ctx.state.beforeRunning
  if (saved != null) {
    saved.bases = chargedBases(ctx)
    if (action.outs != null) saved.outs = action.outs
  }
  ctx.out.push({
    type: 'batterChanged',
    batter: ctx.state.liveData.linescore.offense.batter?.id ?? null
  })
}

/** Why nothing is scored until the lineup says who bats. */
const BATTER_DUE_ON_BASE = 'The batter due is on base: change the lineup first'

const HANDLERS: {
  [K in ScoringAction['type']]: (
    ctx: Ctx,
    action: Extract<ScoringAction, { type: K }>
  ) => void
} = {
  pitch,
  ballInPlay,
  result,
  fieldingPlay,
  runnerMovement,
  baseRunning,
  batteryEvent,
  lineup,
  gameFlow
}

/**
 * Applies one action to the game. `state` is copied first and left as it
 * was, unless `inPlace` is set: then it is changed where it is, which saves
 * the copy when the caller keeps only the result, as a replay does. A refused
 * action may leave an `inPlace` state part changed, so it is not to be used
 * after a refusal.
 */
export function applyAction(
  state: GameState,
  raw: ScoringAction,
  {
    inPlace = false,
    requireCurrentSetup = false,
    acceptedLineup,
    replay = false
  }: {
    inPlace?: boolean
    requireCurrentSetup?: boolean
    /** Transient UI acceptance; undefined leaves partial-order policy to the caller. */
    acceptedLineup?: string | null
    /** Reapply stored actions; newly authored actions must use the default. */
    replay?: boolean
  } = {}
): Applied {
  const cleaned = cleanAction(raw)
  const unchanged = (problem: Problem): Applied => ({
    state,
    transitions: [],
    play: state.liveData.plays.currentPlay,
    problems: [problem]
  })
  if ('problem' in cleaned) return unchanged(cleaned.problem)
  const action = cleaned.action
  // A position the game does not field, wherever the action names one.
  const positions = positionsFor(rulesOf(state).rules)
  const outside = positionsNamed(action).find(
    position => !positions.includes(position)
  )
  if (outside != null)
    return unchanged({
      code: 'malformed',
      message: `${outside} is not a position in this game`
    })
  if (state.final)
    return unchanged({ code: 'gameOver', message: 'The game is over' })
  // New live scoring honors setup limits; stored legacy actions still replay.
  if (
    requireCurrentSetup &&
    action.type === 'gameFlow' &&
    action.kind === 'placeRunner'
  ) {
    const problem = tiebreakerSetupError(state)
    if (problem != null) return unchanged({ code: 'notNow', message: problem })
  }
  // Stored pitches used the newer field whenever it was present. Changing
  // that precedence would shift every subsequent saved event reference.
  // A new writer must put additional error reservations in beforeAdvances.
  if (!replay && action.type === 'pitch' && action.beforeAdvances != null) {
    const advances = action.beforeAdvances
    const shadowed = action.beforeErrors?.some(
      error =>
        !advances.some(
          advance =>
            advance.reason === error.reason &&
            advance.error === error.error &&
            advance.event === error.event &&
            advance.chainStart === error.chainStart &&
            error.runners.every(runner => advance.runners.includes(runner))
        )
    )
    if (shadowed === true)
      return unchanged({
        code: 'malformed',
        message:
          'Put all runner reservations in beforeAdvances when both pitch fields are present'
      })
  }
  const played = state.liveData.plays.allPlays.length
  const copy = inPlace ? state : copyGameState(state)
  delete copy.lineupWarning
  const ctx: Ctx = { state: copy, out: [], charges: chargeBook(copy), replay }
  const lineupBefore = action.type === 'lineup' ? setupOf(copy) : undefined
  const mound = copy.liveData.linescore.defense.P ?? null
  errorlessOuts(copy)
  try {
    if (closesFirst(action) && nextDecision(ctx.state) === 'close')
      closePlay(ctx)
    // The batter an action is about is the one after any empty spots.
    if (action.type !== 'lineup' && action.type !== 'gameFlow')
      takeAutomaticOuts(ctx)
    const filedFirst = ctx.state.liveData.plays.allPlays.length - played
    if (
      filedFirst > 0 &&
      (['away', 'home'] as const).some(side =>
        ctx.state.liveData.boxscore.teams[side].battingOrder.some(isEmptySpot)
      )
    )
      ctx.filedFirst = { plays: filedFirst, setup: setupOf(ctx.state) }
    if (
      ctx.state.awaitingBatter != null &&
      action.type !== 'lineup' &&
      action.type !== 'gameFlow'
    )
      refuse('notNow', BATTER_DUE_ON_BASE)
    if (
      requireCurrentSetup &&
      ctx.state.pending == null &&
      !inPlay(ctx.state.liveData.plays.currentPlay) &&
      action.type !== 'lineup' &&
      action.type !== 'gameFlow'
    ) {
      const problem = currentSetupError(ctx.state, acceptedLineup)
      if (problem != null) refuse('notNow', problem)
    }
    // All movements of one award share the board from before the first move.
    if (
      ctx.state.pending == null &&
      (action.type === 'runnerMovement' ||
        action.type === 'baseRunning' ||
        action.type === 'batteryEvent')
    )
      ctx.state.beforeRunning ??= {
        bases: chargedBases(ctx),
        outs: line(ctx).outs,
        errors: line(ctx).teams[fieldingSide(ctx.state)].errors
      }
    const priorFieldingRoute =
      ctx.state.liveData.plays.currentPlay?.source.teamstation.fieldingRoute
    // The half's first play may have opened outside an action, or on this one.
    if (action.type !== 'lineup' && action.type !== 'gameFlow')
      placeAutomaticRunner(ctx)
    ;(HANDLERS[action.type] as (ctx: Ctx, action: ScoringAction) => void)(
      ctx,
      action
    )
    if (
      action.type === 'lineup' &&
      action.effectiveAtBat == null &&
      ctx.state.deferredLineups != null
    ) {
      const before = lineupBefore!
      const after = setupOf(ctx.state)
      const sides: Side[] =
        action.side != null
          ? [action.side]
          : (['away', 'home'] as const).filter(
              side => lineupSideKey(before, side) !== lineupSideKey(after, side)
            )
      ctx.state.deferredLineups = ctx.state.deferredLineups.flatMap(queued => {
        const keep = (
          queued.effectiveSides ??
          (queued.side == null ? (['away', 'home'] as const) : [queued.side])
        ).filter(side => !sides.includes(side))
        return keep.length === 0 ? [] : [{ ...queued, effectiveSides: keep }]
      })
      if (ctx.state.deferredLineups.length === 0)
        delete ctx.state.deferredLineups
    }
    settle(ctx)
    // A run between pitches that reached the run limit ends the half now.
    if (
      ctx.state.pending == null &&
      ctx.state.liveData.plays.currentPlay?.source.teamstation.halfEndedBy ===
        'runLimit'
    )
      endHalfAtRunLimit(ctx)
    // A lineup saved before the game starts nothing.
    const { currentInning, isTopInning } = line(ctx)
    const started = begun(ctx.state) || currentInning > 1 || !isTopInning
    if (action.type === 'lineup') {
      if (started) placeAutomaticRunner(ctx)
      rechargePlacedRunners(ctx)
    }
    // A spot due after the hit that won the game waits for the scorer to play
    // on: its out could end the half the game was won in.
    if (started && !wonByLastPlay(ctx.state)) takeAutomaticOuts(ctx)
    keepCharges(ctx.state, ctx.charges, mound)
    // `keepCharges` puts the batter's charge back on his entries: one against
    // the self-pitch stand-in is the team's.
    for (const runner of ctx.state.liveData.plays.currentPlay?.runners ?? [])
      if (runner.details.responsiblePitcher?.id === SELF_PITCH_ID)
        Object.assign(
          runner.details,
          chargeDetails(runner.details.responsiblePitcher)
        )
    const open = ctx.state.liveData.plays.currentPlay
    if (
      action.type === 'runnerMovement' &&
      open?.source.teamstation.fieldingRoute != null &&
      open.source.teamstation.fieldingRoute !== priorFieldingRoute
    )
      open.source.teamstation.fieldingRouteRecordCount =
        open.source.teamstation.runnerActions?.length ?? 0
    // Until its first pitch or action, a play begins with the lineups as
    // they stand.
    if (
      open?.lineups != null &&
      open.playEvents.every(
        event =>
          event.isSubstitution === true ||
          (ctx.state.automaticRunner != null &&
            event.details.code === 'placed_runner')
      )
    )
      open.lineups.began = lineupsOf(ctx.state)
  } catch (error) {
    if (error instanceof Refused) return unchanged(error.problem)
    return unchanged({
      code: 'illegal',
      message: error instanceof Error ? error.message : String(error)
    })
  }
  // Only successful scoring leaves correction setup; refusals preserve it.
  if (
    action.type !== 'lineup' &&
    !(
      action.type === 'gameFlow' &&
      ['override', 'placeRunner', 'dismissRunAhead'].includes(action.kind)
    )
  ) {
    delete ctx.state.overrideLineupSetup
    delete ctx.state.overridePlayStarted
  }
  ctx.state.meta.sequence++
  const plays = ctx.state.liveData.plays.allPlays
  return {
    state: ctx.state,
    ...(ctx.liveScoring ? { liveScoring: true } : {}),
    ...(ctx.filedEventIndexes == null
      ? {}
      : { filedEventIndexes: ctx.filedEventIndexes }),
    ...(ctx.filedFirst == null ? {} : { filedFirst: ctx.filedFirst }),
    transitions: ctx.out,
    play:
      plays.length > played
        ? plays[plays.length - 1]
        : ctx.state.liveData.plays.currentPlay,
    problems: []
  }
}

/** Applies each action in turn; the first refused one stops the rest. */
export function applyActions(
  state: GameState,
  actions: readonly ScoringAction[]
): Applied {
  let applied: Applied = {
    state,
    transitions: [],
    play: state.liveData.plays.currentPlay,
    problems: []
  }
  for (const action of actions) {
    const next = applyAction(applied.state, action)
    applied = {
      state: next.state,
      transitions: [...applied.transitions, ...next.transitions],
      play: next.play,
      problems: next.problems
    }
    if (next.problems.length > 0) break
  }
  return applied
}
