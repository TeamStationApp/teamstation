import {
  asArray,
  asBoolean,
  asEither,
  asNull,
  asNumber,
  asObject,
  asOptional,
  asString,
  type Cleaner
} from 'cleaners'

import { asLiteral } from '../asLiteral'
import { DEFAULT_FENCE_DISTANCE_FT } from '../fenceDistance'
import {
  asGameRulesForGame,
  BASEBALL_GAME_RULES,
  type GameRulesForGame
} from '../gameRules/forGame'
import { fieldersOf } from '../gameRules/play'
import type { GameRules } from '../gameRules/types'
import {
  asPlayerNamePrivacy,
  type PlayerNamePrivacy
} from '../playerNamePrivacy'
import { asGumboId } from '../userId'
import { asPitchLocation, type PitchLocation } from './pitchLocation'

/**
 * A game as the scoring library holds it: GUMBO's own `gameData` and
 * `liveData`, with every player named by his persistent numeric scoring id.
 * Nothing here is geometry, timing or presentation.
 */

export const POSITIONS = [
  'P',
  'C',
  '1B',
  '2B',
  'SS',
  '3B',
  'LF',
  'CF',
  'RF'
] as const
/**
 * Every position a game can field: the nine, then softball's short fielder,
 * whom a game fields only when its rules say ten.
 */
export const ALL_POSITIONS = [...POSITIONS, 'SF'] as const
export type Position = (typeof ALL_POSITIONS)[number]
export function isPosition(raw: unknown): raw is Position {
  return ALL_POSITIONS.includes(raw as Position)
}
/** The positions a game (or a team) fields under its rules. */
export function positionsFor(rules: GameRules): readonly Position[] {
  return ALL_POSITIONS.slice(0, fieldersOf(rules))
}
/**
 * The positions a record holds: the nine, then SF where it has a key for
 * it. A copy made through it keeps a baseball record's nine keys.
 */
export function positionsIn(defense: object): readonly Position[] {
  return ALL_POSITIONS.filter(
    (position, index) => index < POSITIONS.length || position in defense
  )
}
export function asPosition(raw: unknown): Position {
  if (!isPosition(raw)) throw new TypeError('Expected a fielding position')
  return raw
}
export type Side = 'away' | 'home'
export type BatSide = 'R' | 'L'

export function asSessionId(raw: unknown): number {
  const id = asNumber(raw)
  if (!Number.isSafeInteger(id) || id < 0)
    throw new Error('Invalid local player id')
  return id
}

/**
 * An empty spot in a batting order: a side short of a full lineup, under
 * rules that take an automatic out each time the spot comes up. It stands
 * only in an order, never among a side's players or its fielders, and an
 * order may hold several.
 */
export const EMPTY_SPOT = -1
export const isEmptySpot = (id: number | null | undefined): boolean =>
  id === EMPTY_SPOT
/** The last play somebody made: an empty spot's automatic out is nobody's. */
export function lastPlayed(plays: readonly GamePlay[]): GamePlay | undefined {
  return plays.findLast(play => play.result.eventType !== 'ts_automatic_out')
}
/** A place in a batting order: a player, or an empty spot. */
export function asBattingSpot(raw: unknown): number {
  return raw === EMPTY_SPOT ? EMPTY_SPOT : asSessionId(raw)
}

/**
 * `asEither(asNull, cleaner)` that does not throw and catch for every value
 * that is not null. A record's setup and every play opened hold dozens of
 * them, and the exceptions were a third of what a save cost in a long game.
 */
const asNullable =
  <T>(cleaner: Cleaner<T>): Cleaner<T | null> =>
  raw =>
    raw === null ? null : cleaner(raw)

/**
 * A fielder in an action or a play: his scoring id, or, for a position nobody
 * is playing, that position. The scorer can play a ball with a stand-in at an
 * empty position, and nobody is credited for what the stand-in did.
 */
export type FielderRef = number | Position
export function asFielderRef(raw: unknown): FielderRef {
  if (isPosition(raw)) return raw
  return asSessionId(raw)
}

const asPoint = asObject({ x: asNumber, z: asNumber })
export type Point = ReturnType<typeof asPoint>

/** A scorer-confirmed destination during a fielder's choice relay. */
interface ChoiceCall {
  runner: number
  to: number
  putout?: number
  location: Point
}
const choiceCallFields = {
  runner: asSessionId,
  to: asNumber,
  putout: asOptional(asNumber),
  location: asPoint
}
export const asChoiceCall: Cleaner<ChoiceCall> = asObject(choiceCallFields)
const asChoiceRelay = asArray(asObject({ id: asFielderRef, point: asPoint }))
const asAnsweredChoice = asObject({
  route: asChoiceRelay,
  calls: asArray(
    asObject({
      ...choiceCallFields,
      replaced: asOptional(asBoolean),
      outsBefore: asOptional(asNumber)
    })
  )
})

export const asPlayerRef = asObject({ id: asSessionId, fullName: asString })
export type PlayerRef = ReturnType<typeof asPlayerRef>

/**
 * The stand-in for a team that pitches to itself: a reserved scoring id no
 * real player has (saved setups take ids above 0). Only a game whose rules do
 * not fold like Baseball may put it at P. Runners who reach against it are
 * charged to the fielding team, not to a pitcher, and it has no pitch count
 * and no pitching line.
 */
export const SELF_PITCH_ID = 0
export const SELF_PITCH: PlayerRef = { id: SELF_PITCH_ID, fullName: 'Team' }

/** Whether who a side's defense, or the field's copy of it, holds is the stand-in. */
export const isSelfPitch = (id: number | null | undefined): boolean =>
  id === SELF_PITCH_ID
