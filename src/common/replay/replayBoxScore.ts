import { lastBatterFirstPitch } from '../advancedStats'
import { emptySpotIsOut } from '../gameRules/play'
import { isCarriedScore } from '../gumboPlay'
import { statLines } from '../scoring/credits'
import { rulesOf } from '../scoring/gameRules'
import {
  type GamePlay,
  type GameState,
  isEmptySpot,
  isSelfPitch,
  SELF_PITCH,
  SELF_PITCH_ID,
  type Side
} from '../scoring/state'
import { addStatCount, inningsPitched } from '../statExtras'
import { type StatFlags, statFlagsOf } from '../statFlags'
import { namesOf } from './replayNames'

/**
 * The box score of a game as it stands at one moment of a replay: each
 * side's batters in batting order, a substitute right after the player they
 * replaced, and its pitchers in the order they took the mound. Counting
 * stats come from the engine's `statLines`; a run is charged to the runner's
 * responsible pitcher, earned or not, as the stats builder charges it. A run
 * charged to the team (a runner who reached against the self-pitch stand-in)
 * goes on the fielding side's Team line, last among its pitchers, as the
 * stats builder's Team line takes it.
 */

export interface ReplayBattingLine {
  id: number
  name: string
  ab: number
  r: number
  h: number
  rbi: number
  bb: number
  k: number
  /** A substitute, listed under the slot they entered. */
  sub: boolean
  /** At the plate now. */
  current: boolean
}

export interface ReplayPitchingLine {
  /** The pitcher, or `SELF_PITCH_ID` for the Team line. */
  id: number
  name: string
  /** Outs recorded; innings pitched are `outs / 3`, written `ip`. */
  outs: number
  ip: string
  h: number
  r: number
  er: number
  bb: number
  k: number
  hbp: number | null
  strikes: number | null
  pc: number | null
  /** His pitch count at the last batter's first pitch: LBFP. */
  lbfp: number | null
  /** On the mound now. */
  current: boolean
}

export interface ReplaySide {
  name: string
  batting: ReplayBattingLine[]
  pitching: ReplayPitchingLine[]
  /** Runs per inning, from the first; null for an inning not shown. */
  innings: Array<number | null>
  runs: number
  hits: number | null
  errors: number | null
}

export interface ReplayBoxScore {
  away: ReplaySide
  home: ReplaySide
  /**
   * Where TeamStation's own scoring begins when earlier plays were imported:
   * the lines count only the scored plays, and the earlier innings are blank.
   */
  from: { inning: number; half: 'top' | 'bottom' } | null
  /**
   * The columns the game's rules call for (`statFlagsOf` its locked rules);
   * absent, Baseball's.
   */
  statFlags?: StatFlags
}

function playsOf(state: GameState): GamePlay[] {
  const current = state.liveData.plays.currentPlay
  return current == null
    ? state.liveData.plays.allPlays
    : [...state.liveData.plays.allPlays, current]
}

/**
 * Each slot's players, in the order they held it. A player takes a slot in
 * the change that brings him into the game with an order code such as `601`
 * (the first to come in at sixth). A player already in the game who moves to
 * another position, or to the mound, keeps his place, and so does the man
 * whose position he took.
 */
function slots(state: GameState, side: Side): number[][] {
  const order = state.liveData.boxscore.teams[side].battingOrder
  const chains = order.map((id, slot) =>
    isEmptySpot(id) ? lastIn(state, side, slot) : [id]
  )
  const changes = playsOf(state)
    .flatMap(play => play.playEvents)
    .filter(event => event.isSubstitution === true)
  const entries = changes.filter(
    (event, index) =>
      Number(event.battingOrder) % 100 > 0 &&
      changes.findIndex(other => other.player.id === event.player.id) === index
  )
  for (const event of [...entries].reverse()) {
    const replaced = event.replacedPlayer?.id
    const chain = chains[Math.floor(Number(event.battingOrder) / 100) - 1]
    if (
      replaced == null ||
      chain?.[0] !== event.player.id ||
      order.includes(replaced) ||
      chains.some(item => item.includes(replaced))
    )
      continue
    chain.unshift(replaced)
  }
  // Where a batter may leave his spot empty, whoever fills it later has no
  // change that names him: the plays' own lineups say who held the spot.
  if (emptySpotIsOut(rulesOf(state).rules))
    for (const [slot, chain] of chains.entries())
      chain.unshift(
        ...heldBefore(state, side, slot).filter(
          id => !order.includes(id) && !chains.some(item => item.includes(id))
        )
      )
  return chains
}

/**
 * The lineups a play opened on. The game's first opened on those it was loaded
 * with, before any change made ahead of the first pitch: it began on the ones
 * that played.
 */
function firstShown(
  play: GamePlay,
  index: number
): NonNullable<GamePlay['lineups']>['began'] | undefined {
  return index === 0 ? play.lineups?.began : play.lineups?.opened
}

