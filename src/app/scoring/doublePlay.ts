import { rulesOf } from '../../common/scoring/gameRules'
import { canField, DID_NOT_TAG_UP } from '../../common/scoring/rules'
import {
  type Position,
  positionsFor,
  SELF_PITCH_ID
} from '../../common/scoring/state'
import { fieldingLocation } from '../field/fieldingLocation'
import { BASES, type GroundPoint, tagBaseAt } from '../field/fieldModel'
import { lstrings } from '../locales/strings'
import { fieldPlayersFor, withStandIns } from './fieldAdapter'
import type { ChainRunner } from './runnerChain'
import type { ContactKind } from './scoringContract'
import {
  accepted,
  act,
  beginDefense,
  forceOutEdit,
  settleRunners,
  throwToDefender
} from './scoringFlow'
import { baseIds, fielderName, playSettled } from './scoringSelectors'
import type { FielderRef, ScoringState } from './scoringTypes'

/**
 * Swing in Play's and Bunt in Play's Double Play: eight ground-ball double
 * plays, named by the scorer's numbers (the fielder who played it, then who
 * took each throw), and a runner caught off base after a catch
 * (`caught`, "Did not tag"). Choosing one starts the ball in play, as a
 * swing or a bunt by the menu it came from: a ground kind with its fielder
 * assumed, at his position, and the trajectory to drag; `caught` as a Ball
 * Caught.
 */
export const DOUBLE_PLAYS = [
  '6-4-3',
  '4-6-3',
  '5-4-3',
  '3-6-3',
  '1-6-3',
  '1-4-3',
  '1-2-3',
  '5-4',
  'caught'
] as const
export type DoublePlayKind = (typeof DOUBLE_PLAYS)[number]
type GroundKind = Exclude<DoublePlayKind, 'caught'>

/** What a ground double play needs and does. */
interface GroundPlay {
  /** The bases that must be occupied for the menu to offer it, 1 to 3. */
  needs: readonly number[]
  /** The bases its outs are made at, for the row's diamond (0 is first, 3 home). */
  bases: readonly number[]
  /** The base each runner it forces is put out at, in order (4 is home). */
  forces: readonly number[]
  /** What becomes of the batter at first. */
  batter: 'out' | 'safe'
}
const AT_SECOND: GroundPlay = {
  needs: [1],
  bases: [0, 1],
  forces: [2],
  batter: 'out'
}
const GROUND_PLAYS: Readonly<Record<GroundKind, GroundPlay>> = {
  '6-4-3': AT_SECOND,
  '4-6-3': AT_SECOND,
  '5-4-3': AT_SECOND,
  '3-6-3': AT_SECOND,
  '1-6-3': AT_SECOND,
  '1-4-3': AT_SECOND,
  '1-2-3': { needs: [1, 2, 3], bases: [0, 3], forces: [4], batter: 'out' },
  '5-4': { needs: [1, 2], bases: [1, 2], forces: [3, 2], batter: 'safe' }
}

/** The position each scorer's number stands for. */
const NUMBERED: Readonly<Record<string, Position>> = {
  '1': 'P',
  '2': 'C',
  '3': '1B',
  '4': '2B',
  '5': '3B',
  '6': 'SS'
}

/** The positions a ground kind's numbers name, in the order the ball goes. */
export function doublePlayPositions(kind: DoublePlayKind): Position[] {
  if (kind === 'caught') return []
  return kind.split('-').map(number => NUMBERED[number])
}

/**
 * The rows the menu shows now: none with two outs or the bases empty, and
 * none the pitcher starts while the self-pitch stand-in pitches, since it
 * fields nothing.
 */
export function doublePlayChoices(state: ScoringState): DoublePlayKind[] {
  const { session } = state
  const line = session.liveData.linescore
  if (
    session.final ||
    !playSettled(state) ||
    line.outs >= 2 ||
    line.offense.batter == null ||
    session.liveData.plays.currentPlay == null
  )
    return []
  const occupied = baseIds(session).map(id => id != null)
  const standIn = line.defense.P?.id === SELF_PITCH_ID
  return DOUBLE_PLAYS.filter(kind =>
    kind === 'caught'
      ? occupied.includes(true)
      : GROUND_PLAYS[kind].needs.every(base => occupied[base - 1]) &&
        !(standIn && kind.startsWith('1-'))
  )
}