const asCount = asObject({ balls: asNumber, strikes: asNumber, outs: asNumber })
type CreditKind =
  | 'f_assist'
  | 'f_putout'
  | 'f_fielded_ball'
  | 'f_fielding_error'
  | 'f_throwing_error'
/** A fielding credit. A stand-in at an empty position credits nobody. */
export interface RunnerCredit {
  player?: PlayerRef
  credit: CreditKind
  position: string
}
const asCredit: Cleaner<RunnerCredit> = asObject({
  player: asOptional(asPlayerRef),
  credit: asLiteral(
    'f_assist',
    'f_putout',
    'f_fielded_ball',
    'f_fielding_error',
    'f_throwing_error'
  ),
  position: asString
})
/**
 * One fielder of a route: the player, or, for a stand-in at an empty
 * position, that position alone.
 */
export interface RouteHop {
  player?: PlayerRef
  position?: Position
  location: Point
}
/** The fielder a route hop names: his id, or a stand-in's position. */
export function hopFielder(hop: RouteHop): FielderRef | undefined {
  return hop.player?.id ?? hop.position
}
const asRoute: Cleaner<RouteHop[]> = asArray(
  asObject({
    player: asOptional(asPlayerRef),
    position: asOptional(asPosition),
    location: asPoint
  })
)

/**
 * A pitch's `pitchData` as the scorer gives it: its speed, its zone, and
 * where he said it crossed the plate. Gumbo writes much more there, all of it
 * measured, so TeamStation writes no more.
 */
export interface PitchData {
  startSpeed?: number
  zone?: number
  location?: PitchLocation
}

/** Runners whose advance on one fielding error was called before a later pitch. */
const chainError = asObject({
  /** Event count at the first reservation made by this chain. */
  chainStart: asOptional(asSessionId),
  runners: asArray(asSessionId),
  error: asFielderRef,
  reason: asLiteral('Throwing Error', 'Fielding Error'),
  event: asOptional(asSessionId)
})

export const asChainError: Cleaner<Optional<ReturnType<typeof chainError>>> =
  chainError

/** A reserved between-pitches event, claimed once the lead runner clears the base. */
const chainAdvance = asObject({
  chainStart: asOptional(asSessionId),
  runners: asArray(asSessionId),
  error: asOptional(asFielderRef),
  reason: asLiteral(
    'Throwing Error',
    'Fielding Error',
    'Steal',
    'Defensive Indifference',
    'Other'
  ),
  event: asOptional(asSessionId)
})
export const asChainAdvance: Cleaner<
  Optional<ReturnType<typeof chainAdvance>>
> = chainAdvance

/** One pitch or action of a play, in Gumbo's shape. */
export interface PlayEvent {
  index: number
  isPitch: boolean
  type: string
  details: {
    description: string
    /** A pitch's call code, or the engine's own name for an action. */
    code: string
    /** The umpire's call on a pitch, as Gumbo writes it. */
    call?: { code: string; description: string }
    /** The kind of pitch the scorer named: MLB's code and description. */
    type?: { code: string; description: string }
    /** The pitch was put in play. */
    isInPlay?: boolean
    /** The runner entry a runner's action wrote, just before it. */
    runnerEntry?: number
    /** Where a player who changed position played before. */
    fromPosition?: string
  }
  /** A lineup change, which does not begin a play. */
  isSubstitution?: boolean
  /** A lineup change's position: `P` to `RF`, or `PH` and `PR`. */
  position?: string
  /** A lineup change's place in the order as MLB writes it, `601`. */
  battingOrder?: string
  /** The player a lineup change took out of the order or off the field. */
  replacedPlayer?: PlayerRef
  /** A change of batting order: each man it moves and where he now bats. */
  moved?: Array<{ player: PlayerRef; bats: number }>
  /** After a pitch, the count it left; the in-play pitch keeps its own. */
  count: { balls: number; strikes: number; outs: number }
  /**
   * What the scorer said of a pitch itself: its speed in mph, to a tenth, its
   * MLB zone, and where it crossed the plate. Each is present only when he
   * gave it, in range.
   */
  pitchData?: PitchData
  player: PlayerRef
  /**
   * On a runner's action, the pitcher on the mound when it happened: a
   * pitching change later in the plate appearance changes the matchup, not
   * who threw the wild pitch.
   */
  pitcher?: PlayerRef
  /** The catcher charged with a passed ball, before any later substitution. */
  catcher?: PlayerRef
}
const asPlayEvent = exactly(
  asObject({
    index: asSessionId,
    isPitch: asBoolean,
    type: asString,
    details: asObject({
      description: asString,
      code: asString,
      call: asOptional(asObject({ code: asString, description: asString })),
      type: asOptional(asObject({ code: asString, description: asString })),
      isInPlay: asOptional(asBoolean),
      runnerEntry: asOptional(asNumber),
      fromPosition: asOptional(asString)
    }),
    isSubstitution: asOptional(asBoolean),
    position: asOptional(asString),
    battingOrder: asOptional(asString),
    replacedPlayer: asOptional(asPlayerRef),
    moved: asOptional(
      asArray(asObject({ player: asPlayerRef, bats: asNumber }))
    ),
    count: asCount,
    pitchData: asOptional(
      asObject({
        startSpeed: asOptional(asNumber),
        zone: asOptional(asNumber),
        location: asOptional(asPitchLocation)
      })
    ),
    player: asPlayerRef,
    pitcher: asOptional(asPlayerRef),
    catcher: asOptional(asPlayerRef)
  })
) as Cleaner<PlayEvent>

/**
 * A defence keyed by position: the nine required, SF optional. An SF
 * cleaned to `undefined` is left out (this level only), so a baseball
 * record comes back with exactly its nine keys whether or not `exactly`
 * wraps it.
 */
