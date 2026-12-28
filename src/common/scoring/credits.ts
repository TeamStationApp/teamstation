import { BASEBALL_GAME_RULES } from '../gameRules/forGame'
import type { GameRules } from '../gameRules/types'
import { isRecordedPitch, pitchStrike } from '../pitchStrike'
import { addStatCount } from '../statExtras'
import type { ErrorKind } from './actions'
import { storedEventType } from './document'
import { playerRef } from './lineup'
import {
  ALL_POSITIONS,
  type FielderRef,
  type GamePlay,
  type GameState,
  isPosition,
  type PlayerRef,
  type RunnerCredit
} from './state'

/**
 * Who gets credit for what. Fielding credits follow the official scoring
 * rules: on an out, everyone who handled the ball before the fielder who made
 * the putout earns one assist, once each however many times he touched it; the
 * fielder who made the putout earns it. A fielder who throws and then takes
 * the return throw earns both. The fielder who first handled a ball that fell
 * for a hit, or that the batter reached on, is credited with fielding it.
 */

/**
 * The position a fielder is playing, or '' when he is not in the field. A
 * stand-in at an empty position is named by that position.
 */
export function positionOf(state: GameState, id: FielderRef): string {
  if (isPosition(id)) return id
  return (
    ALL_POSITIONS.find(
      position => state.liveData.linescore.defense[position]?.id === id
    ) ?? ''
  )
}

/**
 * A fielder as a play records him: the player and his position, or, for a
 * stand-in at an empty position, the position alone, with nobody credited.
 */
export function fielderOf(
  state: GameState,
  id: FielderRef
): { player?: PlayerRef; position: string } {
  return isPosition(id)
    ? { position: id }
    : { player: playerRef(state, id), position: positionOf(state, id) }
}

function credit(
  state: GameState,
  id: FielderRef,
  kind: RunnerCredit['credit']
): RunnerCredit {
  const { player, position } = fielderOf(state, id)
  return player == null
    ? { credit: kind, position }
    : { player, credit: kind, position }
}

/** The assists and the putout for one out, from the fielders in order. */
export function outCredits(
  state: GameState,
  fielders: readonly FielderRef[]
): RunnerCredit[] {
  const putout = fielders.at(-1)
  if (putout == null) return []
  const assists = [...new Set(fielders.slice(0, -1))]
  return [
    ...assists.map(id => credit(state, id, 'f_assist')),
    credit(state, putout, 'f_putout')
  ]
}

/** The fielder who first handled a ball the batter reached on. */
export function fieldedCredit(
  state: GameState,
  fielder: FielderRef
): RunnerCredit {
  return credit(state, fielder, 'f_fielded_ball')
}

export function errorCredit(
  state: GameState,
  fielder: FielderRef,
  kind: ErrorKind = 'fielding'
): RunnerCredit {
  return credit(
    state,
    fielder,
    kind === 'throwing' ? 'f_throwing_error' : 'f_fielding_error'
  )
}

// Keyed by the event type a play is stored with (`storedEventType`), so a
// batter's own "Batter Out — Other" is a plate appearance and a runner's third
// out between pitches is not.
const PLATE_APPEARANCE = new Set([
  'single',
  'double',
  'triple',
  'home_run',
  'field_error',
  'fielders_choice',
  'fielders_choice_out',
  'force_out',
  'field_out',
  'ts_batter_out',
  'double_play',
  'grounded_into_double_play',
  'grounded_into_triple_play',
  'triple_play',
  'strikeout',
  'strikeout_double_play',
  'strikeout_triple_play',
  'walk',
  'intent_walk',
  'hit_by_pitch',
  'catcher_interf',
  'ts_manual_placement',
  'sac_fly',
  'sac_fly_double_play',
  'sac_bunt',
  'sac_bunt_double_play',
  'ts_hr_over_limit',
  'sac_slap'
])
/** A plate appearance that does not count as an at-bat. */
const NOT_AT_BAT = new Set([
  'walk',
  'intent_walk',
  'hit_by_pitch',
  'catcher_interf',
  'ts_manual_placement',
  'sac_fly',
  'sac_fly_double_play',
  'sac_bunt',
  'sac_bunt_double_play',
  'sac_slap'
])
const HITS = new Set(['single', 'double', 'triple', 'home_run'])
const STRIKEOUTS = new Set([
  'strikeout',
  'strikeout_double_play',
  'strikeout_triple_play'
])
const WALKS = new Set(['walk', 'intent_walk'])

