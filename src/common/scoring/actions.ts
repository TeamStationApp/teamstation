import {
  asArray,
  asBoolean,
  asNumber,
  asObject,
  asOptional,
  type Cleaner
} from 'cleaners'

import { asLiteral } from '../asLiteral'
import { rulesSummary } from '../gameRules/summary'
import type { PlayerNamePrivacy } from '../playerNamePrivacy'
import { DEPTHS, FOUL_DEPTHS, FOUL_SIDES } from './depth'
import { type GameRulesForGame, rulesOf } from './gameRules'
import { PITCH_DATA_CLEANERS, PITCH_DATA_TOOL_FIELDS } from './pitchLocation'
import { idOfWrittenTag, positionSaid, tagOf, writtenTag } from './playerTags'
import { reasonsUnder, ruledOut } from './rules'
import {
  asChainAdvance,
  asChainError,
  asChoiceCall,
  asFielderRef,
  asLineupAction,
  asSessionId,
  EMPTY_SPOT,
  type FielderRef,
  type GameState,
  isEmptySpot,
  isPosition,
  LINEUP_KINDS,
  type Optional,
  type PlayerRef,
  type Position,
  positionsFor,
  type Side,
  withoutUndefined
} from './state'
import { DICTATION_TERMS } from './vocabulary'

export { asFielderRef }

/**
 * The middle ground between whoever watched the game and the rules that score
 * it. Each action is something a witness saw — a pitch, a ball in play, a
 * runner's fate — and never something the rules derive from the rest of the
 * game: no out count, no score, no RBI, no at-bat index, no base state.
 *
 * Every list below is the single source for its values: the cleaners check
 * against it, `toolSchema()` offers it to a dictation model, and the types are
 * taken from it.
 */

/**
 * `U` is a batter hit by his own batted ball, a strike under softball's rules;
 * dictation offers it only in a game whose rules count it.
 */
export const PITCH_CALLS = ['B', 'C', 'S', 'F', 'T', 'L', 'U'] as const
export type PitchCall = (typeof PITCH_CALLS)[number]
export const PITCH_CALL_NAMES: Record<PitchCall, string> = {
  B: 'Ball',
  C: 'Called Strike',
  S: 'Swing and Miss',
  F: 'Foul Ball',
  T: 'Foul Tip',
  L: 'Foul Bunt',
  U: 'Batter Hit by Own Ball'
}

export const CONTACTS = ['swing', 'bunt'] as const
export type Contact = (typeof CONTACTS)[number]

export const TRAJECTORIES = [
  'ground_ball',
  'line_drive',
  'fly_ball',
  'popup',
  'chopper'
] as const
/** Where a ball in play went, across the outfield from left to right. */
export const DIRECTIONS = [
  'left',
  'left_center',
  'center',
  'right_center',
  'right'
] as const
export type Direction = (typeof DIRECTIONS)[number]
export type Trajectory = (typeof TRAJECTORIES)[number]

export const HOME_RUN_KINDS = ['out-of-park', 'in-park'] as const

/** What the plate appearance came to, in Gumbo's event types. */
export const RESULT_TYPES = [
  'single',
  'double',
  'triple',
  'home_run',
  'field_error',
  'fielders_choice',
  'field_out',
  'strikeout',
  'hit_by_pitch',
  'intent_walk',
  'catcher_interference',
  'manual_placement',
  'other_out'
] as const
export type ResultType = (typeof RESULT_TYPES)[number]

/**
 * How a batter was put out on a ball in play. `first`: thrown out at first,
 * the Out at First a scorer picks.
 */
export const OUT_KINDS = ['throw', 'catch', 'interference', 'first'] as const
export type OutKind = (typeof OUT_KINDS)[number]
/** The out kinds dictation offers: an Out at First is said as a throw. */
const DICTATED_OUT_KINDS = OUT_KINDS.filter(kind => kind !== 'first')

export const BASES = ['1B', '2B', '3B'] as const
export type Base = (typeof BASES)[number]
/** Where a runner ended up. `batter` is the batter's box, `home` is home plate. */
export const DESTINATIONS = ['batter', '1B', '2B', '3B', 'home'] as const
export type Destination = (typeof DESTINATIONS)[number]

/** Why a runner moved, or was put out, when nothing else on the play says. */
export const RUNNER_REASONS = [
  'Advance',
  'Back',
  'Steal',
  'Wild Pitch',
  'Passed Ball',
  'Throwing Error',
  'Fielding Error',
  'Defensive Indifference',
  'Caught Stealing',
  'Force Out',
  'Picked Off',
  'Offensive Interference',
  'Out on Appeal',
  'Safe from Pickoff',
  'Safe at home',
  'Out at home',
  'Ground Out',
  'Out at First',
  'Tag Out',
  /** The name a ground out was stored with before it was Ground Out. */
  'Throw Out',
  'Ball Caught',
  'Batter Interference',
  'Batter Out — Other',
  'Other',
  // Softball's, each under a game rule: a runner off his base too soon, one
  // who broke the look-back rule or passed the commitment line, and a base
  // for every runner on a pitch out of play.
  'Left Base Early',
  'Look-Back Violation',
  'Pitch Out of Play',
  'Passed Commitment Line'
] as const
export type RunnerReason = (typeof RUNNER_REASONS)[number]
/**
 * The reasons only a game rule allows. Dictation offers one only under the
 * rule that allows it; today that is Left Base Early (`outReasons`).
 */
export const RULE_REASONS: readonly RunnerReason[] = [
  'Left Base Early',
  'Look-Back Violation',
  'Pitch Out of Play',
  'Passed Commitment Line'
]
/**
 * The reasons dictation offers: the ones it offered before the rename, so a
 * ground out is still said Throw Out, which `asRunnerReason` reads as Ground
 * Out. Naming it Ground Out, Out at First or Tag Out to the model made it
 * misread force plays and pop ups it scored before. The rule reasons are left
 * out too.
 */
export const SPOKEN_RUNNER_REASONS = RUNNER_REASONS.filter(
  reason =>
    !['Ground Out', 'Out at First', 'Tag Out'].includes(reason) &&
    !RULE_REASONS.includes(reason)
)

/**
 * A runner's reason, reading a stored `Throw Out` as the `Ground Out` it was
 * renamed to, so an old action still cleans and means the same out.
 */
export const asRunnerReason: Cleaner<RunnerReason> = raw => {
  const reason = asOneOf(RUNNER_REASONS)(raw)
  return reason === 'Throw Out' ? 'Ground Out' : reason
}

/**
 * How a result moves the runners on base. `ground`: a ground out that sends
 * every other runner up one base. Only new actions carry it, so a stored game
 * replays as it was scored.
 */
export const ADVANCE_KINDS = ['ground'] as const

export const BASE_RUNNING_KINDS = [
  'steal',
  'caught_stealing',
  'pickoff',
  'pickoff_safe',
  'defensive_indifference'
] as const
export type BaseRunningKind = (typeof BASE_RUNNING_KINDS)[number]