export function asDefenseOf<T>(
  asHolder: Cleaner<T>
): Cleaner<Partial<Record<Position, T>>> {
  // Not `asOptional`, which reads an empty SF (`null`) as absent.
  const asExtra = (raw: unknown): T | undefined =>
    raw === undefined ? undefined : asHolder(raw)
  const asHolders = asObject({
    ...(Object.fromEntries(
      POSITIONS.map(position => [position, asHolder])
    ) as Record<(typeof POSITIONS)[number], Cleaner<T>>),
    SF: asExtra
  })
  return raw => {
    const { SF, ...nine } = asHolders(raw)
    const defense: Partial<Record<Position, T>> = nine
    if (SF !== undefined) defense.SF = SF
    return defense
  }
}

/**
 * A copy of a setup's two sides whose defences keep only their keys in
 * `positions`: a key outside them is dropped, none is added.
 */
export function defensesWithin<
  S extends { defense: Partial<Record<Position, unknown>> }
>(sides: Record<Side, S>, positions: readonly Position[]): Record<Side, S> {
  const within = (side: S): S => ({
    ...side,
    defense: Object.fromEntries(
      Object.entries(side.defense).filter(([position]) =>
        positions.includes(position as Position)
      )
    )
  })
  return { away: within(sides.away), home: within(sides.home) }
}

const asDefense = asDefenseOf(asNullable(asSessionId))
/** Each side's batting order and fielders at one moment of the game. */
const asSideLineup = asObject({
  battingOrder: asArray(asBattingSpot),
  defense: asDefense
})
const asLineups = asObject({ away: asSideLineup, home: asSideLineup })
export type Lineups = ReturnType<typeof asLineups>
export type SideLineup = Lineups[Side]

/** Each side's batting order and fielders as the game stands. */
export function lineupsOf(state: GameState): Lineups {
  const { away, home } = state.liveData.boxscore.teams
  return copyState({
    away: { battingOrder: away.battingOrder, defense: away.defense },
    home: { battingOrder: home.battingOrder, defense: home.defense }
  })
}

/** The result of an appearance filed as a runner’s out between pitches. */
export const RUNNER_OUT_EVENT = 'Runner out'

/** Every field of a play: `asGamePlay` below. */
const asPlayFields = asObject({
  about: asObject({
    atBatIndex: asSessionId,
    inning: asNumber,
    halfInning: asLiteral('top', 'bottom'),
    isComplete: asBoolean
  }),
  result: asObject({
    event: asString,
    eventType: asString,
    description: asString,
    awayScore: asNumber,
    homeScore: asNumber,
    rbi: asNumber
  }),
  count: asCount,
  matchup: asObject({
    batter: asPlayerRef,
    pitcher: asPlayerRef,
    batSide: asObject({ code: asLiteral('R', 'L') })
  }),
  runners: asArray(
    asObject({
      movement: asObject({
        originBase: asNumber,
        start: asNumber,
        end: asNumber,
        isOut: asBoolean,
        outNumber: asOptional(asNumber),
        forceOut: asBoolean,
        /** A runner safe on a base he was forced to. */
        forced: asOptional(asBoolean),
        runScored: asOptional(asBoolean)
      }),
      details: asObject({
        runner: asPlayerRef,
        movementReason: asString,
        /** The pitcher this runner is charged to (`earnedRuns.ts`). */
        responsiblePitcher: asOptional(asNullable(asPlayerRef)),
        /**
         * Charged to the fielding team rather than a pitcher: the runner
         * reached against the self-pitch stand-in (`SELF_PITCH`).
         */
        chargedToTeam: asOptional(asBoolean),
        /** A run that is earned to the responsible pitcher. */
        earned: asOptional(asBoolean),
        /** A run that is unearned to the team, reconstructed over the whole half. */
        teamUnearned: asOptional(asBoolean),
        /** A run the batter drove in. */
        rbi: asOptional(asBoolean),
        /** The play event that made this movement. */
        playIndex: asOptional(asNumber),
        /**
         * Made by an action between pitches — a steal, a wild pitch, a runner
         * sent on — rather than on a play the plate appearance's result made.
         */
        byAction: asOptional(asBoolean)
      }),
      credits: asArray(asCredit)
    })
  ),
  playEvents: asArray(asPlayEvent),
  /**
   * The lineups as the play opened, and as its first pitch or action came:
   * a side announces its fielding changes as the net of the two
   * (`document.ts`), so a change undone before then is never written.
   */
  lineups: asOptional(asObject({ opened: asLineups, began: asLineups })),
  /** A stand-in for a play scored elsewhere: who it names, and no line. */
  appeared: asOptional(
    asObject({ batting: asArray(asNumber), fielding: asArray(asNumber) })
  ),
  /**
   * The ball in play as the scoring screen draws it: the launch angle and its
   * label, where the scorer put the ball on the field, and the fielder who
   * played it with his position then. Each is present only when the scorer
   * gave it. The stored play writes MLB's `hitData` from it (`document.ts`).
   */
  hitData: asOptional(
    asObject({
      launchAngle: asOptional(asNumber),
      trajectory: asOptional(asString),
      coordinates: asOptional(asPoint),
      fielder: asOptional(asPlayerRef),
      position: asOptional(asString)
    })
  ),
  source: asObject({
    system: asLiteral('teamstation'),
    teamstation: asObject({
      version: asLiteral('estimated-v1'),
      outcome: asString,
      /** End Game filed this result while a scoring decision was still open. */
      partialResult: asOptional(asBoolean),
      outSubtype: asOptional(asString),
      contactKind: asOptional(asLiteral('swing', 'bunt')),
      foulCaught: asOptional(asBoolean),
      homeRunKind: asOptional(asLiteral('out-of-park', 'in-park')),
      landingHeight: asOptional(asNumber),
      /**
       * The trajectory the scorer chose, in the action's own terms
       * (`chopper` included), or the one his launch angle falls in.
       */
      trajectory: asOptional(asString),
      /** The launch angle: the scorer's, or estimated from his trajectory. */
      launchAngle: asOptional(asNumber),
      /**
       * The scorer set the launch angle himself, by dragging it on the field,
       * so the stored play gives it as the ball's `launchAngle`. An angle
       * estimated from a trajectory alone stays here and nowhere else.
       */
      launchAngleSet: asOptional(asBoolean),
      /** The lineup changed during this at-bat, so the at-bat is open. */
      lineupChanged: asOptional(asBoolean),
      /** Every selected catch, including throws that did not produce an out. */
      fieldingRoute: asOptional(asRoute),
      /** Runner records included in that relay; later routes take precedence. */
      fieldingRouteRecordCount: asOptional(asNumber),
      errorCredit: asOptional(
        asObject({
          // A stand-in at an empty position is charged by his position.
          player: asOptional(asPlayerRef),
          position: asOptional(asPosition),
          defensiveRoute: asRoute
        }) as Cleaner<{
          player?: PlayerRef
          position?: Position
          defensiveRoute: RouteHop[]
        }>
      ),
      /** Between-pitch events awaiting runners who must clear their bases first. */
      chainErrors: asOptional(asArray(asChainAdvance)),
      /** Runners who selected the preceding appearance's last pitch before a new one. */
      retainedPitch: asOptional(
        asObject({
          atBatIndex: asSessionId,
          index: asSessionId,
          runners: asArray(asSessionId)
        })
      ),
      runnerActions: asOptional(
        asArray(
          asObject({
            runner: asPlayerRef,
            origin: asNumber,
            destination: asNumber,
            reason: asString,
            pitchReference: asOptional(
              asObject({ atBatIndex: asSessionId, index: asSessionId })
            ),
            isOut: asBoolean,
            forceOut: asBoolean,
            runScored: asBoolean,
            credits: asArray(asCredit),
            defensiveRoute: asOptional(asRoute),
            throwerLocation: asOptional(asPoint),
            defenderLocation: asOptional(asPoint)
          })
        )
      )
    })
  })
})
/**
 * The play details only a game's rules make. Each is cleaned and written only
 * when the play has it, so a play without them keeps exactly the keys it had
 * before they were declared, with no key written and then deleted (which
 * would leave its detail a slow dictionary object for the rest of a fold).
 */