/** Everyone who held a place of the order in a play so far, first to last. */
function heldBefore(state: GameState, side: Side, slot: number): number[] {
  const held = playsOf(state)
    .flatMap((play, index) =>
      play.lineups == null ? [] : [firstShown(play, index)!, play.lineups.began]
    )
    .map(lineups => lineups[side].battingOrder.at(slot))
    .filter((id): id is number => id != null && !isEmptySpot(id))
  return [...new Set(held)]
}

/**
 * Who last held a place of the order that now stands empty, unless he holds
 * another; nobody when it has been empty all game.
 */
function lastIn(state: GameState, side: Side, slot: number): number[] {
  const order = state.liveData.boxscore.teams[side].battingOrder
  const id = playsOf(state)
    .map((play, index) => firstShown(play, index)?.[side].battingOrder[slot])
    .findLast(
      held => held != null && !isEmptySpot(held) && !order.includes(held)
    )
  return id == null ? [] : [id]
}

/** The side's pitchers, first to take the mound first. */
function pitchers(state: GameState, side: Side): number[] {
  const team = state.gameData.teams[side].id
  const plays = playsOf(state)
  const changes = (play: GamePlay): GamePlay['playEvents'] =>
    play.playEvents.filter(
      event => event.isSubstitution === true && event.position === 'P'
    )
  // A change's replaced player is whoever left the slot, who may never have
  // pitched (a pinch hitter): only someone who did pitch is listed.
  const pitched = new Set<number>()
  for (const play of plays) {
    pitched.add(play.matchup.pitcher.id)
    for (const change of changes(play)) pitched.add(change.player.id)
  }
  const mound = state.liveData.boxscore.teams[side].defense.P
  if (mound != null) pitched.add(mound)
  const order: number[] = []
  const add = (id: number | undefined): void => {
    if (id == null || order.includes(id) || !pitched.has(id)) return
    if (state.gameData.players[id]?.teamId !== team) return
    order.push(id)
  }
  for (const play of plays) {
    const made = changes(play)
    add(made[0]?.replacedPlayer?.id)
    for (const change of made) add(change.player.id)
    add(play.matchup.pitcher.id)
  }
  add(mound ?? undefined)
  return order
}

/**
 * Each inning's runs by the runners who scored, and, in a game reopened with
 * its score, by what each half of that score added: no runner is known there.
 */
function runsByInning(
  state: GameState,
  side: Side,
  from: ReplayBoxScore['from']
): Array<number | null> {
  const half = side === 'away' ? 'top' : 'bottom'
  const innings: Array<number | null> = []
  const linescore = state.liveData.linescore
  const reached = linescore.currentInning
  const played = new Set(
    playsOf(state)
      .filter(
        play =>
          play.about.halfInning === half &&
          (play.playEvents.length > 0 || isCarriedScore(play))
      )
      .map(play => play.about.inning)
  )
  for (let inning = 1; inning <= reached; inning++) {
    const now =
      !state.final &&
      inning === reached &&
      linescore.isTopInning === (half === 'top')
    const started = inning < reached || played.has(inning) || now
    const hidden =
      from != null &&
      (inning < from.inning ||
        (inning === from.inning && half === 'top' && from.half === 'bottom'))
    innings.push(started && !hidden ? 0 : null)
  }
  const total = side === 'away' ? 'awayScore' : 'homeScore'
  let score = 0
  for (const play of playsOf(state)) {
    const index = play.about.inning - 1
    const before = score
    score = play.result[total] ?? score
    // A score of two totals is carried whole by the half it opens in.
    if (isCarriedScore(play) && innings[index] != null)
      innings[index] = Math.max(0, (innings[index] ?? 0) + score - before)
    if (play.about.halfInning !== half) continue
    if (innings[index] == null) continue
    for (const runner of play.runners)
      if (runner.movement.runScored === true && !runner.movement.isOut)
        innings[index] = (innings[index] ?? 0) + 1
  }
  return innings
}

/**
 * A side's Team line among its pitchers: the runs charged to the team, and,
 * as the stats builder's Team line, no other figure.
 */
export function teamPitchingLine(charged: {
  r: number
  er: number
}): ReplayPitchingLine {
  return {
    id: SELF_PITCH_ID,
    name: SELF_PITCH.fullName,
    outs: 0,
    ip: inningsPitched(0),
    h: 0,
    r: charged.r,
    er: charged.er,
    bb: 0,
    k: 0,
    hbp: null,
    strikes: null,
    pc: null,
    lbfp: null,
    current: false
  }
}