/** One row of the Double Play submenu. */
export interface DoublePlayRow {
  key: DoublePlayKind
  label: string
  /** Caught out's "Did not tag". */
  subtext?: string
  /** The bases a ground double play's outs are at, drawn as a diamond; Caught out has none. */
  bases?: readonly number[]
}

/** The Double Play submenu's rows that apply now; Caught out says how. */
export function doublePlayRows(state: ScoringState): DoublePlayRow[] {
  return doublePlayChoices(state).map(kind =>
    kind === 'caught'
      ? {
          key: kind,
          label: lstrings.scoring_caught_out,
          subtext: lstrings.scoring_did_not_tag
        }
      : { key: kind, label: kind, bases: GROUND_PLAYS[kind].bases }
  )
}

/** Who plays `position` for the defense, or the stand-in there. */
function playerAt(state: ScoringState, position: Position): FielderRef {
  return state.session.liveData.linescore.defense[position]?.id ?? position
}

/**
 * Starts the Double Play `kind` as one Undo step: the ball in play, swung
 * at or bunted (`contact`), then a ground kind's fielder, assumed at his
 * position holding the ball, and the trajectory to drag; `caught` the
 * fielder to place, as a Ball Caught.
 */
export function startDoublePlay(
  state: ScoringState,
  kind: DoublePlayKind,
  contact: ContactKind = 'swing'
): ScoringState {
  if (!doublePlayChoices(state).includes(kind)) return state
  const label =
    kind === 'caught' ? 'Double Play: caught out' : `Double Play ${kind}`
  return accepted(state, label, next => {
    act(next, { type: 'ballInPlay', contact })
    if (kind === 'caught') {
      next.pendingPlay = {
        outcome: 'Ball Caught',
        contactKind: contact,
        trajectoryAccepted: false,
        doublePlay: { kind }
      }
      next.phase = 'locateFielder'
      return
    }
    const fielder = playerAt(next, doublePlayPositions(kind)[0])
    const standing = withStandIns(fieldPlayersFor(next.session), next.session, [
      fielder
    ]).find(player =>
      typeof fielder === 'number'
        ? player.playerId === fielder
        : player.standIn === fielder
    )
    // With the batter safe at first, the outs are a fielder's choice.
    const outcome =
      GROUND_PLAYS[kind].batter === 'safe' ? "Fielder's Choice" : 'Ground Out'
    next.pendingPlay = {
      outcome,
      contactKind: contact,
      trajectoryAccepted: false,
      doublePlay: { kind },
      fielder,
      ...(standing == null
        ? {}
        : { location: fieldingLocation(outcome, standing.position) }),
      angle: 45
    }
    next.phase = 'trajectory'
  })
}

/**
 * Plays out the rest of a ground double play once its trajectory is in, on
 * the working state and with no step of its own, so the whole relay comes off
 * with the trajectory's Undo step. The first number's fielder throws to the
 * second number's, who forces the lead runner at 2nd (home on a 1-2-3) and
 * throws to the first baseman, who retires the batter: the same actions,
 * credits and stored play as the scorer's hand relay. A 5-4 forces two runners
 * instead (`forceStep`). Each throw waits for the one before it to be drawn.
 * The runners the play moved and did not put out then answer Safe, Out or
 * Back together, before the play can close.
 */
export function continueDoublePlay(next: ScoringState): void {
  const doublePlay = next.pendingPlay?.doublePlay
  if (doublePlay == null) return
  if (doublePlay.kind === 'caught') {
    doubleOff(next)
    return
  }
  for (let hop = 0; hop < 8 && next.presentation == null; hop++) {
    const went =
      GROUND_PLAYS[doublePlay.kind].batter === 'safe'
        ? forceStep(next, doublePlay.kind)
        : relayStep(next, doublePlay.kind)
    if (!went) break
    // A throw drawn straight after the last one, with nothing scored between,
    // would take its name: the field draws each name once.
    const drawn = next.presentation as ScoringState['presentation']
    if (drawn != null) {
      doublePlay.throws = (doublePlay.throws ?? 0) + 1
      drawn.id = `${drawn.id}:relay${doublePlay.throws}`
    }
  }
}