/** `illegal_pitch` is softball's: a ball, and a base for each runner as the rules say. */
export const BATTERY_KINDS = [
  'wild_pitch',
  'passed_ball',
  'balk',
  'illegal_pitch'
] as const
export type BatteryKind = (typeof BATTERY_KINDS)[number]

export const ERROR_KINDS = ['fielding', 'throwing'] as const
export type ErrorKind = (typeof ERROR_KINDS)[number]

export { LINEUP_KINDS, type LineupKind } from './state'

export const GAME_FLOW_KINDS = [
  'closePlay',
  'endHalf',
  'placeRunner',
  'endGame',
  'override',
  'dismissRunAhead'
] as const
export type GameFlowKind = (typeof GAME_FLOW_KINDS)[number]

/**
 * Every event type a play folded from these actions can carry, in the
 * engine's own names (`document.ts` translates the three it names otherwise):
 * the results, what a closed play is refined to, the plays a runner's third
 * out ends between pitches, what runners do on their own, the lineup changes,
 * and the end of the game.
 */
export const PRODUCED_EVENT_TYPES = [
  ...RESULT_TYPES,
  'walk',
  'strikeout_double_play',
  'strikeout_triple_play',
  'force_out',
  'fielders_choice_out',
  'sac_fly',
  'sac_fly_double_play',
  'sac_bunt',
  'sac_bunt_double_play',
  'double_play',
  'triple_play',
  'grounded_into_double_play',
  'grounded_into_triple_play',
  'caught_stealing_2b',
  'caught_stealing_3b',
  'caught_stealing_home',
  'pickoff_1b',
  'pickoff_2b',
  'pickoff_3b',
  'pickoff_caught_stealing_2b',
  'pickoff_caught_stealing_3b',
  'pickoff_caught_stealing_home',
  'stolen_base_2b',
  'stolen_base_3b',
  'stolen_base_home',
  'defensive_indiff',
  'wild_pitch',
  'passed_ball',
  'balk',
  'error',
  'other_advance',
  'placed_runner',
  'pitching_substitution',
  'offensive_substitution',
  'defensive_substitution',
  'defensive_switch',
  'ts_batting_order',
  'ts_courtesy_runner',
  'ts_at_bat_ended',
  'final_score',
  // Softball's, under its rules: the engine folds illegal_pitch and
  // ts_hr_over_limit; the others wait for the milestones that score them.
  'ts_hr_over_limit',
  'illegal_pitch',
  'ts_automatic_out',
  'sac_slap'
] as const

export const ACTION_TYPES = [
  'pitch',
  'ballInPlay',
  'result',
  'fieldingPlay',
  'runnerMovement',
  'baseRunning',
  'batteryEvent',
  'lineup',
  'gameFlow'
] as const
export type ActionType = (typeof ACTION_TYPES)[number]

const asPoint = asObject({ x: asNumber, z: asNumber })
const asOneOf = <T extends string>(values: readonly T[]): Cleaner<T> =>
  asLiteral(...values)

const actionCleaners = {
  pitch: asObject({
    type: asLiteral('pitch'),
    call: asOneOf(PITCH_CALLS),
    beforeErrors: asOptional(asArray(asChainError)),
    beforeAdvances: asOptional(asArray(asChainAdvance)),
    retainPitchFor: asOptional(asArray(asSessionId)),
    /** A foul's side of the field, when the scorer says where it went. */
    direction: asOptional(asOneOf(FOUL_SIDES)),
    /** A foul's depth, when the scorer says where it went. */
    depth: asOptional(asOneOf(FOUL_DEPTHS)),
    ...PITCH_DATA_CLEANERS
  }),
  ballInPlay: asObject({
    type: asLiteral('ballInPlay'),
    contact: asOneOf(CONTACTS),
    trajectory: asOptional(asOneOf(TRAJECTORIES)),
    launchAngle: asOptional(asNumber),
    /**
     * The scorer set the launch angle himself on the field, so it is his own
     * and the stored play gives it as the ball's `launchAngle`. Dictation
     * cannot say it: `dictatedAction` drops it, and a spoken angle stays an
     * estimate.
     */
    launchAngleDragged: asOptional(asBoolean),
    location: asOptional(asPoint),
    fielder: asOptional(asFielderRef),
    direction: asOptional(asOneOf(DIRECTIONS)),
    landingHeight: asOptional(asNumber),
    homeRunKind: asOptional(asOneOf(HOME_RUN_KINDS)),
    /** How far it went, in the scorer's words: placed at this game's fence. */
    depth: asOptional(asOneOf(DEPTHS)),
    /** A distance the scorer said, in feet; it wins over a depth. */
    distanceFeet: asOptional(asNumber),
    ...PITCH_DATA_CLEANERS
  }),
  result: asObject({
    type: asLiteral('result'),
    eventType: asOneOf(RESULT_TYPES),
    outBy: asOptional(asOneOf(OUT_KINDS)),
    advance: asOptional(asOneOf(ADVANCE_KINDS)),
    base: asOptional(asOneOf(BASES)),
    foulCaught: asOptional(asBoolean),
    /**
     * For a hit batter where the rules count him a ball or a strike: the
     * pitch that hit him was in his strike zone, a strike. Not
     * `pitchLocation.inZone`.
     */
    inZone: asOptional(asBoolean)
  }),
  fieldingPlay: asObject({
    type: asLiteral('fieldingPlay'),
    choiceCall: asOptional(asChoiceCall),
    fielders: asArray(asFielderRef),
    error: asOptional(asFielderRef),
    errorKind: asOptional(asOneOf(ERROR_KINDS)),
    locations: asOptional(asArray(asPoint))
  }),
  runnerMovement: asObject({
    type: asLiteral('runnerMovement'),
    /** A saved safe call made before dropped-third-strike advances moved the runner. */
    legacyDroppedThirdStrike: asOptional(asBoolean),
    /** The chain started between pitches and resolved after the batter’s result. */
    betweenPitches: asOptional(asBoolean),
    runner: asSessionId,
    to: asOneOf(DESTINATIONS),
    out: asOptional(asBoolean),
    reason: asOptional(asRunnerReason),
    error: asOptional(asFielderRef),
    errorEvent: asOptional(asNumber),
    /** A deferred runner claims an event reserved before another pitch. */
    advanceEvent: asOptional(asSessionId),
    /** This charge predates another error in the same play. */
    earlierError: asOptional(asBoolean),
    pitchReference: asOptional(
      asObject({ atBatIndex: asNumber, index: asNumber })
    ),
    fielders: asOptional(asArray(asFielderRef)),
    locations: asOptional(asArray(asPoint)),
    runnerLocation: asOptional(asPoint),
    fieldingRoute: asOptional(
      asArray(asObject({ id: asFielderRef, point: asPoint }))
    )
  }),
  baseRunning: asObject({
    type: asLiteral('baseRunning'),
    kind: asOneOf(BASE_RUNNING_KINDS),
    runner: asSessionId,
    to: asOptional(asOneOf(DESTINATIONS)),
    fielders: asOptional(asArray(asSessionId))
  }),
  batteryEvent: asObject({
    type: asLiteral('batteryEvent'),
    kind: asOneOf(BATTERY_KINDS),
    advances: asOptional(
      asArray(asObject({ runner: asSessionId, to: asOneOf(DESTINATIONS) }))
    )
  }),
  lineup: asLineupAction,
  gameFlow: asObject({
    type: asLiteral('gameFlow'),
    kind: asOneOf(GAME_FLOW_KINDS),
    runner: asOptional(asSessionId),
    base: asOptional(asOneOf(BASES)),
    inning: asOptional(asNumber),
    top: asOptional(asBoolean),
    awayScore: asOptional(asNumber),
    homeScore: asOptional(asNumber),
    balls: asOptional(asNumber),
    strikes: asOptional(asNumber),
    outs: asOptional(asNumber),
    /**
     * An `endHalf` that saves the at-bat in progress. Only new actions carry
     * it: an older one dropped that at-bat, and its record still holds the
     * next at-bat's actions after it, so it replays as it was scored.
     */
    keepAtBat: asOptional(asBoolean),
    /** An explicit half-change reset; absent on older saved overrides. */
    clearPitcher: asOptional(asBoolean),
    batter: asOptional(asSessionId),
    batterIndex: asOptional(asNumber),
    pitcher: asOptional(asSessionId),
    /**
     * An override that leaves out `bases` keeps the runners in the same half.
     * Absent on overrides saved before fold 8, which cleared them.
     */
    keepBases: asOptional(asBoolean),
    bases: asOptional(
      asArray((raw: unknown) => (raw == null ? null : asSessionId(raw)))
    )
  })
} satisfies Record<ActionType, Cleaner<unknown>>