const RULE_DETAILS = {
  /** Under the game's rules, a foul with two strikes struck the batter out. */
  foulOut: asBoolean,
  /** Under the game's rules, the batter struck out hit by his own batted ball. */
  ownBall: asBoolean,
  /** A bunt where the game's rules allow none: the batter is out. */
  illegalBunt: asBoolean,
  /** What ended the half by adding outs: a home run over the limit. */
  halfEndedBy: asLiteral('homeRunLimit'),
  /** How many of the half's 3 outs that limit added, which no runner made. */
  outsAdded: asNumber
}
type RuleDetails = {
  [K in keyof typeof RULE_DETAILS]?: ReturnType<(typeof RULE_DETAILS)[K]>
}
const RULE_DETAIL_KEYS = Object.keys(RULE_DETAILS) as Array<
  keyof typeof RULE_DETAILS
>
type PlayFields = ReturnType<typeof asPlayFields>
type GamePlayShape = Omit<PlayFields, 'source'> & {
  source: Omit<PlayFields['source'], 'teamstation'> & {
    teamstation: PlayFields['source']['teamstation'] & RuleDetails
  }
}
/** One play as the game holds it, in GUMBO's shape, with session ids. */
export const asGamePlay: Cleaner<GamePlayShape> = raw => {
  const play: GamePlayShape = asPlayFields(raw)
  const given = (raw as { source: { teamstation: Record<string, unknown> } })
    .source.teamstation
  const detail = play.source.teamstation as Record<string, unknown>
  for (const key of RULE_DETAIL_KEYS) {
    const value = given[key]
    if (value !== undefined) detail[key] = RULE_DETAILS[key](value)
  }
  return play
}
export type GamePlay = ReturnType<typeof asGamePlay>

export interface GamePlayer {
  id: number
  teamId: string
  fullName: string
  firstName?: string
  lastName?: string
  /**
   * The public format `fullName` was written in, when it is not the built-in
   * one: the label is final, drawn as sent. Only a read carries it.
   */
  nameFormat?: PlayerNamePrivacy
  /**
   * The public label, kept when `fullName` is a full name only its reader
   * reads: drawn where the label must stay compact or leaves the reader.
   * Only a read carries it.
   */
  compactName?: string
  /** The format of `compactName`, unless it is the built-in one. */
  compactFormat?: PlayerNamePrivacy
  jersey: string
  bats: 'left' | 'right' | 'switch'
  throws: 'left' | 'right' | null
  positions: string[]
  local: boolean
}
export interface GameTeam {
  logoUrl?: string | null
  id: string
  name: string
}
export interface GameSide {
  players: number[]
  battingOrder: number[]
  battingIndex: number
  defense: Partial<Record<Position, number | null>>
  pitchCounts: Record<number, number>
}

export const BASE_KEYS = ['first', 'second', 'third'] as const
export type BaseKey = (typeof BASE_KEYS)[number]

/**
 * What a runner carries for earned runs: the pitcher his run is charged to,
 * and whether he reached on an error — catcher's interference, a dropped third
 * strike that needed an error and the placed runner count as one — so that his
 * run is unearned whatever follows.
 */
export interface RunnerCharge {
  pitcher: PlayerRef | null
  reachedOnError: boolean
}

/**
 * The outs the defence would have made in this half without its errors: the
 * team's over the whole half, and each pitcher's from when he took the mound
 * (the half's first pitcher first). A reliever's entry names the pitcher he
 * relieved and the count on the batter when he came in.
 */