export function replayBoxScore(
  state: GameState,
  from: ReplayBoxScore['from'] = null
): ReplayBoxScore {
  const plays = playsOf(state)
  const lines = statLines(plays)
  const names = namesOf(state)
  const runs = new Map<number, { r: number; er: number }>()
  // The runs charged to each fielding side's team, not a pitcher.
  const teamRuns: Record<Side, { r: number; er: number }> = {
    away: { r: 0, er: 0 },
    home: { r: 0, er: 0 }
  }
  for (const play of plays)
    for (const runner of play.runners) {
      if (runner.movement.runScored !== true || runner.movement.isOut) continue
      const id =
        runner.details.responsiblePitcher?.id ?? play.matchup.pitcher.id
      const line =
        runner.details.chargedToTeam === true
          ? teamRuns[play.about.halfInning === 'top' ? 'home' : 'away']
          : (runs.get(id) ?? { r: 0, er: 0 })
      line.r++
      if (runner.details.earned === true) line.er++
      if (runner.details.chargedToTeam !== true) runs.set(id, line)
    }
  const offense = state.liveData.linescore.offense.batter?.id
  const linescore = state.liveData.linescore
  const side = (which: Side): ReplaySide => {
    const team = state.liveData.boxscore.teams[which]
    const atBat = linescore.isTopInning === (which === 'away')
    const batting = slots(state, which).flatMap(chain =>
      chain.map((id, index): ReplayBattingLine => {
        const line = lines.batting[id]
        return {
          id,
          name: names.get(id) ?? '',
          ab: line?.ab ?? 0,
          r: line?.r ?? 0,
          h: line?.h ?? 0,
          rbi: line?.rbi ?? 0,
          bb: line?.bb ?? 0,
          k: line?.k ?? 0,
          sub: index > 0,
          current: atBat && !state.final && id === offense
        }
      })
    )
    const mound = linescore.defense.P?.id
    const pitching = pitchers(state, which).map((id): ReplayPitchingLine => {
      const line = lines.pitching[id]
      const charged = runs.get(id)
      const outs = line?.outs ?? 0
      const pc = team.pitchCounts[id] ?? 0
      return {
        id,
        name: names.get(id) ?? '',
        outs,
        ip: inningsPitched(outs),
        h: line?.h ?? 0,
        r: charged?.r ?? 0,
        er: charged?.er ?? 0,
        bb: line?.bb ?? 0,
        k: line?.k ?? 0,
        hbp: line?.hbp ?? 0,
        // Seeded pitch totals have no strike history. A partial count must not
        // appear beside the complete pitch total as though it were complete.
        strikes:
          pc > (line?.pitches ?? 0) ? null : line == null ? 0 : line.strikes,
        pc,
        // From the whole count, so pitches seeded before the record began
        // are before its last batter's too.
        lbfp: lastBatterFirstPitch(pc, line?.toLastBatter ?? 0),
        current: !atBat && !state.final && id === mound
      }
    })
    const charged = teamRuns[which]
    if (charged.r > 0) pitching.push(teamPitchingLine(charged))
    const totals = linescore.teams[which]
    return {
      name: state.gameData.teams[which].name,
      batting,
      pitching,
      innings: runsByInning(state, which, from),
      runs: totals.runs,
      hits: totals.hits,
      errors: totals.errors
    }
  }
  return {
    away: side('away'),
    home: side('home'),
    from,
    statFlags: statFlagsOf(rulesOf(state).rules)
  }
}

/** A side's batting added up, for the line under its batters. */
export interface ReplayBattingTotals {
  ab: number
  r: number
  h: number
  rbi: number
  bb: number
  k: number
}

/** A side's pitching added up, its innings counted as outs. */
export interface ReplayPitchingTotals {
  outs: number
  ip: string
  h: number
  r: number
  er: number
  bb: number
  k: number
  hbp: number | null
  strikes: number | null
  pc: number | null
}

/**
 * The totals line under a side's batters: each column the sum of the lines
 * above it, a batter yet to bat adding his noughts.
 */
export function battingTotals(
  lines: readonly ReplayBattingLine[]
): ReplayBattingTotals {
  const sum = (field: keyof ReplayBattingTotals): number =>
    lines.reduce((total, line) => total + line[field], 0)
  return {
    ab: sum('ab'),
    r: sum('r'),
    h: sum('h'),
    rbi: sum('rbi'),
    bb: sum('bb'),
    k: sum('k')
  }
}

/**
 * The totals line under a side's pitchers. Innings are added as outs and
 * written the usual way, so one and a third and one and two thirds are `3.0`.
 * The Team line adds its runs, and leaves the pitchers' counts as they are.
 */
export function pitchingTotals(
  lines: readonly ReplayPitchingLine[]
): ReplayPitchingTotals {
  const sum = (field: 'outs' | 'h' | 'r' | 'er' | 'bb' | 'k'): number =>
    lines.reduce((total, line) => total + line[field], 0)
  const nullableSum = (field: 'hbp' | 'strikes' | 'pc'): number | null =>
    lines
      .filter(line => !isSelfPitch(line.id))
      .reduce<number | null>(
        (total, line) => addStatCount(total, line[field]),
        0
      )
  const outs = sum('outs')
  return {
    outs,
    ip: inningsPitched(outs),
    h: sum('h'),
    r: sum('r'),
    er: sum('er'),
    bb: sum('bb'),
    k: sum('k'),
    hbp: nullableSum('hbp'),
    strikes: nullableSum('strikes'),
    pc: nullableSum('pc')
  }
}

/** Where a timeline's own scoring begins, when earlier plays were imported. */
export function scoredFrom(
  start: GameState,
  derived: number
): ReplayBoxScore['from'] {
  if (derived === 0) return null
  const linescore = start.liveData.linescore
  return {
    inning: linescore.currentInning,
    half: linescore.isTopInning ? 'top' : 'bottom'
  }
}