type ActionOf<K extends ActionType> = Optional<
  ReturnType<(typeof actionCleaners)[K]>
>
export type PitchAction = ActionOf<'pitch'>
export type BallInPlayAction = ActionOf<'ballInPlay'>
export type ResultAction = ActionOf<'result'>
export type FieldingPlayAction = ActionOf<'fieldingPlay'>
export type RunnerMovementAction = ActionOf<'runnerMovement'>
export type BaseRunningAction = ActionOf<'baseRunning'>
export type BatteryEventAction = ActionOf<'batteryEvent'>
export type LineupAction = ActionOf<'lineup'>
export type GameFlowAction = ActionOf<'gameFlow'>
/**
 * Every action field whose cleaner takes a position (`asFielderRef` or
 * `asPosition`), by action type: a dotted path into the action, an array
 * read element by element. `applyAction` refuses an action that names a
 * position outside the game's in any of them.
 */
export const POSITION_FIELDS = {
  ballInPlay: ['fielder'],
  fieldingPlay: ['fielders', 'error'],
  runnerMovement: ['error', 'fielders', 'fieldingRoute.id'],
  lineup: ['position'],
  pitch: ['beforeErrors.error', 'beforeAdvances.error']
} as const

/** The positions an action names in its `POSITION_FIELDS`. */
export function positionsNamed(action: ScoringAction): Position[] {
  const paths: readonly string[] =
    (POSITION_FIELDS as Partial<Record<string, readonly string[]>>)[
      action.type
    ] ?? []
  const named: Position[] = []
  const visit = (value: unknown, path: readonly string[]): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item, path)
    } else if (path.length === 0) {
      if (isPosition(value)) named.push(value)
    } else if (value != null && typeof value === 'object') {
      visit((value as Record<string, unknown>)[path[0]], path.slice(1))
    }
  }
  for (const path of paths) visit(action, path.split('.'))
  return named
}

export type ScoringAction =
  | PitchAction
  | BallInPlayAction
  | ResultAction
  | FieldingPlayAction
  | RunnerMovementAction
  | BaseRunningAction
  | BatteryEventAction
  | LineupAction
  | GameFlowAction

/** A fielder field with every stand-in left out: ids only. */
type ById<T> =
  T extends ReadonlyArray<infer U>
    ? Array<ById<U>>
    : T extends { id: FielderRef }
      ? Omit<T, 'id'> & { id: number }
      : Exclude<T, Position>
/**
 * An action with every fielder named by his id. Dictation writes these: a
 * spoken position resolves to whoever plays it (`untaggedAction`), never to
 * a stand-in, which only the scorer's tap on an empty position names.
 */
export type ByIdAction<A> = A extends unknown
  ? {
      [K in keyof A]: K extends
        'fielder' | 'error' | 'fielders' | 'fieldingRoute'
        ? ById<A[K]>
        : A[K]
    }
  : never
export type DictatedAction = ByIdAction<ScoringAction>
/** Whether every fielder an action names is a player, as dictation's are. */
export function namesFieldersById(
  action: ScoringAction
): action is ScoringAction & DictatedAction {
  const refs: unknown[] = []
  if ('fielder' in action) refs.push(action.fielder)
  if ('error' in action) refs.push(action.error)
  if ('fielders' in action) refs.push(...(action.fielders ?? []))
  if ('fieldingRoute' in action)
    refs.push(...(action.fieldingRoute ?? []).map(hop => hop.id))
  return !refs.some(isPosition)
}
export type DictatedBallInPlay = ByIdAction<BallInPlayAction>
export type DictatedRunnerMovement = ByIdAction<RunnerMovementAction>

export interface Problem {
  code:
    | 'unknownAction'
    | 'malformed'
    | 'notNow'
    | 'illegal'
    | 'unknownPlayer'
    | 'gameOver'
  message: string
}

/** Checks one action, or says why it is not one. Never throws. */
export function cleanAction(
  raw: unknown
): { action: ScoringAction } | { problem: Problem } {
  const type =
    raw != null && typeof raw === 'object'
      ? (raw as { type?: unknown }).type
      : undefined
  if (
    typeof type !== 'string' ||
    !(ACTION_TYPES as readonly string[]).includes(type)
  )
    return {
      problem: {
        code: 'unknownAction',
        message: `Unknown action ${JSON.stringify(type ?? null)}`
      }
    }
  try {
    const action = withoutUndefined(
      actionCleaners[type as ActionType](raw)
    ) as ScoringAction
    // Only a foul has somewhere it went: any other pitch keeps its call and
    // drops the place, as a bad optional field is dropped elsewhere.
    if (
      action.type === 'pitch' &&
      action.call !== 'F' &&
      (action.direction != null || action.depth != null)
    ) {
      const { direction: _direction, depth: _depth, ...pitch } = action
      return { action: pitch }
    }
    return { action }
  } catch (error) {
    return {
      problem: {
        code: 'malformed',
        message: `${type}: ${error instanceof Error ? error.message : String(error)}`
      }
    }
  }
}

/**
 * Checks the action a dictation model called for: a tool's name and its
 * input, as `toolSchema()` offers them. Only the scoring screen says the
 * scorer set a launch angle himself, so a dictated ball in play loses
 * `launchAngleDragged`, whatever the model sent: its angle stays an estimate.
 * A dictated end of the half is a new one, so it keeps the at-bat in progress
 * (`spokenAction`).
 */