export interface ErrorlessOuts {
  team: number
  pitchers: Array<{
    pitcher: PlayerRef
    outs: number
    relieved?: {
      pitcher: PlayerRef
      atBatIndex: number
      balls: number
      strikes: number
    }
  }>
}

/** A runner's part in the play being resolved. Base 0 is the plate, 4 home. */
export interface Movement {
  automaticHome?: boolean
  homeReleased?: boolean
  playerId: number
  /** Original base when the play began; kept across correction steps. */
  start?: number
  from: number
  to: number
  /**
   * HIT_BASES destination when this was an unforced one-base advance short of
   * home. The runner is placed there, and correction may drag him back to
   * `start` with no Safe/Out strip.
   */
  offeredTo?: number
  /**
   * A ground out sent this runner up one base: correction may drag him back
   * to `start`, forced or not, and the relay may put him out where he stands.
   */
  groundOffer?: boolean
  force: boolean
  decision: 'pending' | 'safe' | 'out'
  resolved?: boolean
}

/** What happened at the plate, in the words the play records it with. */
export type ResolutionOutcome =
  | 'Single'
  | 'Double'
  | 'Triple'
  | 'Home Run'
  | "Fielder's Choice"
  | 'Error'
  | 'Ground Out'
  | 'Out at First'
  | 'Ball Caught'
  | 'Batter Interference'
  | 'Walk'
  | 'Strikeout'
  | 'Balk'
  | 'Illegal Pitch'
  | 'Batter Out — Other'
  | 'Dropped Third Strike'
  | 'Manual placement'

/**
 * The play being resolved: a result is known and some runners' fates are not.
 * It is baseball, not drawing: who moves where, who is still to be decided,
 * and what the half looked like before the play, so a third out can take back
 * the runs a force made.
 */
export interface Resolution {
  outcome: ResolutionOutcome
  contactKind?: 'swing' | 'bunt'
  automaticAward?: boolean
  errorPending?: boolean
  homeRunKind?: 'out-of-park' | 'in-park'
  /** A balk or an illegal pitch moves runners without ending the appearance. */
  sameAppearance?: boolean
  answeredChoice?: {
    route: ReturnType<typeof asChoiceRelay>
    calls: Array<ChoiceCall & { replaced?: boolean; outsBefore?: number }>
  }
  choiceApplied?: boolean
  /** The fielder who first handled the ball, and who holds it now. */
  fielder?: FielderRef
  ballHolder?: FielderRef
  originalRunnerRecordCount: number
  originalBases: Array<number | null>
  originalRuns: number
  originalOuts: number
  movements: Movement[]
  /** The play event the result came with: the in-play pitch, ball four, … */
  eventIndex?: number
  /** What each runner on base when the play began is charged with. */
  charges?: Record<number, RunnerCharge>
  /** The batter reached on an error, catcher's interference, or a dropped third strike that needed one. */
  batterReachedOnError?: boolean
}

/** Feet from home plate to the fence down each line and to centre. */
export interface FieldInfo {
  leftLine: number
  center: number
  rightLine: number
}

/** A fence the same distance all the way round, as the model draws it. */
export function fieldInfoOf(fenceDistanceFt: number): FieldInfo {
  return {
    leftLine: fenceDistanceFt,
    center: fenceDistanceFt,
    rightLine: fenceDistanceFt
  }
}

/**
 * The fence a game is played to, which sizes its plays' distances: its
 * centre-field distance, or the default for a game saved before fences had
 * sizes.
 */
export function fenceOf(state: GameState): number {
  return state.gameData.venue?.fieldInfo.center ?? DEFAULT_FENCE_DISTANCE_FT
}

export interface GameState {
  /** The board if this appearance's independent running plays are omitted. */
  beforeRunning?: {
    bases: Array<{ id: number; charge: RunnerCharge } | null>
    outs: number
    errors: number
  }
  /** Keep the overridden turn and substitution history until scoring resumes. */
  overrideLineupSetup?: boolean
  /** A half reset may discard an unfinished play; remember that scoring began. */
  overridePlayStarted?: boolean
  /** Pitchers explicitly cleared for setup, retained to distinguish restoration. */
  overridePitchers?: Partial<Record<Side, number>>
  /** Substitutions made while a half override is waiting for its pitcher. */
  pendingLineupEvents?: PlayEvent[]
  gamePk: string
  gameData: {
    teams: Record<Side, GameTeam>
    players: Record<number, GamePlayer>
    /**
     * Gumbo's field sizes, in feet. The model's fence is a circle, so all
     * three are the one fence distance. A game saved before fences had sizes
     * has none, and is played to the default.
     */
    venue?: { fieldInfo: FieldInfo }
    /**
     * The rules the game is played under. Nothing changes them once the game
     * is made, so every copy of it holds the same object.
     */
    rules: GameRulesForGame
  }
  liveData: {
    linescore: {
      currentInning: number
      currentInningOrdinal: string
      inningState: 'Top' | 'Bottom'
      isTopInning: boolean
      balls: number
      strikes: number
      outs: number
      teams: Record<Side, { runs: number; hits: number; errors: number }>
      offense: {
        batter: PlayerRef | null
        first: PlayerRef | null
        second: PlayerRef | null
        third: PlayerRef | null
        /** The pitcher each runner on base is charged to. */
        responsiblePitcher?: Record<BaseKey, PlayerRef | null>
        /** Each runner on base who reached on an error, as `RunnerCharge` says. */
        reachedOnError?: Record<BaseKey, boolean>
      }
      defense: Partial<Record<Position, PlayerRef | null>>
      /** Absent until the engine first sees the half. */
      errorlessOuts?: ErrorlessOuts
      /**
       * Free fouls with two strikes the batter at the plate has used; present
       * only in a game whose rules give one.
       */
      courtesyFoulsUsed?: number
    }
    boxscore: { teams: Record<Side, GameSide> }
    plays: { allPlays: GamePlay[]; currentPlay: GamePlay | null }
  }
  /** Accepted coach edits whose original appearance has not yet been reached. */
  deferredLineups?: Array<Optional<ReturnType<typeof asLineupAction>>>
  /** A previously accepted coach edit no longer fits the corrected play. */
  lineupWarning?: string
  /** The play being resolved, or null between plays. */
  pending: Resolution | null
  /** Runners headed home whose fate is not yet decided, lead runner first. */
  homeQueue: number[]
  /** The last pitch a wild pitch or passed ball may be charged to. */
  recentPitch: { atBatIndex: number; index: number } | null
  /** The batter due is already on base, so the lineup must change first. */
  awaitingBatter: {
    teamId: string
    dueIndex: number
    duePlayerId: number
  } | null
  /** The game has ended; only an undo reopens it. */
  final: boolean
  meta: {
    source?: 'local-development' | 'api'
    sequence: number
    tagOrder: number[]
    /**
     * What a model calls each player, by id, for a reader who may dictate
     * about them. Never drawn, and never part of a setup.
     */
    modelNames?: Record<string, string>
    /** Some plays were rebuilt from their documents rather than their actions. */
    derived?: boolean
  }
}