/** One step of the assumed relay; false when there is nothing to do now. */
function relayStep(next: ScoringState, kind: GroundKind): boolean {
  const pending = next.pendingPlay!
  const doublePlay = pending.doublePlay!
  const action = next.runnerAction
  const game = next.session
  if (
    next.phase === 'chooseDefender' &&
    action?.purpose === 'batterRetirement'
  ) {
    const [fielded, pivot] = doublePlayPositions(kind).map(position =>
      playerAt(next, position)
    )
    const route = action.defensiveRoute ?? []
    const holder = route.at(-1)?.id
    const [force] = GROUND_PLAYS[kind].forces
    const forcedRunner = game.pending?.originalBases[force - 2]
    const lead = game.pending?.movements.find(
      move => move.playerId === forcedRunner
    )
    if (forcedRunner == null || lead == null) return false
    // The catcher and the first baseman of a 1-2-3 run to their bases.
    const receiverRuns = kind === '1-2-3'
    const forced = lead.decision === 'out'
    if (!forced && route.length === 1 && holder === fielded) {
      throwToDefender(next, pivot, { ...BASES[force % 4] }, { receiverRuns })
      return true
    }
    if (!forced && holder === pivot) {
      forceOutEdit(next, forcedRunner, force)
      return true
    }
    if (forced && holder === pivot) {
      throwToDefender(
        next,
        playerAt(next, '1B'),
        { ...BASES[1] },
        { receiverRuns }
      )
      return true
    }
    if (forced && holder === playerAt(next, '1B')) {
      throwToDefender(next, undefined)
      return true
    }
    return false
  }
  const batter = game.liveData.plays.currentPlay?.matchup.batter.id
  if (
    doublePlay.chained === true ||
    game.pending?.movements.some(
      move => move.playerId === batter && move.decision === 'out'
    ) !== true
  )
    return false
  // The batter is out: the runners the ground out moved answer together.
  doublePlay.chained = true
  const out = new Set(
    game.pending.movements
      .filter(move => move.decision === 'out')
      .map(move => move.playerId)
  )
  const pushed: ChainRunner[] = []
  for (const from of [1, 2, 3]) {
    const id = game.pending.originalBases[from - 1]
    if (id != null && !out.has(id))
      pushed.push({ playerId: id, from, to: from + 1 })
  }
  if (pushed.length === 0 || game.liveData.linescore.outs >= 3) return false
  askRunners(next, pushed)
  return false
}

/** Asks the runners a ground double play moved, or settles it with none. */
function askRunners(next: ScoringState, pushed: ChainRunner[]): void {
  if (pushed.length > 0) next.runnerChain = { pushed }
  next.correctionWindow = null
  next.runnerAction = null
  next.phase = 'runnerMovement'
  settleRunners(next)
}

/**
 * One step of a 5-4, which forces two runners and lets the batter reach; false
 * when there is nothing to do now. The third baseman tags third for the
 * runner from 2nd, then throws to second for the runner from 1st, who runs
 * there meanwhile. The batter then takes first, and a runner from 3rd goes
 * home and is asked about, unless the second force was the third out.
 */
function forceStep(next: ScoringState, kind: GroundKind): boolean {
  const pending = next.pendingPlay
  const doublePlay = pending?.doublePlay
  const game = next.session
  if (
    doublePlay == null ||
    doublePlay.chained === true ||
    game.pending == null ||
    pending?.trajectoryAccepted !== true
  )
    return false
  const { originalBases, movements } = game.pending
  const isOut = (id: number): boolean =>
    movements.some(move => move.playerId === id && move.decision === 'out')
  const { forces } = GROUND_PLAYS[kind]
  for (const [index, base] of forces.entries()) {
    const runner = originalBases[base - 2]
    if (runner == null || isOut(runner)) continue
    next.correctionWindow = null
    next.runnerAction = {
      playerId: runner,
      from: base - 1,
      to: base,
      origin: 'current',
      returnPhase: 'correctionWindow',
      decision: 'out',
      reason: 'Force Out',
      // The throw's arrival, or the tag, is the out: nobody is asked for after it.
      throwOut: true
    }
    beginDefense(next)
    if (index === 0) throwToDefender(next, undefined)
    else
      throwToDefender(
        next,
        playerAt(next, doublePlayPositions(kind)[index]),
        { ...BASES[base] },
        { receiverRuns: true, runs: true }
      )
    return true
  }
  doublePlay.chained = true
  if (game.liveData.linescore.outs >= 3) return false
  // The lead runner goes first: the base ahead of each is then open.
  const third = originalBases[2]
  if (third != null)
    act(next, { type: 'runnerMovement', runner: third, to: 'home' })
  act(next, {
    type: 'runnerMovement',
    runner: game.liveData.plays.currentPlay!.matchup.batter.id,
    to: '1B'
  })
  askRunners(next, third == null ? [] : [{ playerId: third, from: 3, to: 4 }])
  return false
}