export function dictatedAction(
  name: string,
  input: unknown
): { action: ScoringAction } | { problem: Problem } {
  const cleaned = cleanAction(
    input != null && typeof input === 'object'
      ? { ...input, type: name }
      : { type: name }
  )
  if ('problem' in cleaned) return cleaned
  // Only a witnessed chain decision can associate an earlier error with a pitch.
  if (cleaned.action.type === 'pitch') {
    const { beforeErrors, beforeAdvances, retainPitchFor, ...action } =
      cleaned.action
    return { action }
  }
  if (cleaned.action.type === 'runnerMovement') {
    const { betweenPitches, ...action } = cleaned.action
    return { action }
  }
  if (cleaned.action.type !== 'ballInPlay') return spokenAction(cleaned)
  const { launchAngleDragged, ...action } = cleaned.action
  return { action }
}

/**
 * How this engine folds a game's log into plays, apart from the socket's wire
 * version (`GAME_SOCKET_PROTOCOL`). A phone stamps each save it queues with
 * it, and a save queued under an older one is played again or judged before
 * it is sent (`Outbox`). Raise it only when an older engine would fold some
 * log into plays at other indexes or with other results. 4: an end of the
 * half can keep its at-bat (`keepAtBat`). 5 reads explicit pitcher resets,
 * selected batting slots and their pinch-hit replacement relationship. 6
 * keeps decisions tied to an earlier chain pitch (`RUNNER_CHAIN_SINCE`). 7
 * files the batter's row on a fielder's choice whose putout made the third
 * out. 8 keeps the runners on an override that leaves out the bases
 * (`keepBases`). 9 plays a game by its rules: the count, two-strike calls, a
 * hit batter as a ball or strike, bunts, illegal pitches, the home-run and run
 * limits, the extra-inning runner the rules place, and whom he is charged to,
 * and the automatic outs of empty spots in the order.
 */
export const FOLD_VERSION = 9

/** The first fold that preserves decisions tied to an earlier chain pitch. */
export const RUNNER_CHAIN_SINCE = 6
export const RUNNER_CHAIN_FEATURE = 'runner-chain-v1'
export function usesRunnerChain(
  actions: unknown,
  requiredFeatures?: unknown
): boolean {
  if (
    Array.isArray(requiredFeatures) &&
    requiredFeatures.includes(RUNNER_CHAIN_FEATURE)
  )
    return true
  if (!Array.isArray(actions)) return false
  // An earlier writer could reference a non-latest error before the action
  // carried an explicit marker. The preceding fold checked the last charge.
  let lastCharge: Record<string, unknown> | undefined
  for (const action of actions) {
    if (action == null || typeof action !== 'object') continue
    const raw = action as Record<string, unknown>
    if (raw.type === 'pitch') {
      lastCharge = undefined
      if (
        [raw.beforeErrors, raw.beforeAdvances, raw.retainPitchFor].some(
          value => Array.isArray(value) && value.length > 0
        )
      )
        return true
    }
    if (raw.type !== 'runnerMovement') continue
    if (
      raw.betweenPitches === true ||
      raw.pitchReference != null ||
      raw.advanceEvent != null ||
      raw.earlierError === true
    )
      return true
    if (raw.error == null) continue
    if (raw.errorEvent == null) lastCharge = raw
    else if (
      lastCharge != null &&
      (raw.error !== lastCharge.error || raw.reason !== lastCharge.reason)
    )
      return true
  }
  return false
}

/** The fold that first read an end of the half that keeps its at-bat. */
export const KEEPS_AT_BAT_SINCE = 4
/** Explicit pitcher resets and batting-slot overrides. */
export const OVERRIDE_SLOTS_SINCE = 5
/** The fold that first files the batter's row on a third-out fielder's choice. */
export const THIRD_OUT_CHOICE_SINCE = 7
/** The fold that first keeps the runners on an override without bases. */
export const KEEPS_BASES_SINCE = 8
export const KEPT_BASES_FEATURE = 'kept-bases-v1'
export const DEFERRED_LINEUPS_FEATURE = 'deferred-lineups-v1'
export const LIVE_SCORING_FEATURE = 'live-scoring-v1'
/** Every scoring record this build can replay, as its header names them. */
export const SCORING_FEATURES = [
  DEFERRED_LINEUPS_FEATURE,
  LIVE_SCORING_FEATURE,
  RUNNER_CHAIN_FEATURE,
  KEPT_BASES_FEATURE
].join(',')
/** The fold that first played a game by its rules. */
export const GAME_RULES_SINCE = 9

/**
 * Whether `action` is an end of the half that keeps the at-bat in progress:
 * one the End half button, dictation and a repair of an older game mark
 * (`keepAtBat`). It reads a stored action as well as a cleaned one.
 */
export function keepsAtBat(action: unknown): boolean {
  if (action == null || typeof action !== 'object') return false
  const { type, kind, keepAtBat } = action as Record<string, unknown>
  return type === 'gameFlow' && kind === 'endHalf' && keepAtBat === true
}

/**
 * Whether `action` is an override that keeps the runners because it leaves
 * out the bases (`keepBases`). It reads a stored action as well as a cleaned
 * one.
 */
export function usesKeptBases(action: unknown): boolean {
  if (action == null || typeof action !== 'object') return false
  const { type, kind, keepBases, bases } = action as Record<string, unknown>
  return (
    type === 'gameFlow' &&
    kind === 'override' &&
    keepBases === true &&
    bases == null
  )
}

/**
 * Corrections requiring fold 5. A missing pitcher is ambiguous without folding
 * prior plays: older folds refused it when the resolved mound was empty.
 * Reads and queued writes conservatively use the same compatibility boundary.
 */
export function usesOverrideSlots(action: unknown): boolean {
  if (action == null || typeof action !== 'object') return false
  const value = action as Record<string, unknown>
  return (
    (value.type === 'gameFlow' &&
      value.kind === 'override' &&
      (value.clearPitcher === true ||
        value.batterIndex != null ||
        value.pitcher == null)) ||
    (value.type === 'lineup' &&
      value.kind === 'roster' &&
      value.setup != null &&
      value.replaces != null)
  )
}

/**
 * Whether `action` is one only fold 9 reads: a pitch that hit the batter
 * with his own ball (`U`), a hit batter's strike zone (`inZone`), an illegal
 * pitch, or a runner's reason only a game rule allows (`RULE_REASONS`). It
 * reads a stored action as well as a cleaned one.
 */
export function usesGameRules(action: unknown): boolean {
  if (action == null || typeof action !== 'object') return false
  const value = action as Record<string, unknown>
  return (
    (value.type === 'pitch' && value.call === 'U') ||
    (value.type === 'result' && value.inZone !== undefined) ||
    (value.type === 'batteryEvent' && value.kind === 'illegal_pitch') ||
    (value.type === 'runnerMovement' &&
      (RULE_REASONS as readonly unknown[]).includes(value.reason))
  )
}

/**
 * A cleaned action a scorer said, as the game takes it from the screen: an
 * end of the half keeps the at-bat in progress (`keepAtBat`), as the End half
 * button's does, and an override that leaves out the bases keeps the runners
 * (`keepBases`). Dictation's server interpreter and `dictatedAction` both
 * read a model's calls through it.
 */
export function spokenAction<
  T extends { action: ScoringAction } | { problem: Problem }