/**
 * A copy of plain data, exactly what a trip through JSON makes of it, without
 * writing and parsing the text: a replay copies its game for every action.
 * What plain data does not hold (a `toJSON`, a class, a `__proto__` key, or
 * nothing JSON can write at all) goes through JSON itself.
 */
export function copyState<T>(value: T): T {
  if (typeof value === 'string' || typeof value === 'boolean') return value
  // JSON writes -0 as 0, and what is not finite as null.
  if (typeof value === 'number')
    return (value === 0 ? 0 : Number.isFinite(value) ? value : null) as T
  if (value === null) return value
  if (typeof value === 'object' && !('toJSON' in value)) {
    if (Array.isArray(value)) return copyList(value) as T
    if (Object.getPrototypeOf(value) === Object.prototype) {
      const copy = copyRecord(value as Record<string, unknown>)
      if (copy != null) return copy as T
    }
  }
  return JSON.parse(JSON.stringify(value)) as T
}

/** Whether JSON writes this value, when it stands in an object or a list. */
function hasJson(item: unknown): boolean {
  const kind = typeof item
  return kind !== 'undefined' && kind !== 'function' && kind !== 'symbol'
}

function copyList(list: unknown[]): unknown[] {
  const out = new Array<unknown>(list.length)
  for (let i = 0; i < list.length; i++)
    out[i] = hasJson(list[i]) ? copyState(list[i]) : null
  return out
}

/** Null for a `__proto__` key, which assigning it here would not copy. */
function copyRecord(
  record: Record<string, unknown>
): Record<string, unknown> | null {
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(record)) {
    if (key === '__proto__') return null
    const item = record[key]
    if (hasJson(item)) out[key] = copyState(item)
  }
  return out
}

/**
 * The finished plays that `copyGame` made. Nothing changes a play once it is
 * finished, so every later copy of a game holds the same one.
 */
const finishedPlays = new WeakSet<object>()

/**
 * A deep copy of a whole state. Nothing changes a game's rules, so the copy
 * holds the same ones instead of copying them each time an action applies.
 */
export function copyGameState(state: GameState): GameState {
  if (!('rules' in state.gameData)) return copyState(state)
  const { rules, ...gameData } = state.gameData
  const copy = copyState({ ...state, gameData })
  return { ...copy, gameData: { ...copy.gameData, rules } }
}

/**
 * A copy of a game, as `copyState` makes one, that shares the finished plays
 * an earlier copy made rather than copying them again. They are nearly the
 * whole of a game (97% of one 70 plate appearances long), so copying them for
 * every action made a phone stall longer the longer the game went on.
 */
export function copyGame(game: GameState): GameState {
  const { plays } = game.liveData
  const allPlays: GamePlay[] = []
  const copy = copyGameState({
    ...game,
    liveData: { ...game.liveData, plays: { ...plays, allPlays } }
  })
  copy.liveData.plays.allPlays = plays.allPlays.map(play => {
    if (finishedPlays.has(play)) return play
    const own = copyState(play)
    finishedPlays.add(own)
    return own
  })
  return copy
}

/**
 * A cleaner's result keeps every optional key, set to `undefined` when it was
 * absent. This types those keys as optional and drops them, so a cleaned
 * value equals the one that was sent.
 */
export type Optional<T> = {
  [K in keyof T as undefined extends T[K] ? never : K]: T[K]
} & {
  [K in keyof T as undefined extends T[K] ? K : never]?: Exclude<
    T[K],
    undefined
  >
}
export function withoutUndefined<T>(value: T): T {
  if (Array.isArray(value)) return value.map(withoutUndefined) as T
  if (value == null || typeof value !== 'object') return value
  // Keys, not entries: an entry pair per key made this the most of what
  // folding a game cost on a phone.
  const source = value as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(source)) {
    const item = source[key]
    if (item !== undefined) out[key] = withoutUndefined(item)
  }
  return out as T
}
export function exactly<T>(cleaner: Cleaner<T>): Cleaner<T> {
  return raw => withoutUndefined(cleaner(raw))
}

