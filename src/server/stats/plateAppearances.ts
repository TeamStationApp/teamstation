import { type GumboPlay, isCarriedScore } from '../../common/gumboPlay'
import { isRecordedPitch, pitchCall } from '../../common/pitchStrike'
import type { GameTeams } from '../events/eventWrite'
import {
  type ChargedPlay,
  gameStatLines,
  HIT_TYPES,
  SAC_BUNTS,
  SAC_FLIES
} from './gumboStats'

/**
 * Each plate appearance of a game and the state its result came in: the outs
 * and the runners on base; and how its first pitch went. The stats builder writes
 * them beside the game's lines. They are what `gameStatLines` charged, play
 * by play, as it charged it — the batter a two-strike strikeout belongs to,
 * the pitcher an inherited walk belongs to, each pitcher's outs — so their
 * sums are the lines' figures, and they can be split in SQL.
 *
 * Outs made on the bases before a result or on a play that is no plate
 * appearance (a runner caught stealing, picked off), or charged to another
 * pitcher than the plate appearance's, are a row of their own with `isPa`
 * false. So are pitches another pitcher threw, or that were thrown with other
 * outs or runners than the result came with. So a pitcher's outs and pitches
 * add up as on his line.
 */
export interface PlateAppearance {
  /** False for a row that only carries outs, pitches or a run batted in. */
  isPa: boolean
  atBatIndex: number
  inning: number
  halfInning: 'top' | 'bottom'
  batterGumboId: number | null
  pitcherGumboId: number | null
  battingTeamId: string | null
  pitchingTeamId: string | null
  /**
   * The outs as what the row holds came: just before a plate appearance's
   * result, or as its pitches were thrown or its outs made. Null, with the
   * runners, where the half's earlier plays are not known.
   */
  outsBefore: number | null
  /** Null where the runners are not known. */
  onFirst: boolean | null
  onSecond: boolean | null
  onThird: boolean | null
  /**
   * The batter's: his plate appearance's first pitch and every pitch of it.
   * On a row of a pitcher's pitches or outs alone, how the play's first pitch
   * went when he threw that one too but it is counted on another row of his.
   */
  firstPitch: FirstPitch | null
  pitches: number
  /** The row's pitcher's: the first pitch if he threw it, the pitches he threw. */
  firstPitchThrown: FirstPitch | null
  pitchesThrown: number
  ab: number
  h: number
  singles: number
  doubles: number
  triples: number
  hr: number
  bb: number
  k: number
  hbp: number
  ci: number
  sf: number
  sh: number
  rbi: number
  outsMade: number
}

export type Base = '1B' | '2B' | '3B'
const BASES = new Set<unknown>(['1B', '2B', '3B'])
export const isBase = (value: unknown): value is Base => BASES.has(value)

function isRecord(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value)
}

export type FirstPitch = 'ball' | 'strike' | 'inPlay' | 'other'

/**
 * A play's pitches, in order: each one's event index, its pitcher when the
 * event names him, and how it went.
 */
function pitchesOf(
  play: GumboPlay
): Array<{ index: number; player: unknown; call: FirstPitch }> {
  const events: unknown = (play as Record<string, unknown>).playEvents
  if (!Array.isArray(events)) return []
  return events.flatMap((event: unknown, at: number) => {
    if (!isRecord(event) || event.isPitch !== true) return []
    const details = isRecord(event.details) ? event.details : {}
    if (!isRecordedPitch(details)) return []
    const call: FirstPitch = pitchCall(details) ?? 'other'
    return [
      {
        index: typeof event.index === 'number' ? event.index : at,
        player: event.player,
        call
      }
    ]
  })
}

/** Where one runner began and ended a run of runner entries. */
export interface RunnerMove {
  /** The man, as `runnerKey` names him, or an `entry:` place for one unnamed. */
  key: string
  start: unknown
  end: unknown
  out: boolean
}

/** A stored player as a key: his id, else his name; null for neither. */
export function runnerKey(player: unknown): string | null {
  if (!isRecord(player)) return null
  return typeof player.id === 'number'
    ? `id:${player.id}`
    : typeof player.fullName === 'string'
      ? `name:${player.fullName}`
      : null
}

/** Each runner of these entries once: where he started, and where he ended. */
export function runnerMoves(entries: readonly unknown[]): RunnerMove[] {
  const moves = new Map<string, RunnerMove>()
  entries.forEach((entry, index) => {
    const row = isRecord(entry) ? entry : {}
    const movement = row.movement
    if (!isRecord(movement)) return
    const details = isRecord(row.details) ? row.details : {}
    // A runner with neither id nor name is followed by where he went: an
    // entry starting where an earlier one of this play ended is his next.
    const key =
      runnerKey(details.runner) ??
      [...moves.values()].find(
        move =>
          move.key.startsWith('entry:') &&
          !move.out &&
          move.end === movement.start
      )?.key ??
      `entry:${index}`
    const held = moves.get(key)
    const out = movement.isOut === true
    if (held == null)
      moves.set(key, { key, start: movement.start, end: movement.end, out })
    else {
      held.end = movement.end
      held.out = held.out || out
    }
  })
  return [...moves.values()]
}