>(cleaned: T): T {
  if ('problem' in cleaned) return cleaned
  const action = cleaned.action
  if (action.type !== 'gameFlow') return cleaned
  if (action.kind === 'endHalf')
    return { ...cleaned, action: { ...action, keepAtBat: true } }
  if (action.kind === 'override' && action.bases == null)
    return { ...cleaned, action: { ...action, keepBases: true } }
  return cleaned
}

/** The fields of an action that name one player, and those that name several. */
const PLAYER_FIELDS = [
  'fielder',
  'error',
  'runner',
  'nextBatter',
  'player',
  'replaces',
  'batter',
  'pitcher'
]
const PLAYERS_FIELDS = [
  'fielders',
  'order',
  'bases',
  'runners',
  'retainPitchFor'
]
/** The fields that may name an empty position's stand-in (`FielderRef`). */
const STAND_IN_FIELDS = new Set(['fielder', 'error', 'fielders'])

/**
 * Each player an action names, through `each`, field by field: a runner of a
 * battery event's advances too. A null among `bases` is an empty base.
 * With `keepPositions`, a fielder named by his position (a stand-in at an
 * empty position, as a stored action holds it) passes through untouched:
 * it is no player id. Dictation leaves it off, so a spoken position still
 * resolves to whoever plays there.
 */
export function mapPlayers(
  raw: Record<string, unknown>,
  each: (value: unknown, field: string) => unknown,
  options: { keepPositions?: boolean } = {}
): Record<string, unknown> {
  const keep = options.keepPositions === true
  const map = (value: unknown, field: string): unknown =>
    keep && STAND_IN_FIELDS.has(field) && isPosition(value)
      ? value
      : each(value, field)
  const out: Record<string, unknown> = { ...raw }
  for (const field of PLAYER_FIELDS)
    if (out[field] != null) out[field] = map(out[field], field)
  for (const field of PLAYERS_FIELDS)
    if (Array.isArray(out[field]))
      out[field] = (out[field] as unknown[]).map(value =>
        value == null || value === EMPTY_SPOT ? value : map(value, field)
      )
  if (out.choiceCall != null && typeof out.choiceCall === 'object')
    out.choiceCall = mapPlayers(
      out.choiceCall as Record<string, unknown>,
      each,
      options
    )
  for (const field of ['advances', 'beforeErrors', 'beforeAdvances']) {
    const parts = out[field]
    if (Array.isArray(parts))
      out[field] = parts.map((item: unknown) =>
        item != null && typeof item === 'object'
          ? mapPlayers(item as Record<string, unknown>, each, options)
          : item
      )
  }
  if (Array.isArray(out.fieldingRoute))
    out.fieldingRoute = out.fieldingRoute.map((step: unknown) => {
      if (step == null || typeof step !== 'object') return step
      const held = step as Record<string, unknown>
      return held.id == null ? step : { ...held, id: map(held.id, 'fielders') }
    })
  return out
}

/**
 * A call with each player left blank — `""` or only spaces — taken as no
 * player: the field is left out, a chain of fielders loses that entry, and a
 * chain of nothing but blanks is left out.
 * A blank slot in a batting order stays, for the unknown-player check: an
 * order is not shortened silently.
 */
export function withoutBlankPlayers(
  raw: Record<string, unknown>
): Record<string, unknown> {
  const blank = (value: unknown): boolean =>
    typeof value === 'string' && value.trim() === ''
  const out: Record<string, unknown> = Object.fromEntries(
    Object.entries(raw).filter(
      ([field, value]) => !PLAYER_FIELDS.includes(field) || !blank(value)
    )
  )
  if (Array.isArray(out.fielders)) {
    const fielders = (out.fielders as unknown[]).filter(value => !blank(value))
    // A chain of blanks is no chain: left out, as a blank fielder is.
    if (fielders.length > 0) out.fielders = fielders
    else delete out.fielders
  }
  return out
}

/** The fields of an action that name a fielder: his tag, or his position. */
const FIELDER_FIELDS = ['fielder', 'error', 'fielders']

/** What a dictated action is to the scorer, for a call left out. */
const SAID_ACTIONS: Readonly<Record<string, string>> = {
  pitch: 'the pitch',
  ballInPlay: 'the ball in play',
  result: 'the result',
  fieldingPlay: 'the error',
  runnerMovement: "the runner's move",
  baseRunning: "the runner's play",
  steal: 'the steal',
  caught_stealing: 'the caught stealing',
  pickoff: 'the pickoff',
  pickoff_safe: 'the pickoff throw',
  defensive_indifference: "the runner's advance",
  batteryEvent: 'the wild pitch, passed ball or balk',
  wild_pitch: 'the wild pitch',
  passed_ball: 'the passed ball',
  balk: 'the balk',
  lineup: 'the lineup change',
  gameFlow: 'the game change'
}

/** Who a player field names, to the scorer. */
const SAID_FIELDS: Readonly<Record<string, string>> = {
  fielder: 'the fielder',
  error: 'the fielder charged with the error',
  fielders: 'a fielder',
  runner: 'the runner',
  nextBatter: 'the next batter',
  player: 'the player',
  replaces: 'the player leaving',
  batter: 'the batter',
  pitcher: 'the pitcher',
  order: 'a batter in the order',
  bases: 'a runner on base'
}

/**
 * A dictated action with its players' tags read back as their ids, before it
 * is cleaned. A model names a player only by a tag `game` gives, and a
 * fielder by his tag or by the position `fielding` gives him (`LF`, "the left
 * fielder"): anything else — a tag of nobody in the game, a number, a
 * position for a runner, or a whole setup (which names players by id) — is a
 * problem, never a guess. A problem says, as the scorer reads it, what was
 * left out and why, and never repeats a tag.
 */
export function untaggedAction(
  raw: Record<string, unknown> & { type: string },
  game: ReadonlySet<number>,
  fielding: ReadonlyMap<string, number> = new Map()
): { raw: Record<string, unknown> } | { problem: Problem } {
  // No action at all: the cleaner says so.
  if (!(ACTION_TYPES as readonly string[]).includes(raw.type)) return { raw }
  const kind = typeof raw.kind === 'string' ? SAID_ACTIONS[raw.kind] : undefined
  const what =
    raw.type === 'baseRunning' || raw.type === 'batteryEvent'
      ? (kind ?? SAID_ACTIONS[raw.type])
      : SAID_ACTIONS[raw.type]
  if (raw.setup != null)
    return {
      problem: {
        code: 'malformed',
        message: `${what} — a whole game setup is never dictated`
      }
    }
  let unknown: { value: unknown; field: string } | undefined
  const untagged = mapPlayers(raw, (value, field) => {
    const said = typeof value === 'string' ? value : undefined
    let id = said == null ? undefined : idOfWrittenTag(said)
    if (id == null && said != null && FIELDER_FIELDS.includes(field)) {
      const position = positionSaid(said)
      id = position == null ? undefined : fielding.get(position)
    }
    if (id != null && game.has(id)) return id
    unknown ??= { value, field }
    return value
  })
  if (unknown == null) return { raw: untagged }
  const who = SAID_FIELDS[unknown.field]
  const { value } = unknown
  // A tag, which the scorer never reads, is not repeated to him.
  const shown =
    (typeof value === 'string' &&
      value.trim() !== '' &&
      idOfWrittenTag(value) == null) ||
    typeof value === 'number'
      ? ` ${JSON.stringify(value)}`
      : ''
  return {
    problem: {
      code: 'unknownPlayer',
      message: `${what} — ${who}${shown} is no player in the game`
    }
  }
}