const asSide = asObject({
  players: asArray(asSessionId),
  battingOrder: asArray(asBattingSpot),
  battingIndex: asNumber,
  defense: asDefense,
  pitchCounts: asObject(asNumber)
})
const playerShape = {
  id: asSessionId,
  teamId: asString,
  // A stored setup names nobody: its players are named from their accounts
  // when the game is read, and read as '' before then.
  fullName: asOptional(asString, ''),
  firstName: asOptional(asString),
  lastName: asOptional(asString),
  nameFormat: asOptional(asPlayerNamePrivacy),
  compactName: asOptional(asString),
  compactFormat: asOptional(asPlayerNamePrivacy),
  jersey: asString,
  bats: asLiteral('left', 'right', 'switch'),
  throws: asNullable(asLiteral('left', 'right')),
  positions: asArray(asString),
  local: asBoolean
}
const asPlayer = asObject(playerShape)
const {
  nameFormat: _readOnly,
  compactName: _readOnlyToo,
  compactFormat: _readOnlyThree,
  ...legacyPlayerShape
} = playerShape
const asLegacyPlayer = asObject({
  ...legacyPlayerShape,
  userId: asNullable(asNumber)
})
const asIdentities = asObject({
  sourceToSession: asObject(asNumber),
  sessionToSource: asObject(asEither(asNull, asString, asNumber)),
  nextId: asNumber
})

/**
 * What no GUMBO play carries and a scorer must not lose: both rosters, each
 * side's batting order and place in it, the defence, and the players made up
 * at the field. A play stores the setup as it stood before its first action.
 */
export interface GameSetup {
  players: Record<number, GamePlayer>
  sides: Record<Side, GameSide>
  tagOrder: number[]
}
/** The historical session-id shape, used only by the version 1 reader. */
export const asLegacyGameSetup = exactly(
  asObject({
    players: asObject(asLegacyPlayer),
    sides: asObject({ away: asSide, home: asSide }),
    identities: asIdentities
  })
)
const cleanSetup = exactly(
  asObject({
    players: asObject(asPlayer),
    sides: asObject({ away: asSide, home: asSide }),
    tagOrder: asArray(asGumboId)
  })
)
export const asGameSetup: Cleaner<GameSetup> = raw => {
  const setup = cleanSetup(raw)
  if (new Set(setup.tagOrder).size !== setup.tagOrder.length)
    throw new Error('Duplicate player tag')
  for (const [key, player] of Object.entries(setup.players)) {
    asGumboId(player.id)
    if (String(player.id) !== key || !setup.tagOrder.includes(player.id))
      throw new Error('Invalid scoring player identity')
  }
  for (const side of Object.values(setup.sides)) {
    for (const id of side.players) asGumboId(id)
    for (const id of side.battingOrder) if (!isEmptySpot(id)) asGumboId(id)
    // The self-pitch stand-in may hold P, and only P; it has no pitch count.
    for (const [position, id] of Object.entries(side.defense))
      if (id != null && !(position === 'P' && id === SELF_PITCH_ID))
        asGumboId(id)
    for (const key of Object.keys(side.pitchCounts))
      if (String(asGumboId(Number(key))) !== key)
        throw new Error('Invalid pitch-count player identity')
  }
  return setup
}

export const LINEUP_KINDS = [
  'roster',
  'battingOrder',
  'position',
  'addPlayer',
  'substitute',
  'pinchRunner',
  'batterSide',
  'runner',
  'vacate'
] as const
export type LineupKind = (typeof LINEUP_KINDS)[number]

export const asLineupAction = asObject({
  type: asLiteral('lineup'),
  kind: asLiteral(...LINEUP_KINDS),
  side: asOptional(asLiteral('away', 'home')),
  setup: asOptional(asGameSetup),
  /**
   * Sides of a roster setup left in roster order because the saver could
   * not see that team's default. The game shows that order, and the first
   * pitch leaves that team's default as it stands.
   */
  unseen: asOptional(asArray(asLiteral('away', 'home'))),
  /**
   * Sides of a roster setup the saver could see. The first pitch takes
   * one as the lineup the game begins with, except a side an earlier save
   * left unseen whose arrangement is still that roster order.
   */
  confirmed: asOptional(asArray(asLiteral('away', 'home'))),
  /**
   * The screen logged this roster because it was showing a default in
   * place of an unseen order, ahead of a play. A rebase lets it replace
   * only a side that is still that order. Every other side stays as the
   * server holds it.
   */
  shown: asOptional(asLiteral(true)),
  /**
   * A roster saved after the first pitch: each side keeps its batting slot,
   * and whoever now stands in it bats. Absent, the man due stays due.
   */
  keepSlot: asOptional(asLiteral(true)),
  /** Earliest appearance where an independently saved coach edit applies. */
  effectiveAtBat: asOptional(asNumber),
  effectiveSides: asOptional(asArray(asLiteral('away', 'home'))),
  nextBatter: asOptional(asSessionId),
  order: asOptional(asArray(asBattingSpot)),
  position: asOptional(asPosition),
  player: asOptional(asSessionId),
  replaces: asOptional(asSessionId),
  base: asOptional(asLiteral('1B', '2B', '3B')),
  name: asOptional(asString),
  jersey: asOptional(asString),
  batSide: asOptional(asLiteral('L', 'R'))
})

export function setupOf(state: GameState): GameSetup {
  return {
    players: copyState(state.gameData.players),
    sides: copyState(state.liveData.boxscore.teams),
    tagOrder: [...state.meta.tagOrder]
  }
}

/** Membership, order and defense, without the moving scoring cursor. */
export function lineupSideKey(setup: GameSetup, side: Side): string {
  const team = setup.sides[side]
  return JSON.stringify([team.players, team.battingOrder, team.defense])
}

/**
 * The lineups held until the play ends that name a side, each with that side's
 * part of it alone: it can name the other side too, and list its people in
 * another order.
 */