/** The baseman who takes a throw at 1st or 3rd. */
const BASEMAN: Readonly<Record<number, Position>> = { 1: '1B', 3: '3B' }

/**
 * A Caught out, once the catch is in and drawn: the runner who did not tag
 * is doubled off. One on 1st or 3rd is put out by the catcher's throw to
 * that base's baseman, or by the baseman's own tag when he made the catch;
 * one on 2nd waits for the scorer to tap who took the throw there, or Done
 * for the catcher's own tag, and the first throw's arrival makes the out.
 * With several runners on, the scorer drags whoever tagged a base to it
 * (`tagBase`). It is the trajectory's own step, so Undo takes it back with
 * the catch.
 */
function doubleOff(next: ScoringState): void {
  const doublePlay = next.pendingPlay!.doublePlay!
  const game = next.session
  if (
    doublePlay.doubled === true ||
    next.presentation != null ||
    next.pendingPlay?.trajectoryAccepted !== true ||
    game.pending?.outcome !== 'Ball Caught' ||
    game.liveData.linescore.outs >= 3
  )
    return
  const occupied = baseIds(game).flatMap((id, index) =>
    id == null ? [] : [{ id, base: index + 1 }]
  )
  if (occupied.length === 0) return
  doublePlay.doubled = true
  next.correctionWindow = null
  if (occupied.length > 1) {
    next.runnerAction = null
    next.phase = 'tagBase'
    return
  }
  const [{ id, base }] = occupied
  doubleOffAt(
    next,
    id,
    base,
    base === 2 ? undefined : playerAt(next, BASEMAN[base])
  )
}

/**
 * Puts the runner on `base` out for not tagging up, from the fielder who
 * made the catch: by his own tag when `tagger` is he, by a throw to `tagger`
 * at that base otherwise, or with no `tagger` waiting for the scorer to say
 * who took the throw. Either way one throw, or the tag, makes the out.
 */
function doubleOffAt(
  next: ScoringState,
  runner: number,
  base: number,
  tagger: FielderRef | undefined
): void {
  next.runnerAction = {
    playerId: runner,
    from: base,
    to: base,
    origin: 'current',
    returnPhase: 'correctionWindow',
    decision: 'out',
    reason: DID_NOT_TAG_UP,
    // The first throw's arrival is the out: nobody is asked for after it.
    throwOut: true
  }
  beginDefense(next)
  if (tagger == null) return
  const catcher = next.runnerAction.thrower
  if (tagger === catcher) throwToDefender(next, undefined)
  else throwToDefender(next, tagger, { ...BASES[base] })
}

/**
 * In `tagBase`, the scorer dropped defender `id` at `point`: on a base with
 * a runner, that runner is doubled off there, by the catcher's own tag when
 * `id` made the catch and by the catcher's throw to `id` otherwise, as one
 * step. A drop on no such base changes nothing.
 */
export function tagBase(
  state: ScoringState,
  id: FielderRef,
  point: GroundPoint,
  generation: number
): ScoringState {
  const ids = baseIds(state.session)
  const bases = ids.flatMap((runner, index) =>
    runner == null ? [] : [index + 1]
  )
  const base = tagBaseAt(point, bases)
  if (
    state.phase !== 'tagBase' ||
    state.presentation != null ||
    generation !== state.generation ||
    base == null ||
    !Number.isFinite(point.x) ||
    !Number.isFinite(point.z) ||
    !canField(
      state.session.liveData.linescore.defense,
      id,
      positionsFor(rulesOf(state.session).rules)
    )
  )
    return state
  const runner = ids[base - 1]!
  return accepted(
    state,
    `${TAG_LABEL[base]()} ${fielderName(state.session, id)}`,
    next => {
      doubleOffAt(next, runner, base, id)
    }
  )
}

const TAG_LABEL: Readonly<Record<number, () => string>> = {
  1: () => lstrings.scoring_tag_first,
  2: () => lstrings.scoring_tag_second,
  3: () => lstrings.scoring_tag_third
}