/** An action as a model reads it back: each player by his tag. */
export function taggedAction(action: ScoringAction): Record<string, unknown> {
  return mapPlayers(action, value =>
    typeof value === 'number' ? tagOf(value) : value
  )
}

/** Interpreter tags are slots; only the saved order gives them a persistent identity. */
export function actionFromTagSlots(
  action: ScoringAction,
  order: readonly number[]
): ScoringAction {
  const mapped = mapPlayers(
    action,
    value => {
      if (
        typeof value !== 'number' ||
        !Number.isSafeInteger(value) ||
        value < 0 ||
        order[value] == null
      )
        throw new Error('Unknown player tag')
      return order[value]
    },
    { keepPositions: true }
  )
  const result = cleanAction(mapped)
  if ('problem' in result) throw new Error(result.problem.message)
  return result.action
}

export function destinationBase(to: Destination): number {
  return DESTINATIONS.indexOf(to)
}
export function baseDestination(base: number): Destination {
  return DESTINATIONS[Math.max(0, Math.min(4, base))]
}

export interface JsonSchema {
  type?: string
  enum?: readonly unknown[]
  anyOf?: JsonSchema[]
  minimum?: number
  items?: JsonSchema
  properties?: Record<string, JsonSchema>
  required?: string[]
  description?: string
  additionalProperties?: boolean
}
export interface Tool {
  name: ActionType
  description: string
  input_schema: JsonSchema
}

// A player by his tag (`playerTags.ts`), never a number: a model handed
// players by number sent a jersey or a base for one.
const TAG =
  "the player's tag from GAME, like KT4; never a jersey or base number"
const id = (description: string): JsonSchema => ({
  type: 'string',
  description: `${description}: ${TAG}`
})
const ids = (description: string): JsonSchema => ({
  type: 'array',
  items: { type: 'string' },
  description: `${description}: each ${TAG}`
})
const oneOf = (values: readonly string[], description: string): JsonSchema => ({
  type: 'string',
  enum: values,
  description
})
const point: JsonSchema = {
  type: 'object',
  properties: { x: { type: 'number' }, z: { type: 'number' } },
  required: ['x', 'z']
}
function tool(
  name: ActionType,
  description: string,
  properties: Record<string, JsonSchema>,
  required: string[] = []
): Tool {
  return {
    name,
    description,
    input_schema: {
      type: 'object',
      properties,
      required,
      additionalProperties: false
    }
  }
}

const GAME_FLOW_DESCRIPTION =
  'Close the play, end the half inning or the game, place a runner, or correct the game state.'

/**
 * One tool per action, for a dictation model to call. Every enum comes from
 * the list the cleaners check against, narrowed to what the game's rules
 * allow. The tool's input is the action without its `type`, which is the
 * tool's name.
 */
