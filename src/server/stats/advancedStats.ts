import {
  type AdvancedStats,
  emptyAdvancedStats
} from '../../common/advancedStats'
import { battedBallOf, type HardHitRule } from '../../common/battedBall'
import type { GameRulesForGame } from '../../common/gameRules/forGame'
import type { GumboPlay } from '../../common/gumboPlay'
import {
  isRecordedPitch,
  pitchCall,
  pitchStrike,
  pitchSwing,
  strikeoutLooking
} from '../../common/pitchStrike'
import { addStatCount } from '../../common/statExtras'
import { type ChargedPlay, HIT_TYPES, SAC_BUNTS, SAC_FLIES } from './gumboStats'
import {
  type Base,
  basesAfter,
  basesAt,
  basesBefore,
  entryIndex,
  isBase,
  type PlateAppearance,
  runnerKey,
  runnerMoves
} from './plateAppearances'

/** The most pitches a "<13" half-inning takes. */
const SHORT_INNING_PITCHES = 13

const WALKS = new Set(['walk', 'intent_walk'])
const EXTRA_BASE_HITS = new Set(['double', 'triple', 'home_run'])

type Doc = Record<string, unknown>
const doc = (value: unknown): Doc =>
  value != null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Doc)
    : {}
const list = (value: unknown): Doc[] =>
  Array.isArray(value) ? value.map(doc) : []

/**
 * What is known of a play's pitches. `expandedGameStatLines` reads them once,
 * and the simple line's figures and these are all counted from that, so no
 * two can disagree on which pitches there were, whose, or whether all are
 * recorded.
 */
export interface PlayPitches {
  /** Each recorded pitch in order: its event, and who threw it. */
  thrown: Array<{ index: number; details: Doc; by: number | null }>
  /**
   * The last one filed as a pitch, though it may have been none thrown, as an
   * automatic strike is: how a strikeout ended.
   */
  last: Doc
  /** Who has pitches here that are not recorded; empty when all are. */
  missingFor: Array<number | null>
}

const NO_PITCHES: PlayPitches = { thrown: [], last: {}, missingFor: [] }

/** A walked batter still on base: whose walk, and whether it led off the half. */
interface WalkedRunner {
  pitcherId: number | null
  leadoff: boolean
}

/** One half-inning's plate appearances and pitching, as they come. */
interface Half {
  /** Whether its earlier plays, and so its first batter, are known. */
  known: boolean
  /** Its plate appearances: whose batter each was, and whether he was put out. */
  faced: Array<{ pitcherId: number | null; putOut: boolean; cleanOut: boolean }>
  /** Everyone charged with a batter, a pitch or an out. */
  pitchers: Set<number | null>
  outs: number
  walks: number
  /** Null once some of its pitches are not recorded. */
  pitches: number | null
  /** Whether a plate appearance began with a runner on. */
  runners: boolean
}

const newHalf = (known: boolean): Half => ({
  known,
  faced: [],
  pitchers: new Set(),
  outs: 0,
  walks: 0,
  pitches: 0,
  runners: false
})

/**
 * Pitches thrown after the count reached two strikes, from the count each
 * event left, or from the pitches' own calls where an import wrote none. The
 * count starts where the game's rules start it.
 */
function pitchesAfterTwoStrikes(
  events: readonly Doc[],
  rules: GameRulesForGame
): number {
  const two = rules.rules.strikesForOut - 1
  let strikes = rules.rules.startStrikes
  let after = 0
  for (const event of events) {
    const details = doc(event.details)
    const pitch = event.isPitch === true && isRecordedPitch(details)
    if (pitch && strikes >= two) after++
    const left = doc(event.count).strikes
    if (typeof left === 'number') strikes = left
    else if (pitch && pitchCall(details) === 'strike')
      strikes = Math.min(strikes + 1, two)
  }
  return after
}

/**
 * How a plate appearance ended for its batter: whether he was put out on the
 * play, and whether its result made an out of anybody (a fielder's choice).
 * An out made earlier in the plate appearance, a runner caught stealing
 * mid-count, is not its result's.
 */
function outsOf(play: GumboPlay): { putOut: boolean; madeOut: boolean } {
  const batter = runnerKey(play.matchup?.batter)
  const entries = list(play.runners).filter(entry => entry.movement != null)
  const own = entries.filter(
    entry => runnerKey(doc(entry.details).runner) === batter
  )
  const at = own.map(entry => doc(entry.details).playIndex).at(-1)
  const isOut = (entry: Doc): boolean => doc(entry.movement).isOut === true
  return {
    putOut: own.some(isOut),
    madeOut: entries.some(entry => {
      const index = doc(entry.details).playIndex
      return (
        isOut(entry) &&
        (typeof index !== 'number' || typeof at !== 'number' || index >= at)
      )
    })
  }
}