/**
 * Who is on base after a play, from who was before and its runners: each
 * runner leaves the base he started the play on, and ends where his last
 * movement in the play put him, unless he was put out or scored. A runner
 * placed as the play began starts nowhere, and leaves the base `bases` may
 * have him on already; one unnamed leaves none, since his key is only his
 * place in his own play, which another's may share.
 */
export function basesAfter(
  bases: Map<Base, string>,
  play: GumboPlay
): Map<Base, string> {
  if (!Array.isArray(play.runners)) return bases
  const moves = runnerMoves(play.runners)
  const next = new Map(bases)
  for (const move of moves) {
    if (isBase(move.start)) next.delete(move.start)
    else if (!move.key.startsWith('entry:'))
      for (const [base, key] of bases) if (key === move.key) next.delete(base)
  }
  for (const move of moves)
    if (!move.out && isBase(move.end)) next.set(move.end, move.key)
  return next
}

/**
 * Who was on base as an event of a play came: who was before the play, and
 * where its runners' earlier events, a steal between pitches, put them since.
 * An entry that names no event came with the play's result.
 */
export function basesAt(
  before: Map<Base, string>,
  play: GumboPlay,
  index: number
): Map<Base, string> {
  const earlier = (play.runners ?? []).filter(entry => {
    const at = entryIndex(entry)
    return at != null && at < index
  })
  return basesAfter(before, { ...play, runners: earlier })
}

/** The event of its play a runner's entry came with, where it names one. */
export function entryIndex(entry: unknown): number | null {
  const details = isRecord(entry) ? entry.details : null
  const index = isRecord(details) ? details.playIndex : null
  return typeof index === 'number' ? index : null
}

/**
 * Runners put on base before a play's first pitch, as the extra-innings
 * runner is: an entry that starts nowhere and is not the batter.
 */
function placedRunners(play: GumboPlay): GumboPlay {
  if (!Array.isArray(play.runners)) return { ...play, runners: [] }
  const batter: Record<string, unknown> = isRecord(play.matchup?.batter)
    ? play.matchup.batter
    : {}
  const placed = play.runners.filter(entry => {
    const row: Record<string, unknown> = entry
    if (!isRecord(row.movement) || row.movement.start != null) return false
    if (!isBase(row.movement.end)) return false
    const details = isRecord(row.details) ? row.details : {}
    const runner = isRecord(details.runner) ? details.runner : {}
    if (runner.id != null || batter.id != null) return runner.id !== batter.id
    return runner.fullName !== batter.fullName
  })
  return { ...play, runners: placed }
}

/**
 * Who was on base as each play's plate appearance began, by its place in
 * the list: a placed runner already on. Null for the half the recorded
 * plays begin in, when they do not begin at the game's first plate
 * appearance: who was on base then is not known, nor how many were out.
 * Null too for the half a game's carried score opened it in, unless that is
 * the top of the 1st with no run in: what was played of it is not known.
 */
export function basesBefore(
  plays: GumboPlay[]
): Array<Map<Base, string> | null> {
  const before: Array<Map<Base, string> | null> = []
  const halfOf = ({ about }: GumboPlay): string =>
    `${String(about.inning)}:${String(about.halfInning)}`
  const opened = plays.findLast(isCarriedScore)
  const unknownHalf =
    plays[0] == null
      ? null
      : plays[0].about.atBatIndex !== 0
        ? halfOf(plays[0])
        : opened == null || opensTheGame(opened)
          ? null
          : halfOf(opened)
  let half: string | null = null
  let bases = new Map<Base, string>()
  for (const play of plays) {
    const key = halfOf(play)
    if (key !== half) {
      half = key
      bases = new Map()
    }
    const placed = basesAfter(bases, placedRunners(play))
    before.push(key === unknownHalf ? null : placed)
    bases = basesAfter(bases, play)
  }
  return before
}

/** Whether a carried score is that of a game nothing was played of. */
const opensTheGame = ({ about, result }: GumboPlay): boolean =>
  about.inning === 1 &&
  about.halfInning === 'top' &&
  (result.awayScore ?? 0) === 0 &&
  (result.homeScore ?? 0) === 0