export function deferredFor(
  session: GameState,
  side: Side
): NonNullable<GameState['deferredLineups']> {
  const teamId = session.gameData.teams[side].id
  return (session.deferredLineups ?? [])
    .filter(({ effectiveSides, side: named }) =>
      (effectiveSides ?? (named == null ? ['away', 'home'] : [named])).includes(
        side
      )
    )
    .map(queued => {
      const own = { ...queued, effectiveSides: [side] }
      if (own.setup == null) return own
      const { players, sides } = own.setup
      const team = {
        ...sides[side],
        players: [...sides[side].players].sort((a, b) => a - b)
      }
      return {
        ...own,
        setup: {
          ...own.setup,
          players: Object.fromEntries(
            Object.entries(players).filter(
              ([, player]) => player.teamId === teamId
            )
          ),
          sides: { away: team, home: team },
          tagOrder: []
        }
      }
    })
}

const asTeam = asObject({
  logoUrl: asOptional(asNullable(asString)),
  id: asString,
  name: asString
})
const asMovement = asObject({
  automaticHome: asOptional(asBoolean),
  homeReleased: asOptional(asBoolean),
  playerId: asSessionId,
  start: asOptional(asNumber),
  from: asNumber,
  to: asNumber,
  offeredTo: asOptional(asNumber),
  groundOffer: asOptional(asBoolean),
  force: asBoolean,
  decision: asLiteral('pending', 'safe', 'out'),
  resolved: asOptional(asBoolean)
})
const asRef = asNullable(asPlayerRef)
const asCharge = asObject({ pitcher: asRef, reachedOnError: asBoolean })
const asErrorlessOuts = asObject({
  team: asNumber,
  pitchers: asArray(
    asObject({
      pitcher: asPlayerRef,
      outs: asNumber,
      relieved: asOptional(
        asObject({
          pitcher: asPlayerRef,
          atBatIndex: asNumber,
          balls: asNumber,
          strikes: asNumber
        })
      )
    })
  )
})

/** Checks a whole game, such as one a session kept or a test built. */
export const asGameState: Cleaner<GameState> = exactly(
  asObject({
    beforeRunning: asOptional(
      asObject({
        bases: asArray(
          asNullable(asObject({ id: asSessionId, charge: asCharge }))
        ),
        outs: asNumber,
        errors: asNumber
      })
    ),
    overrideLineupSetup: asOptional(asBoolean),
    overridePlayStarted: asOptional(asBoolean),
    overridePitchers: asOptional(
      asObject({
        away: asOptional(asNumber),
        home: asOptional(asNumber)
      })
    ),
    pendingLineupEvents: asOptional(asArray(asPlayEvent)),
    gamePk: asString,
    gameData: asObject({
      teams: asObject({ away: asTeam, home: asTeam }),
      players: asObject(asPlayer),
      venue: asOptional(
        asObject({
          fieldInfo: asObject({
            leftLine: asNumber,
            center: asNumber,
            rightLine: asNumber
          })
        })
      ),
      // A game a session kept before games carried rules is baseball.
      rules: (raw: unknown): GameRulesForGame =>
        asGameRulesForGame(raw) ?? BASEBALL_GAME_RULES
    }),
    liveData: asObject({
      linescore: asObject({
        currentInning: asNumber,
        currentInningOrdinal: asString,
        inningState: asLiteral('Top', 'Bottom'),
        isTopInning: asBoolean,
        balls: asNumber,
        strikes: asNumber,
        outs: asNumber,
        teams: asObject({
          away: asObject({ runs: asNumber, hits: asNumber, errors: asNumber }),
          home: asObject({ runs: asNumber, hits: asNumber, errors: asNumber })
        }),
        offense: asObject({
          batter: asRef,
          first: asRef,
          second: asRef,
          third: asRef,
          responsiblePitcher: asOptional(
            asObject({ first: asRef, second: asRef, third: asRef })
          ),
          reachedOnError: asOptional(
            asObject({ first: asBoolean, second: asBoolean, third: asBoolean })
          )
        }),
        defense: asDefenseOf(asRef),
        errorlessOuts: asOptional(asErrorlessOuts),
        courtesyFoulsUsed: asOptional(asNumber)
      }),
      boxscore: asObject({ teams: asObject({ away: asSide, home: asSide }) }),
      plays: asObject({
        allPlays: asArray(asGamePlay),
        currentPlay: asNullable(asGamePlay)
      })
    }),
    deferredLineups: asOptional(asArray(asLineupAction)),
    lineupWarning: asOptional(asString),
    pending: asEither(
      asNull,
      asObject({
        outcome: asString as Cleaner<ResolutionOutcome>,
        contactKind: asOptional(asLiteral('swing', 'bunt')),
        automaticAward: asOptional(asBoolean),
        errorPending: asOptional(asBoolean),
        homeRunKind: asOptional(asLiteral('out-of-park', 'in-park')),
        sameAppearance: asOptional(asBoolean),
        choiceApplied: asOptional(asBoolean),
        answeredChoice: asOptional(asAnsweredChoice),
        fielder: asOptional(asFielderRef),
        ballHolder: asOptional(asFielderRef),
        originalRunnerRecordCount: asNumber,
        originalBases: asArray(asNullable(asSessionId)),
        originalRuns: asNumber,
        originalOuts: asNumber,
        movements: asArray(asMovement),
        eventIndex: asOptional(asNumber),
        charges: asOptional(asObject(asCharge)),
        batterReachedOnError: asOptional(asBoolean)
      })
    ),
    homeQueue: asArray(asSessionId),
    recentPitch: asEither(
      asNull,
      asObject({ atBatIndex: asNumber, index: asNumber })
    ),
    awaitingBatter: asEither(
      asNull,
      asObject({ teamId: asString, dueIndex: asNumber, duePlayerId: asNumber })
    ),
    final: asBoolean,
    meta: asObject({
      source: asOptional(asLiteral('local-development', 'api')),
      sequence: asNumber,
      tagOrder: asArray(asGumboId),
      modelNames: asOptional(asObject(asString)),
      derived: asOptional(asBoolean)
    })
  })
)