export interface BattingLine {
  pa: number
  ab: number
  r: number
  h: number
  rbi: number
  bb: number
  k: number
  hbp: number
}
export interface PitchingLine {
  hbp: number
  strikes: number | null
  pitches: number
  /**
   * Of those, the ones to the last batter he threw to. Null once a plate
   * appearance against him has no pitch recorded.
   */
  toLastBatter: number | null
  outs: number
  h: number
  r: number
  bb: number
  k: number
}

function blankBatting(): BattingLine {
  return { pa: 0, ab: 0, r: 0, h: 0, rbi: 0, bb: 0, k: 0, hbp: 0 }
}
function blankPitching(): PitchingLine {
  return {
    pitches: 0,
    toLastBatter: 0,
    outs: 0,
    h: 0,
    r: 0,
    bb: 0,
    k: 0,
    hbp: 0,
    strikes: 0
  }
}

/**
 * What a play of a stored event type counts on the batter's line: a plate
 * appearance, an at-bat, a strikeout.
 */
export function battingCounts(type: string): {
  pa: boolean
  ab: boolean
  k: boolean
} {
  const pa = PLATE_APPEARANCE.has(type)
  return { pa, ab: pa && !NOT_AT_BAT.has(type), k: STRIKEOUTS.has(type) }
}

/**
 * Whom a play's strikeout is charged to (9.15(b)): a batter who left with
 * two strikes (one short of the game's `strikesForOut`), when the pinch
 * hitter who replaced him struck out. With more than one pinch hitter, the
 * man the first sent in at two strikes replaced. Read from the play's
 * offensive substitutions for its batter, each with the count he came in at;
 * otherwise the batter.
 */
export function strikeoutBatter(
  play: {
    matchup: { batter: { id: number } }
    playEvents: ReadonlyArray<{
      details?: { code?: string }
      player?: { id?: number }
      replacedPlayer?: { id?: number } | null
      count?: { strikes?: number }
    }>
  },
  strikesForOut = 3
): number {
  let up = play.matchup.batter.id
  let charged = up
  for (const event of [...play.playEvents].reverse()) {
    const replaced = event.replacedPlayer?.id
    const playerId = event.player?.id
    if (
      event.details?.code !== 'offensive_substitution' ||
      playerId !== up ||
      replaced == null
    )
      continue
    if (event.count?.strikes === strikesForOut - 1) charged = replaced
    up = replaced
  }
  return charged
}

/** The game's rules that decide who a strikeout is charged to. */
export type PlateRules = Pick<GameRules, 'strikesForOut' | 'foulOutIsStrikeout'>

/**
 * The hits and at-bats one finished plate appearance adds, and the batter
 * they count for. Nothing when the play is not a plate appearance, or names
 * no batter. A strikeout is charged the way `statLines` charges it, by the
 * game's rules (Baseball's when not given): one strike short of
 * `strikesForOut`, and only when it counts as a K, so a foul-out the rules
 * count as no strikeout stays the pinch hitter's.
 */
export function finishedPlateLine(
  play: {
    result: { eventType: string }
    source?: { teamstation?: { outcome?: string; foulOut?: boolean } }
    matchup?: { batter?: { id: number } | null } | null
    playEvents?: GamePlay['playEvents']
  },
  rules: PlateRules = BASEBALL_GAME_RULES.rules
): { id: number; hits: number; atBats: number } | undefined {
  const batter = play.matchup?.batter
  if (batter == null) return undefined
  const type = storedEventType(
    play.result.eventType,
    play.source?.teamstation?.outcome
  )
  const counts = battingCounts(type)
  if (!counts.pa) return undefined
  const isK =
    counts.k &&
    (play.source?.teamstation?.foulOut !== true || rules.foulOutIsStrikeout)
  const id = isK
    ? strikeoutBatter(
        { matchup: { batter }, playEvents: play.playEvents ?? [] },
        rules.strikesForOut
      )
    : batter.id
  return { id, hits: HITS.has(type) ? 1 : 0, atBats: counts.ab ? 1 : 0 }
}

/** Each batter's line and each pitcher's line, by player. */
export interface StatLines {
  batting: Record<number, BattingLine>
  pitching: Record<number, PitchingLine>
}

/** What counts a list of plays: `statLines`, or a `playCounter`. */
export type CountPlays = (
  plays: readonly GamePlay[],
  rules: GameRules
) => StatLines

/** The lines as far as they have been counted. */
interface Tally extends StatLines {
  /** The play each pitcher last threw a pitch in, by his id. */
  lastThrownIn: Map<number, GamePlay>
}

/**
 * Lines keyed by ids read from stored plays: without a prototype, no id can
 * reach Object.prototype.
 */