/** A game's plate appearances, and its rows of outs alone, in order. */
export function plateAppearances(
  plays: GumboPlay[],
  teams: GameTeams,
  known: ReadonlySet<number>
): PlateAppearance[] {
  const charged: ChargedPlay[] = []
  const result = gameStatLines(plays, teams, known, play => {
    charged.push(play)
  })
  // A game whose plays do not add up has no lines, and so no rows either.
  return result.kind === 'lines' ? rowsOf(plays, charged) : []
}

/**
 * The event a play's result came on: the one its batter went, or was put out,
 * on, or its last pitch where he has no entry. What came before it, a steal or
 * a runner caught, came during the plate appearance. Infinity where the play
 * says neither: all it dates came before its end.
 */
export function resultIndex(
  play: GumboPlay,
  thrown: ReadonlyArray<{ index: number }>
): number {
  const batter = runnerKey(play.matchup?.batter)
  const own = (play.runners ?? []).flatMap((entry: unknown) => {
    const index = entryIndex(entry)
    const { movement, details }: Record<string, unknown> = isRecord(entry)
      ? entry
      : {}
    return index != null &&
      (isRecord(movement) ? movement.start : null) == null &&
      runnerKey(isRecord(details) ? details.runner : null) === batter
      ? [index]
      : []
  })
  return own.length > 0
    ? Math.min(...own)
    : (thrown[thrown.length - 1]?.index ?? Infinity)
}

/** The outs a play dates, by the event each came on, in the order it has them. */
function datedOuts(
  play: GumboPlay
): Array<{ index: number; pitcher: unknown }> {
  return (play.runners ?? []).flatMap((entry: unknown) => {
    const index = entryIndex(entry)
    const { movement, details }: Record<string, unknown> = isRecord(entry)
      ? entry
      : {}
    return index != null && isRecord(movement) && movement.isOut === true
      ? [{ index, pitcher: isRecord(details) ? details.pitcher : null }]
      : []
  })
}

type RowState = Pick<
  PlateAppearance,
  'outsBefore' | 'onFirst' | 'onSecond' | 'onThird'
>
/** One pitcher's pitches of a play that were thrown in one state. */
interface Thrown {
  pitcherId: number | null
  state: RowState
  pitches: number
}
const UNKNOWN_STATE: RowState = {
  outsBefore: null,
  onFirst: null,
  onSecond: null,
  onThird: null
}

/**
 * The rows of plays as `gameStatLines` charged them: the builder passes what
 * the run that made the game's lines reported, so both come from one walk.
 *
 * Each row is filed under the outs and the runners as what it holds came, as
 * MLB counts them: a plate appearance just before its result, a pitch as it
 * was thrown, an out on the bases as it was made. So when a runner steals
 * second mid-count, the plate appearance is one with a runner in scoring
 * position, and the pitches thrown before he went are a row of their own.
 */
