import { asObject, asUnknown, type Cleaner } from 'cleaners'

import { asStatCount } from './statCount'

/**
 * The counts behind the advanced stats, as a game's stat rows store them in
 * `advanced`, a column of their own. Each is a count over one game, so a
 * total is their sum and every rate is worked out from the summed counts. A
 * rate's denominator is its own count wherever some plays lack the detail
 * (`pitchedPa`, `firstPitchKnown`, `battedBalls`, `hardKnown`, `swingKnown`),
 * and its numerator counts only among those same ones.
 */
const BATTING = [
  /** Quality at-bats. */
  'qab',
  /** Plate appearances with their pitches recorded, and the quality ones. */
  'pitchedPa',
  'pitchedQab',
  /** Batted balls known to be hard hit or not, and the hard hit. */
  'hardKnown',
  'hhb',
  /** Batted balls with a trajectory, and each kind. */
  'battedBalls',
  'ld',
  'fb',
  'gb',
  /** Runners still on base after his plate appearances that made an out. */
  'lob',
  'twoOutRbi',
  /** Pitches seen. */
  'ps',
  /** Plate appearances with three pitches or more after two strikes. */
  'twoStrikeThree',
  /** Plate appearances of six pitches or more. */
  'sixPitch',
  'gidp',
  'gitp'
] as const

/** Plate appearances that began with a runner on second or third. */
const BATTING_RISP = [
  'pa',
  'ab',
  'h',
  'singles',
  'doubles',
  'triples',
  'hr',
  'rbi',
  'k',
  'bb',
  'hbp',
  'sh',
  'sf',
  'roe'
] as const

const PITCHING = [
  /** His pitches and outs in a game whose pitches are recorded, else 0. */
  'ipPitches',
  'ipOuts',
  /** Batters faced with their pitches recorded, and his pitches to them. */
  'pitchedBf',
  'bfPitches',
  /** Those on or out in three pitches or fewer. */
  'threePitchBf',
  /** Half-innings whose first batter, and first two, he faced and put out. */
  'leadoffOut',
  'firstTwoOut',
  /** Half-innings he pitched alone to three outs: in order, in 13 pitches or fewer, with no walk. */
  'cleanInnings',
  'shortInnings',
  'noWalkInnings',
  /** First pitches he threw, the strikes among them, and how those ended. */
  'firstPitchKnown',
  'fps',
  'fpsOut',
  'fpsWalk',
  'fpsHit',
  /** Batters he walked who scored that half-inning. */
  'walksScored',
  /** Walks to a half-inning's first batter, and those who scored. */
  'leadoffWalks',
  'leadoffWalksScored',
  /** Pitches known to be swung at or not, and the misses. */
  'swingKnown',
  'swingMisses',
  'hardKnown',
  'hhb',
  'battedBalls',
  'ld',
  'fb',
  'gb',
  /** Ground balls, and balls in the air, that made an out. */
  'groundOuts',
  'airOuts',
  /** Hits, and at-bats and sacrifice flies, on balls in play. */
  'babipHits',
  'babipBalls'
] as const

const PITCHING_RISP = [
  'bf',
  'pitchedBf',
  'bfPitches',
  'ab',
  'h',
  'hr',
  'bb',
  'k',
  'hbp',
  'swingKnown',
  'swings',
  'swingMisses',
  'firstPitchKnown',
  'fps'
] as const

type Counts<Key extends string> = Record<Key, number>

export type AdvancedBatting = Counts<(typeof BATTING)[number]> & {
  risp: Counts<(typeof BATTING_RISP)[number]>
}
/** `pitches`, `strikes` and `kl` are exact or null, as on the simple line. */
export type AdvancedPitching = Counts<(typeof PITCHING)[number]> & {
  risp: Counts<(typeof PITCHING_RISP)[number]> & {
    pitches: number | null
    strikes: number | null
    kl: number | null
  }
}
export interface AdvancedStats {
  batting: AdvancedBatting
  pitching: AdvancedPitching
}

function zeros<Key extends string>(keys: readonly Key[]): Counts<Key> {
  return Object.fromEntries(keys.map(key => [key, 0])) as Counts<Key>
}

export function emptyAdvancedStats(): AdvancedStats {
  return {
    batting: { ...zeros(BATTING), risp: zeros(BATTING_RISP) },
    pitching: {
      ...zeros(PITCHING),
      risp: { ...zeros(PITCHING_RISP), pitches: 0, strikes: 0, kl: 0 }
    }
  }
}

/**
 * Every count of `keys`. One a row lacks is 0: a build before the count
 * existed left it out, and the game is being counted again.
 */
function asCounts<Key extends string>(
  keys: readonly Key[]
): Cleaner<Counts<Key>> {
  const asRaw = asObject(asStatCount)
  return raw => {
    const counts = asRaw(raw)
    return Object.fromEntries(
      keys.map(key => [key, counts[key] ?? 0])
    ) as Counts<Key>
  }
}

const asBattingCounts = asCounts(BATTING)
const asBattingRisp = asCounts(BATTING_RISP)
const asPitchingCounts = asCounts(PITCHING)
const asPitchingRisp = asCounts(PITCHING_RISP)
const asUnknowable = asObject({
  pitches: asStatCount,
  strikes: asStatCount,
  kl: asStatCount
})
const asSide = asObject(asUnknown)
const asSides = asObject({ batting: asSide, pitching: asSide })

export const asAdvancedStats: Cleaner<AdvancedStats> = raw => {
  const sides = asSides(raw)
  const { risp: battingRisp, ...batting } = sides.batting
  const { risp: pitchingRisp, ...pitching } = sides.pitching
  return {
    batting: {
      ...asBattingCounts(batting),
      risp: asBattingRisp(battingRisp)
    },
    pitching: {
      ...asPitchingCounts(pitching),
      risp: { ...asPitchingRisp(pitchingRisp), ...asUnknowable(pitchingRisp) }
    }
  }
}

/**
 * LBFP: the pitcher's pitch count at the first pitch to the last batter he
 * threw to, from his pitches in the game and those to that batter. Null when
 * he threw none, or either is unknown.
 */
export function lastBatterFirstPitch(
  total: number | null,
  toLastBatter: number | null
): number | null {
  return total == null || toLastBatter == null || toLastBatter === 0
    ? null
    : total - toLastBatter + 1
}