function copyLines<Line extends object>(
  lines: Record<number, Line> = {}
): Record<number, Line> {
  const copy: Record<number, Line> = Object.create(null)
  for (const id in lines) copy[id] = { ...lines[id] }
  return copy
}

function copyTally(tally?: Tally): Tally {
  return {
    batting: copyLines(tally?.batting),
    pitching: copyLines(tally?.pitching),
    lastThrownIn: new Map(tally?.lastThrownIn)
  }
}

/** Counts one more play on a tally. */
function countPlay(tally: Tally, play: GamePlay, rules: GameRules): void {
  const { batting, pitching, lastThrownIn } = tally
  const bat = (id: number): BattingLine => (batting[id] ??= blankBatting())
  const pitch = (id: number): PitchingLine => (pitching[id] ??= blankPitching())
  const type = storedEventType(
    play.result.eventType,
    play.source.teamstation.outcome
  )
  const batter = play.matchup.batter.id
  const pitcher = pitch(play.matchup.pitcher.id)
  let thrown = false
  for (const event of play.playEvents) {
    if (!event.isPitch || !isRecordedPitch(event.details)) continue
    thrown = true
    const ownerId = event.player?.id ?? play.matchup.pitcher.id
    const owner = pitch(ownerId)
    owner.pitches++
    if (owner.toLastBatter != null)
      owner.toLastBatter =
        lastThrownIn.get(ownerId) === play ? owner.toLastBatter + 1 : 1
    lastThrownIn.set(ownerId, play)
    owner.strikes = addStatCount(owner.strikes, pitchStrike(event.details))
  }
  const automaticOut = type === 'ts_automatic_out'
  for (const runner of play.runners) {
    if (runner.movement.isOut && !automaticOut) pitcher.outs++
    if (runner.movement.runScored === true && !runner.movement.isOut) {
      bat(runner.details.runner.id).r++
      pitcher.r++
    }
  }
  const counts = battingCounts(type)
  if (!play.about.isComplete || !counts.pa) return
  // A declared intentional walk throws no pitch, so it hides none.
  if (type !== 'intent_walk' && !thrown) pitcher.toLastBatter = null
  // Only a play the rules count as a strikeout goes to the man a pinch
  // hitter replaced; a foul-out that is no K stays the pinch hitter's.
  const isK =
    counts.k &&
    (play.source.teamstation.foulOut !== true || rules.foulOutIsStrikeout)
  const line = bat(isK ? strikeoutBatter(play, rules.strikesForOut) : batter)
  line.pa++
  if (counts.ab) line.ab++
  if (HITS.has(type)) {
    line.h++
    pitcher.h++
  }
  if (isK) {
    line.k++
    pitcher.k++
  }
  if (WALKS.has(type)) {
    line.bb++
    pitcher.bb++
  }
  if (type === 'hit_by_pitch') {
    line.hbp++
    pitcher.hbp++
  }
  if (play.result.rbi > 0) bat(batter).rbi += play.result.rbi
}

/**
 * Each batter's line and each pitcher's line, worked out from the plays,
 * counted by the game's rules as the stats builder counts them: a foul-out
 * is a K only where the rules say so, a pinch hitter's strikeout is charged
 * at one strike short of an out, and an automatic out is no pitcher's.
 */
export function statLines(
  plays: readonly GamePlay[],
  rules: GameRules = BASEBALL_GAME_RULES.rules
): StatLines {
  const tally = copyTally()
  for (const play of plays) countPlay(tally, play, rules)
  return { batting: tally.batting, pitching: tally.pitching }
}

/**
 * `statLines` for the plays of one replay under one game's rules, asked for
 * again after each action. It keeps the count of the plays it was given
 * before, so an action costs the plays it adds and not the whole game.
 *
 * A play is told by identity: `copyGame` shares finished plays from one state
 * of a replay to the next, and nothing changes one. A play that has just
 * finished is copied once more by the next action, and the at-bat in progress
 * by every action, so the last two plays are counted afresh each time. Plays
 * that do not go on from the ones counted are counted from the first.
 *
 * Each answer is the caller's own; a later call does not change it.
 */
export function playCounter(
  rules: GameRules
): (plays: readonly GamePlay[]) => StatLines {
  let kept = copyTally()
  let counted: readonly GamePlay[] = []
  return plays => {
    const settled = plays.slice(0, -2)
    if (counted.some((play, index) => play !== settled[index])) {
      kept = copyTally()
      counted = []
    }
    for (const play of settled.slice(counted.length))
      countPlay(kept, play, rules)
    counted = settled
    const tally = copyTally(kept)
    for (const play of plays.slice(settled.length))
      countPlay(tally, play, rules)
    return { batting: tally.batting, pitching: tally.pitching }
  }
}