export function toolSchema(rules: GameRulesForGame): Tool[] {
  const game = rules.rules
  // A batter hit by his own ball is a call only where the rules count it.
  const ownBall = game.ownBallStrikeWithTwoStrikes
  const off: readonly string[] = ruledOut(game)
  const baseRunning = BASE_RUNNING_KINDS.filter(
    kind => !off.includes(BASE_RUNNING_PLAYS[kind])
  )
  const battery: BatteryKind[] = [
    ...(game.wildPitchPassedBall
      ? (['wild_pitch', 'passed_ball'] as const)
      : []),
    game.infraction === 'balk' ? 'balk' : 'illegal_pitch'
  ]
  const tools = [
    tool(
      'pitch',
      'A pitch that was not put in play.',
      {
        call: oneOf(
          ownBall ? PITCH_CALLS : PITCH_CALLS.filter(call => call !== 'U'),
          `B ball, C called strike, S swinging strike, F foul, T foul tip, L foul bunt${ownBall ? ', U batter hit by his own batted ball' : ''}`
        ),
        direction: oneOf(
          FOUL_SIDES,
          'For a foul F only, the side it went: see WHERE THE BALL WENT'
        ),
        depth: oneOf(
          FOUL_DEPTHS,
          'For a foul F only, how far it went: see WHERE THE BALL WENT'
        ),
        ...PITCH_DATA_TOOL_FIELDS
      },
      ['call']
    ),
    tool(
      'ballInPlay',
      'The batter put the ball in play. Follow it with a result.',
      {
        contact: oneOf(CONTACTS, 'A full swing or a bunt'),
        trajectory: oneOf(TRAJECTORIES, 'How the ball left the bat'),
        launchAngle: { type: 'number', description: 'Degrees, when known' },
        location: point,
        fielder: id('The fielder who first handled the ball'),
        direction: oneOf(
          DIRECTIONS,
          'Where the ball went when the scorer says: left, left center, center, right center or right field'
        ),
        homeRunKind: oneOf(HOME_RUN_KINDS, 'For a home run'),
        landingHeight: { type: 'number' },
        depth: oneOf(
          DEPTHS,
          'How far the ball went, only when the words say it: see WHERE THE BALL WENT'
        ),
        distanceFeet: {
          type: 'number',
          description: 'Feet the ball traveled, only when a distance is said'
        },
        ...PITCH_DATA_TOOL_FIELDS
      },
      ['contact']
    ),
    tool(
      'result',
      game.droppedThirdStrike
        ? 'What the plate appearance came to. strikeout here means a dropped third strike only — strike three the catcher did not hold — and is refused unless there are two strikes and first base is empty or two out. An ordinary strikeout is the pitch that makes strike three, and a walk is the pitch that makes ball four; the game records both from the pitch.'
        : 'What the plate appearance came to. A strikeout is the pitch that makes strike three, and a walk is the pitch that makes ball four; the game records both from the pitch.',
      {
        eventType: oneOf(
          game.droppedThirdStrike
            ? RESULT_TYPES
            : RESULT_TYPES.filter(type => type !== 'strikeout'),
          'The outcome'
        ),
        outBy: oneOf(
          DICTATED_OUT_KINDS,
          'For field_out: thrown out, caught, or interference'
        ),
        base: oneOf(BASES, 'For manual_placement: where the batter was put'),
        foulCaught: { type: 'boolean', description: 'A caught foul ball' },
        ...(game.hitBatter === 'ballOrStrike'
          ? {
              inZone: {
                type: 'boolean',
                description:
                  'For hit_by_pitch: the pitch that hit the batter was in his strike zone, so it counts a strike; otherwise it counts a ball. Not pitchLocation.inZone'
              }
            }
          : {})
      },
      ['eventType']
    ),
    tool(
      'fieldingPlay',
      'Charges an error, and is refused at any other time: only after a result of field_error, name the fielders who handled the ball in order and the one charged. It does not record who fielded a hit or made a throw — ballInPlay names the fielder, and runnerMovement names the fielders of a putout.',
      {
        fielders: ids('Fielders in the order they handled the ball'),
        error: id('The fielder charged with an error'),
        errorKind: oneOf(ERROR_KINDS, 'Fielding or throwing error'),
        locations: { type: 'array', items: point }
      },
      ['fielders', 'error']
    ),
    tool(
      'runnerMovement',
      "A runner's fate: safe at a base, or out. A hit already moves the batter and every runner forward by its bases — a double, two — and a caught ball already retires the batter; naming a runner where the play already put him is refused. Use it for what the play did not do: a runner who stopped short, went further, or was put out; a runner the hit sent home, to say he scored (to home) or was out there; and the batter when he was thrown or tagged out, to credit the fielders.",
      {
        runner: id('The runner'),
        to: oneOf(DESTINATIONS, 'Where the runner ended up or was put out'),
        out: { type: 'boolean', description: 'The runner was put out' },
        reason: oneOf(reasonsUnder(SPOKEN_RUNNER_REASONS, game, true), 'Why'),
        fielders: ids(
          "For an out: the fielders who handled the ball, last one made the putout. For the Safe batter on a fielder's choice: the remaining relay, including late throws, starting with the current ball holder. These Safe throws award no putout or assist."
        ),
        locations: { type: 'array', items: point },
        runnerLocation: point
      },
      ['runner', 'to']
    ),
    tool(
      'baseRunning',
      'A runner acted on his own between pitches.',
      {
        kind: oneOf(baseRunning, 'What the runner did'),
        runner: id('The runner'),
        to: oneOf(
          DESTINATIONS,
          'The base he went for; for a pickoff, the base he was picked off at'
        ),
        fielders: ids('For an out: the fielders involved, putout last')
      },
      ['kind', 'runner']
    ),
    tool(
      'batteryEvent',
      batteryDescription(battery),
      {
        kind: oneOf(battery, 'What happened'),
        ...(game.wildPitchPassedBall
          ? {
              advances: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    runner: id('The runner'),
                    to: { type: 'string', enum: DESTINATIONS }
                  },
                  required: ['runner', 'to']
                }
              }
            }
          : {})
      },
      ['kind']
    ),
    tool(
      'lineup',
      'A change to a batting order, a position, or the players in the game. A pinch runner is kind pinchRunner: the side at bat, the base of the runner he runs for, and the player coming in, who takes that base.',
      {
        kind: oneOf(
          // A spot is left empty from the roster, never by voice.
          LINEUP_KINDS.filter(kind => kind !== 'vacate'),
          'What changed: substitute puts player in for replaces; pinchRunner puts player on base in place of the runner there; runner does the same and leaves the batting order as it is'
        ),
        side: oneOf(['away', 'home'], 'Which team'),
        order: ids('For battingOrder: the whole order'),
        position: oneOf(
          positionsFor(rules.rules),
          'For position and substitute'
        ),
        player: id('The player placed, added or brought in'),
        replaces: id('For substitute: the player leaving'),
        base: oneOf(
          BASES,
          'For pinchRunner and runner: the base of the runner he runs for'
        ),
        name: { type: 'string', description: 'For addPlayer' },
        jersey: { type: 'string', description: 'For addPlayer' },
        batSide: oneOf(['L', 'R'], 'For batterSide')
      },
      ['kind']
    ),
    tool(
      'gameFlow',
      `${GAME_FLOW_DESCRIPTION} An override corrects only the fields it sends; the runners stay unless it sends bases or changes the half inning.`,
      {
        kind: oneOf(
          // Playing on past the run-ahead rule is asked on the screen.
          GAME_FLOW_KINDS.filter(kind => kind !== 'dismissRunAhead'),
          'What to do'
        ),
        runner: id('For placeRunner'),
        base: oneOf(BASES, 'For placeRunner'),
        outs: {
          type: 'number',
          enum: [0, 1, 2],
          description: 'For override: the outs there should be'
        },
        bases: {
          type: 'array',
          items: { anyOf: [{ type: 'string' }, { type: 'null' }] },
          description:
            'For override, only to change who is on base: the tags of the runners on first, second and third, null for an empty base. Leave it out to keep the runners where they are; [null, null, null] clears them'
        }
      },
      ['kind']
    )
  ]
  // With every kind of base running turned off, there is no tool for it.
  return baseRunning.length > 0
    ? tools
    : tools.filter(tool => tool.name !== 'baseRunning')
}

/** The More menu's and the runner reasons' name for each kind of base running. */
const BASE_RUNNING_PLAYS: Record<BaseRunningKind, string> = {
  steal: 'Steal',
  caught_stealing: 'Caught Stealing',
  pickoff: 'Picked Off',
  pickoff_safe: 'Safe from Pickoff',
  defensive_indifference: 'Defensive Indifference'
}

const BATTERY_NAMES: Record<BatteryKind, string> = {
  wild_pitch: 'a wild pitch',
  passed_ball: 'a passed ball',
  balk: 'a balk',
  illegal_pitch: 'an illegal pitch'
}

/**
 * What the battery tool offers, in words: "A wild pitch, a passed ball or a
 * balk, and where each runner went." for baseball.
 */
function batteryDescription(kinds: readonly BatteryKind[]): string {
  const names = kinds.map(kind => BATTERY_NAMES[kind])
  const listed =
    names.length === 1
      ? names[0]
      : `${names.slice(0, -1).join(', ')} or ${names.at(-1)}`
  const advances = kinds.includes('wild_pitch')
    ? ', and where each runner went'
    : ''
  const illegal = kinds.includes('illegal_pitch')
    ? ' On an illegal pitch the game adds the ball and moves the runners as the rules say.'
    : ''
  return `${listed.charAt(0).toUpperCase()}${listed.slice(1)}${advances}.${illegal}`
}

/**
 * The tools for an app that cannot replay an override that keeps the runners
 * (`KEPT_BASES_FEATURE`): `gameFlow` offers neither `outs` nor `bases`. That
 * app would clear the bases on such an override and save it unmarked.
 */
export function toolsWithoutKeptBases(tools: readonly Tool[]): Tool[] {
  return tools.map(tool => {
    if (tool.name !== 'gameFlow') return tool
    const { outs, bases, ...properties } = tool.input_schema.properties ?? {}
    return {
      ...tool,
      description: GAME_FLOW_DESCRIPTION,
      input_schema: { ...tool.input_schema, properties }
    }
  })
}

function ordinal(n: number): string {
  const tens = n % 100
  if (tens >= 11 && tens <= 13) return `${n}th`
  return `${n}${['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`
}

/**
 * How a player is named to a model: first name and last initial, the way a
 * scorer says it. A full surname belongs to a child and is never put in front
 * of a model — neither the LLM nor the recogniser.
 */