/**
 * The event a play's result came on: the one its batter went, or was put out,
 * on, or its last pitch where he has no entry. What came before it, a steal or
 * a runner caught, came during the plate appearance. Infinity where the play
 * says neither: all it dates came before its end.
 */
function resultIndex(play: GumboPlay, thrown: PlayPitches['thrown']): number {
  const batter = runnerKey(play.matchup?.batter)
  const own = list(play.runners).flatMap(entry => {
    const index = entryIndex(entry)
    return index != null &&
      doc(entry.movement).start == null &&
      runnerKey(doc(entry.details).runner) === batter
      ? [index]
      : []
  })
  return own.length > 0
    ? Math.min(...own)
    : (thrown[thrown.length - 1]?.index ?? Infinity)
}

/** A play's runner entries in groups, one an event, in the order they came. */
function stagesOf(play: GumboPlay): Doc[][] {
  const stages = new Map<number, Doc[]>()
  for (const entry of list(play.runners)) {
    const index = doc(entry.details).playIndex
    const at = typeof index === 'number' ? index : Infinity
    stages.set(at, [...(stages.get(at) ?? []), entry])
  }
  return [...stages.entries()].sort(([a], [b]) => a - b).map(([, it]) => it)
}

/**
 * Each player's advanced counts for one game, by gumbo id: one pass over its
 * plays, by the pitches, charges and plate appearances the simple lines were
 * made of, so the batter, the pitcher, the outs and the bases are theirs. A
 * player it has no figure for is not in the map. `ipPitches` and `ipOuts` are
 * left at 0: they are the simple line's, which this never sees.
 */