export function rowsOf(
  plays: GumboPlay[],
  charges: readonly ChargedPlay[]
): PlateAppearance[] {
  const bases = basesBefore(plays)
  const out: PlateAppearance[] = []
  for (const charged of charges) {
    const { eventType } = charged
    const play = plays[charged.playIndex]
    const before = bases[charged.playIndex]
    const pitches = pitchesOf(play)
    const outs = datedOuts(play)
    const result = resultIndex(play, pitches)
    /** The outs and the runners as an event of the play came. */
    const stateAt = (index: number): RowState => {
      if (before == null) return UNKNOWN_STATE
      const on = basesAt(before, play, index)
      return {
        outsBefore:
          charged.outsBefore + outs.filter(each => each.index < index).length,
        onFirst: on.has('1B'),
        onSecond: on.has('2B'),
        onThird: on.has('3B')
      }
    }
    // What a play that is no plate appearance leaves undated came at its end.
    const resultState = stateAt(charged.isPa ? result : Infinity)
    const row = (
      state: RowState,
      fields: Partial<PlateAppearance>
    ): PlateAppearance => ({
      isPa: false,
      atBatIndex: charged.atBatIndex,
      inning: charged.inning,
      halfInning: charged.halfInning,
      batterGumboId: null,
      pitcherGumboId: null,
      battingTeamId: charged.battingTeamId,
      pitchingTeamId: charged.pitchingTeamId,
      ...state,
      firstPitch: null,
      pitches: 0,
      firstPitchThrown: null,
      pitchesThrown: 0,
      ab: 0,
      h: 0,
      singles: 0,
      doubles: 0,
      triples: 0,
      hr: 0,
      bb: 0,
      k: 0,
      hbp: 0,
      ci: 0,
      sf: 0,
      sh: 0,
      rbi: 0,
      outsMade: 0,
      ...fields
    })
    // A run batted in is the hitter's; when a pinch hitter struck out for
    // the batter he replaced, the plate appearance is the replaced man's and
    // the run batted in the pinch hitter's own row.
    const rbiOnRow = charged.hitterId === charged.batterId ? charged.rbi : 0

    // Each pitch is its thrower's, as on the lines: a pitcher who came or
    // went in the middle of the plate appearance has a row for the pitches
    // that were his, and so do the pitches of a play that is no plate
    // appearance, as an inning ended by a caught stealing mid-count. How the
    // play's first pitch went is counted with its result.
    const thrown = new Map<string, Thrown>()
    const thrownBy = (pitcherId: number | null, state: RowState): Thrown => {
      const { outsBefore, onFirst, onSecond, onThird } = state
      const key = [pitcherId, outsBefore, onFirst, onSecond, onThird].join()
      const held = thrown.get(key) ?? { pitcherId, state, pitches: 0 }
      thrown.set(key, held)
      return held
    }
    const own = charged.isPa ? thrownBy(charged.pitcherId, resultState) : null
    const opener =
      charged.isPa && pitches.length > 0
        ? thrownBy(
            charged.pitcherAt(pitches[0].index, pitches[0].player),
            resultState
          )
        : null
    for (const { index, player } of pitches)
      thrownBy(
        charged.pitcherAt(index, player),
        stateAt(Math.min(index, result))
      ).pitches++

    /** The play's first pitch, for a row beside the one that counts it. */
    const openedBy = (pitcherId: number | null): FirstPitch | null =>
      opener?.pitcherId === pitcherId ? pitches[0].call : null

    // An out on the bases before the result, a runner caught stealing, is a
    // row of its own, and so are any other pitcher's outs on the play.
    const outsLeft = new Map<number | null, number>()
    for (const each of charged.outs)
      outsLeft.set(
        each.pitcherId,
        (outsLeft.get(each.pitcherId) ?? 0) + each.outs
      )
    const outsAlone = new Map<string, PlateAppearance>()
    for (const { index, pitcher } of outs) {
      if (charged.isPa && index >= result) continue
      const named = charged.pitcherAt(index, pitcher)
      // The line may charge it to another than the event names, as where a
      // new pitcher came with no change recorded: it is his, as it was made.
      const pitcherId =
        (outsLeft.get(named) ?? 0) > 0
          ? named
          : [...outsLeft].find(([, left]) => left > 0)?.[0]
      if (pitcherId === undefined) continue
      outsLeft.set(pitcherId, outsLeft.get(pitcherId)! - 1)
      const key = `${String(pitcherId)}:${index}`
      const held =
        outsAlone.get(key) ??
        row(stateAt(index), {
          pitcherGumboId: pitcherId,
          firstPitch: openedBy(pitcherId)
        })
      held.outsMade++
      outsAlone.set(key, held)
    }

    if (charged.isPa) {
      out.push(
        row(resultState, {
          isPa: true,
          batterGumboId: charged.batterId,
          pitcherGumboId: charged.pitcherId,
          firstPitch: pitches[0]?.call ?? null,
          pitches: pitches.length,
          firstPitchThrown: opener === own ? (pitches[0]?.call ?? null) : null,
          pitchesThrown: own?.pitches ?? 0,
          ab: charged.isAb ? 1 : 0,
          h: HIT_TYPES.has(eventType) ? 1 : 0,
          singles: eventType === 'single' ? 1 : 0,
          doubles: eventType === 'double' ? 1 : 0,
          triples: eventType === 'triple' ? 1 : 0,
          hr: eventType === 'home_run' ? 1 : 0,
          bb: eventType === 'walk' || eventType === 'intent_walk' ? 1 : 0,
          k: charged.isK ? 1 : 0,
          hbp: eventType === 'hit_by_pitch' ? 1 : 0,
          ci: eventType === 'catcher_interf' ? 1 : 0,
          sf: SAC_FLIES.has(eventType) ? 1 : 0,
          sh: SAC_BUNTS.has(eventType) ? 1 : 0,
          rbi: rbiOnRow,
          outsMade: outsLeft.get(charged.pitcherId) ?? 0
        })
      )
      outsLeft.delete(charged.pitcherId)
    }
    for (const each of thrown.values()) {
      if (each === own) continue
      out.push(
        row(each.state, {
          pitcherGumboId: each.pitcherId,
          firstPitch: each === opener ? null : openedBy(each.pitcherId),
          firstPitchThrown: each === opener ? pitches[0].call : null,
          pitchesThrown: each.pitches
        })
      )
    }
    if (charged.isPa && rbiOnRow !== charged.rbi)
      out.push(
        row(resultState, {
          batterGumboId: charged.hitterId,
          rbi: charged.rbi
        })
      )
    out.push(...outsAlone.values())
    for (const [pitcherId, outsMade] of outsLeft)
      if (outsMade > 0)
        out.push(row(resultState, { pitcherGumboId: pitcherId, outsMade }))
  }
  return out
}