export function shortName(player: {
  fullName: string
  firstName?: string
  lastName?: string
  nameFormat?: PlayerNamePrivacy
  compactName?: string
  compactFormat?: PlayerNamePrivacy
}): string {
  const first = player.firstName?.trim() ?? ''
  const last = player.lastName?.trim() ?? ''
  if (first !== '' && last !== '') return `${first} ${initial(last)}`
  // A label full only for this reader is shortened from the public one.
  if (player.compactName != null)
    return shortName({
      fullName: player.compactName,
      nameFormat: player.compactFormat
    })
  const words = player.fullName
    .trim()
    .split(/\s+/)
    .filter(word => word !== '')
  if (words.length === 0) return first
  if (words.length === 1) return words[0]
  // A label that shows the surname: the whole of it stays out of the prompt,
  // however many words it is.
  if (player.nameFormat === 'full' || player.nameFormat === 'initialLast')
    return `${words[0]} ${initial(words[words.length - 1])}`
  return `${words.slice(0, -1).join(' ')} ${initial(words[words.length - 1])}`
}

/**
 * What a prompt prints: the first name and last initial a reader who may
 * dictate was told (`meta.modelNames`), or `shortName`.
 */
export function modelNameOf(
  state: { meta: { modelNames?: Record<string, string> } },
  player: Parameters<typeof shortName>[0] & { id: number }
): string {
  return state.meta.modelNames?.[player.id] ?? shortName(player)
}

/**
 * What a screen draws. A label in a chosen format is final, whatever else the
 * reader's device holds; otherwise the first name and last initial.
 */
export function drawnName(player: Parameters<typeof shortName>[0]): string {
  return player.nameFormat == null ? shortName(player) : player.fullName.trim()
}
function initial(word: string): string {
  const letter = word.replace(/^[^\p{L}\p{N}]+/u, '').charAt(0)
  return letter === '' ? '' : `${letter.toUpperCase()}.`
}

/** Who bats after the batter now up, for a sentence about two batters. */
function nextBatter(state: GameState): PlayerRef | null {
  const line = state.liveData.linescore
  const { battingOrder: order, battingIndex } =
    state.liveData.boxscore.teams[line.isTopInning ? 'away' : 'home']
  const now = line.offense.batter?.id
  if (now == null || order.length === 0) return null
  // A batter who has left his spot empty finishes his at-bat from it.
  const at = order.includes(now) ? order.indexOf(now) : battingIndex
  const id = [...order.slice(at + 1), ...order.slice(0, at + 1)].find(
    spot => !isEmptySpot(spot)
  )
  if (id == null) return null
  const player = state.gameData.players[id]
  return player == null ? null : { id, fullName: player.fullName }
}

/**
 * What a model is told before it hears the scorer: the situation, and who is
 * where, by short name with the tag the model must use (`playerTags.ts`),
 * never his id. It names no score and no at-bat index, because the model must
 * never echo those back. A game not played by baseball's rules adds them, and
 * the baseball plays they turn off.
 */
export function promptContext(state: GameState): string {
  const line = state.liveData.linescore
  const players = state.gameData.players
  // A scorer names a player by first name or by the number on the shirt.
  const name = (ref: PlayerRef | null): string => {
    if (ref == null) return 'nobody'
    const player = players[ref.id]
    const jersey = player?.jersey.trim() ?? ''
    return `${modelNameOf(state, player ?? ref)}${jersey === '' ? '' : ` #${jersey}`} ${writtenTag(state.meta.tagOrder.indexOf(ref.id))}`
  }
  const batting = line.isTopInning ? 'away' : 'home'
  const fielding = batting === 'away' ? 'home' : 'away'
  const positions = positionsFor(rulesOf(state).rules)
  const lines = [
    `${line.isTopInning ? 'Top' : 'Bottom'} of the ${ordinal(line.currentInning)}, ${line.outs} ${line.outs === 1 ? 'out' : 'outs'}, count ${line.balls}-${line.strikes}.`,
    `${state.gameData.teams[batting].name} batting, ${state.gameData.teams[fielding].name} in the field.`,
    `Batter: ${name(line.offense.batter)}. Pitcher: ${name(line.defense.P ?? null)}.`,
    `On first: ${name(line.offense.first)}. On second: ${name(line.offense.second)}. On third: ${name(line.offense.third)}.`,
    `Next batter: ${name(nextBatter(state))}.`,
    `Fielders: ${positions.map(position => `${position} ${name(line.defense[position] ?? null)}`).join(', ')}.`,
    ...rulesLines(rulesOf(state))
  ]
  return lines.join('\n')
}

/**
 * A game's rules as a model is told them: none for baseball's. Its summary,
 * the away team's home-run limit where it differs from the home team's, and
 * the baseball plays the rules turn off.
 */
function rulesLines(rules: GameRulesForGame): string[] {
  const summary = rulesSummary(rules.rules)
  const off = ruledOut(rules.rules)
  const { home, away } = rules.homeRunLimit
  if (summary === 'Baseball rules' && off.length === 0 && away === home)
    return []
  const awayLimit =
    away === home
      ? ''
      : away == null
        ? ' Away team has no HR limit.'
        : ` Away team HR limit ${away}.`
  return [
    `Rules: ${summary}.${awayLimit}`,
    ...(off.length === 0 ? [] : [`Not in this game: ${off.join(', ')}.`])
  ]
}

/**
 * What the recogniser is biased toward for the at-bat the game is on, in
 * priority order: the batter, the pitcher and the runners — who a scorer is
 * about to name — then the fielders, then everyone else on both rosters, then
 * the two team names, then `DICTATION_TERMS`. Names are short names. No term
 * is empty or longer than the recogniser's 50 characters, and none repeats.
 * The recogniser takes at most 100, and the order is what the caller truncates.
 *
 * A coach passes his side. The list is then that roster only — the players
 * of his who are in the at-bat first, then the rest of his roster — then his
 * team's name, then the same scoring words.
 */
export function keyterms(state: GameState, side?: Side): string[] {
  const line = state.liveData.linescore
  const players = state.gameData.players
  const boxscore = state.liveData.boxscore.teams
  const roster =
    side == null
      ? [...boxscore.away.players, ...boxscore.home.players]
      : boxscore[side].players
  const his = new Set(roster)
  const live: Array<PlayerRef | null | number> = [
    line.offense.batter,
    line.defense.P ?? null,
    line.offense.first,
    line.offense.second,
    line.offense.third,
    ...positionsFor(rulesOf(state).rules).map(
      position => line.defense[position] ?? null
    )
  ]
  const refs = [
    ...live.filter(ref => {
      if (ref == null || side == null) return true
      const id = typeof ref === 'number' ? ref : ref.id
      return his.has(id)
    }),
    ...roster
  ]
  const out: string[] = []
  const seen = new Set<string>()
  const add = (term: string): void => {
    const trimmed = term.trim()
    const key = trimmed.toLowerCase()
    if (trimmed === '' || trimmed.length > 50 || seen.has(key)) return
    seen.add(key)
    out.push(trimmed)
  }
  for (const ref of refs) {
    if (ref == null) continue
    const id = typeof ref === 'number' ? ref : ref.id
    const player = players[id] ?? (typeof ref === 'number' ? undefined : ref)
    if (player != null) add(modelNameOf(state, player))
  }
  if (side == null) {
    add(state.gameData.teams.away.name)
    add(state.gameData.teams.home.name)
  } else add(state.gameData.teams[side].name)
  for (const term of DICTATION_TERMS) add(term)
  return out
}