export function advancedCounts(
  plays: GumboPlay[],
  pitchesOf: ReadonlyMap<GumboPlay, PlayPitches>,
  charges: readonly ChargedPlay[],
  rows: readonly PlateAppearance[],
  rules: GameRulesForGame,
  hardHit: HardHitRule
): Map<number, AdvancedStats> {
  const counts = new Map<number, AdvancedStats>()
  // A figure for nobody known is counted for nobody, as on the lines.
  const nobody = emptyAdvancedStats()
  const of = (id: number | null): AdvancedStats => {
    if (id == null) return nobody
    const held = counts.get(id) ?? emptyAdvancedStats()
    counts.set(id, held)
    return held
  }
  const bases = basesBefore(plays)
  const chargeAt = new Map(charges.map(charge => [charge.playIndex, charge]))
  // `rowsOf` makes one of these for each charged plate appearance, in order.
  const appearances = rows.filter(row => row.isPa)
  let nextAppearance = 0

  let halfKey = ''
  let half = newHalf(false)
  let walked = new Map<Base, WalkedRunner>()

  const finishHalf = (): void => {
    const { faced, pitchers } = half
    if (!half.known || faced.length === 0) return
    const [first, second] = faced
    if (first.putOut) {
      of(first.pitcherId).pitching.leadoffOut++
      if (second?.putOut && second.pitcherId === first.pitcherId)
        of(first.pitcherId).pitching.firstTwoOut++
    }
    if (pitchers.size !== 1 || half.outs < 3) return
    const { pitching } = of(first.pitcherId)
    if (
      faced.length === 3 &&
      !half.runners &&
      faced.every(batter => batter.cleanOut)
    )
      pitching.cleanInnings++
    if (half.pitches != null && half.pitches <= SHORT_INNING_PITCHES)
      pitching.shortInnings++
    if (half.walks === 0) pitching.noWalkInnings++
  }

  for (const [playIndex, play] of plays.entries()) {
    const key = `${String(play.about.inning)}:${String(play.about.halfInning)}`
    if (key !== halfKey) {
      finishHalf()
      halfKey = key
      half = newHalf(bases[playIndex] != null)
      walked = new Map()
    }
    const charge = chargeAt.get(playIndex)
    const isWalk = charge != null && WALKS.has(charge.eventType)
    const leadoff = half.known && half.faced.length === 0

    // Who walked on, and who of them came round. A man sent in to run is
    // followed by the base he took over.
    const batterKey = runnerKey(play.matchup?.batter)
    for (const stage of stagesOf(play)) {
      const moves = runnerMoves(stage)
      const next = new Map(walked)
      for (const move of moves) if (isBase(move.start)) next.delete(move.start)
      for (const move of moves) {
        const runner = isBase(move.start)
          ? walked.get(move.start)
          : isWalk && move.key === (batterKey ?? move.key)
            ? { pitcherId: charge.pitcherId, leadoff }
            : undefined
        if (runner == null || move.out) continue
        if (isBase(move.end)) next.set(move.end, runner)
        else if (move.end === 'score') {
          const { pitching } = of(runner.pitcherId)
          pitching.walksScored++
          if (runner.leadoff) pitching.leadoffWalksScored++
        }
      }
      walked = next
    }

    // Every pitch counts, whatever became of the play it was thrown in.
    const { thrown, last, missingFor } = pitchesOf.get(play) ?? NO_PITCHES
    const outcome = play.result.description
    const swings = thrown.map((pitch, at) =>
      pitchSwing(pitch.details, at === thrown.length - 1 ? outcome : undefined)
    )
    thrown.forEach((pitch, at) => {
      half.pitchers.add(pitch.by)
      const swing = swings[at]
      if (swing == null) return
      const { pitching } = of(pitch.by)
      pitching.swingKnown++
      if (swing.miss) pitching.swingMisses++
    })
    for (const by of missingFor) half.pitchers.add(by)
    if (missingFor.length > 0) half.pitches = null
    else if (half.pitches != null) half.pitches += thrown.length

    const before = bases[playIndex]
    const result = resultIndex(play, thrown)
    // Whether a runner was in scoring position as an event of it came; null
    // where who was on base is not known. MLB counts each pitch by where the
    // runners were as it was thrown, and a plate appearance by where they were
    // as its result came.
    const scoringAt = (index: number): boolean | null => {
      if (before == null) return null
      const on = basesAt(before, play, Math.min(index, result))
      return on.has('2B') || on.has('3B')
    }
    thrown.forEach((pitch, at) => {
      const there = scoringAt(pitch.index)
      if (there === false) return
      const { risp } = of(pitch.by).pitching
      const strike = pitchStrike(pitch.details)
      risp.pitches = addStatCount(risp.pitches, there ? 1 : null)
      risp.strikes = addStatCount(risp.strikes, there ? strike : null)
      const swing = swings[at]
      if (!there || swing == null) return
      risp.swingKnown++
      if (swing.swing) risp.swings++
      if (swing.miss) risp.swingMisses++
    })
    const inScoring = scoringAt(result)
    // Pitches not recorded may have been thrown there if anybody was at all.
    if (
      missingFor.length > 0 &&
      [...list(play.runners).map(entryIndex), result].some(
        index => index != null && scoringAt(index) !== false
      )
    )
      for (const by of missingFor) {
        const { risp } = of(by).pitching
        risp.pitches = null
        risp.strikes = null
      }

    if (charge == null) continue
    for (const each of charge.outs) {
      half.pitchers.add(each.pitcherId)
      half.outs += each.outs
    }
    if (!charge.isPa) continue

    const row = appearances[nextAppearance++]
    const { eventType } = charge
    const { batting } = of(charge.batterId)
    const { pitching } = of(charge.pitcherId)
    const isHit = HIT_TYPES.has(eventType)
    const { putOut, madeOut } = outsOf(play)
    // A runner thrown out on a hit or a walk is not the batter's out.
    const endedInOut =
      madeOut &&
      !isHit &&
      !isWalk &&
      eventType !== 'hit_by_pitch' &&
      eventType !== 'catcher_interf'
    const pitched = thrown.length > 0

    half.pitchers.add(charge.pitcherId)
    half.faced.push({
      pitcherId: charge.pitcherId,
      putOut,
      cleanOut: putOut && endedInOut
    })
    if (row.onFirst === true || row.onSecond === true || row.onThird === true)
      half.runners = true
    if (isWalk) half.walks++
    if (isWalk && leadoff) pitching.leadoffWalks++

    // The ball in play.
    const ball = battedBallOf(play, hardHit)
    for (const side of [batting, pitching]) {
      if (ball?.kind != null) {
        side.battedBalls++
        if (ball.kind === 'line') side.ld++
        else if (ball.kind === 'fly') side.fb++
        else side.gb++
      }
      if (ball?.hard != null) {
        side.hardKnown++
        if (ball.hard) side.hhb++
      }
    }
    if (endedInOut && ball?.kind != null) {
      if (ball.kind === 'ground') pitching.groundOuts++
      else pitching.airOuts++
    }

    // The batter's plate appearance.
    const afterTwo = pitchesAfterTwoStrikes(
      list((play as Doc).playEvents),
      rules
    )
    const quality =
      afterTwo >= 3 ||
      thrown.length >= 6 ||
      ball?.hard === true ||
      isWalk ||
      EXTRA_BASE_HITS.has(eventType) ||
      SAC_BUNTS.has(eventType) ||
      SAC_FLIES.has(eventType)
    if (quality) batting.qab++
    if (pitched) {
      batting.pitchedPa++
      batting.ps += thrown.length
      if (quality) batting.pitchedQab++
      if (afterTwo >= 3) batting.twoStrikeThree++
      if (thrown.length >= 6) batting.sixPitch++
    }
    if (endedInOut && before != null)
      batting.lob += [...basesAfter(before, play).values()].filter(
        runner => runner !== batterKey
      ).length
    // Two were out as its result came, a runner caught during it included.
    const caughtDuring = list(play.runners).filter(entry => {
      const index = entryIndex(entry)
      return (
        index != null && index < result && doc(entry.movement).isOut === true
      )
    }).length
    if (row.outsBefore != null && row.outsBefore + caughtDuring === 2)
      of(charge.hitterId).batting.twoOutRbi += charge.rbi
    if (
      eventType === 'grounded_into_double_play' ||
      (eventType === 'double_play' && ball?.kind === 'ground')
    )
      batting.gidp++
    if (
      eventType === 'grounded_into_triple_play' ||
      (eventType === 'triple_play' && ball?.kind === 'ground')
    )
      batting.gitp++

    // The pitcher's batter faced.
    const own = thrown.filter(pitch => pitch.by === charge.pitcherId).length
    if (pitched) {
      pitching.pitchedBf++
      pitching.bfPitches += own
      if (thrown.length <= 3) pitching.threePitchBf++
    }
    const inPlayAtBat = charge.isAb && !charge.isK && eventType !== 'home_run'
    if (inPlayAtBat || SAC_FLIES.has(eventType)) pitching.babipBalls++
    if (isHit && eventType !== 'home_run') pitching.babipHits++

    // The first pitch is its thrower's, and so is how what it began ended.
    const firstBy = thrown[0]?.by ?? null
    const firstCall = thrown.length === 0 ? null : pitchCall(thrown[0].details)
    const strikeOne = firstCall === 'strike' || firstCall === 'inPlay'
    if (firstCall != null) {
      const { pitching: first } = of(firstBy)
      first.firstPitchKnown++
      if (strikeOne) {
        first.fps++
        if (endedInOut) first.fpsOut++
        else if (isWalk) first.fpsWalk++
        else if (isHit) first.fpsHit++
      }
    }

    const looking = charge.isK ? strikeoutLooking(last, outcome) : 0
    // One looking, or that may have been, where a runner may have been too.
    if (inScoring == null && looking !== 0) pitching.risp.kl = null
    if (inScoring !== true) continue

    // With a runner in scoring position: the same line again.
    const bat = batting.risp
    const pit = pitching.risp
    bat.pa++
    pit.bf++
    if (charge.isAb) {
      bat.ab++
      pit.ab++
    }
    if (isHit) {
      bat.h++
      pit.h++
      if (eventType === 'single') bat.singles++
      else if (eventType === 'double') bat.doubles++
      else if (eventType === 'triple') bat.triples++
      else {
        bat.hr++
        pit.hr++
      }
    }
    if (isWalk) {
      bat.bb++
      pit.bb++
    }
    if (charge.isK) {
      bat.k++
      pit.k++
      pit.kl = addStatCount(pit.kl, looking)
    }
    if (eventType === 'hit_by_pitch') {
      bat.hbp++
      pit.hbp++
    }
    if (SAC_BUNTS.has(eventType)) bat.sh++
    if (SAC_FLIES.has(eventType)) bat.sf++
    if (eventType === 'field_error') bat.roe++
    of(charge.hitterId).batting.risp.rbi += charge.rbi
    if (pitched) {
      pit.pitchedBf++
      // Those thrown once a runner was there, as `#P` beside it counts them.
      pit.bfPitches += thrown.filter(
        pitch =>
          pitch.by === charge.pitcherId && scoringAt(pitch.index) === true
      ).length
    }
    if (firstCall != null) {
      const first = of(firstBy).pitching.risp
      first.firstPitchKnown++
      if (strikeOne) first.fps++
    }
  }
  finishHalf()
  return counts
}
