import { asNumber, asObject, asUnknown, type Cleaner } from 'cleaners'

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

/** Plate appearances that ended with a runner on second or third. */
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
  /** His pitches and outs in a game that records every batter's, else 0. */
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

/** Figures that are exact on a pitcher's scoring-position line, or null. */
export const PITCHING_RISP_EXACT = ['pitches', 'strikes', 'kl'] as const

type Counts<Key extends string> = Record<Key, number>

export type AdvancedBatting = Counts<(typeof BATTING)[number]> & {
  risp: Counts<(typeof BATTING_RISP)[number]>
}
/** `pitches`, `strikes` and `kl` are exact or null, as on the simple line. */
export type AdvancedPitching = Counts<(typeof PITCHING)[number]> & {
  risp: Counts<(typeof PITCHING_RISP)[number]> &
    Record<(typeof PITCHING_RISP_EXACT)[number], number | null>
}
export interface AdvancedStats {
  batting: AdvancedBatting
  pitching: AdvancedPitching
}

function zeros<Key extends string>(keys: readonly Key[]): Counts<Key> {
  return Object.fromEntries(keys.map(key => [key, 0])) as Counts<Key>
}

export function emptyAdvancedBatting(): AdvancedBatting {
  return { ...zeros(BATTING), risp: zeros(BATTING_RISP) }
}

export function emptyAdvancedPitching(): AdvancedPitching {
  return {
    ...zeros(PITCHING),
    risp: { ...zeros(PITCHING_RISP), pitches: 0, strikes: 0, kl: 0 }
  }
}

export function emptyAdvancedStats(): AdvancedStats {
  return {
    batting: emptyAdvancedBatting(),
    pitching: emptyAdvancedPitching()
  }
}

const asSide = asObject(asUnknown)

/**
 * Every count of `keys`, and nothing else sent beside them: a later server
 * may add figures of another kind. One a row lacks is 0: a build before the
 * count existed left it out, and the game is being counted again.
 */
function asCounts<Key extends string>(
  keys: readonly Key[]
): Cleaner<Counts<Key>> {
  return raw => {
    const sent = asSide(raw)
    return Object.fromEntries(
      keys.map(key => [key, asStatCount(sent[key]) ?? 0])
    ) as Counts<Key>
  }
}

const asPitchingCounts = asCounts(PITCHING)
const asPitchingRisp = asCounts(PITCHING_RISP)
const asUnknowable = asObject({
  pitches: asStatCount,
  strikes: asStatCount,
  kl: asStatCount
})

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

/** A stored group of counts, read in place: a read has thousands of them. */
function storedCounts(raw: unknown): Record<string, unknown> {
  if (raw == null || typeof raw !== 'object')
    throw new TypeError('Expected stored counts')
  return raw as Record<string, unknown>
}

/** A count the row's build did not have yet adds 0, as in `asCounts`. */
function addStored<Key extends string>(
  keys: readonly Key[],
  total: Counts<Key>,
  row: Record<string, unknown>
): void {
  for (const key of keys) total[key] += asStatCount(row[key]) ?? 0
}

/**
 * A row's stored batting counts, checked and added to a total in one pass:
 * the total is changed, or made for the first row. A row that has none yet
 * adds nothing, and is in no rate's denominator, so the total stays null
 * until a row has some.
 */
export function addStoredBatting(
  total: AdvancedBatting | null,
  raw: unknown
): AdvancedBatting | null {
  if (raw == null) return total
  const sum = total ?? emptyAdvancedBatting()
  const row = storedCounts(raw)
  addStored(BATTING, sum, row)
  addStored(BATTING_RISP, sum.risp, storedCounts(row.risp))
  return sum
}

/** A row's stored pitching counts, as `addStoredBatting`. */
export function addStoredPitching(
  total: AdvancedPitching | null,
  raw: unknown
): AdvancedPitching | null {
  if (raw == null) return total
  const sum = total ?? emptyAdvancedPitching()
  const row = storedCounts(raw)
  const risp = storedCounts(row.risp)
  addStored(PITCHING, sum, row)
  addStored(PITCHING_RISP, sum.risp, risp)
  for (const key of PITCHING_RISP_EXACT) {
    const held = sum.risp[key]
    const count = asStatCount(risp[key])
    sum.risp[key] = held == null || count == null ? null : held + count
  }
  return sum
}

export const ADVANCED_BATTING_RATES = [
  'qabPct',
  'paPerBb',
  'bbPerK',
  'contactPct',
  'ldPct',
  'fbPct',
  'gbPct',
  'babip',
  'baRisp',
  'psPerPa',
  'twoStrikeThreePct',
  'sixPitchPct',
  'abPerHr'
] as const
export const RISP_BATTING_RATES = ['avg', 'obp', 'slg', 'ops'] as const
export const ADVANCED_PITCHING_RATES = [
  'pPerIp',
  'pPerBf',
  'threePitchPct',
  'strikePct',
  'fpsPct',
  'fpsOutPct',
  'fpsWalkPct',
  'fpsHitPct',
  'bbPerInn',
  'swMissPct',
  'kPerBf',
  'kPerBb',
  'weakPct',
  'hhbPct',
  'goAo',
  'ldPct',
  'fbPct',
  'gbPct',
  'babip',
  'baRisp'
] as const
export const RISP_PITCHING_RATES = [
  'baa',
  'strikePct',
  'pPerBf',
  'swMissPct',
  'kPerBb',
  'kPerBf'
] as const

/** A rate is absent, a dash on the page, when it divides by nothing. */
type Rates<Key extends string> = Partial<Record<Key, number>>
export type AdvancedBattingRates = Rates<
  (typeof ADVANCED_BATTING_RATES)[number]
>
export type RispBattingRates = Rates<(typeof RISP_BATTING_RATES)[number]>
export type AdvancedPitchingRates = Rates<
  (typeof ADVANCED_PITCHING_RATES)[number]
>
export type RispPitchingRates = Rates<(typeof RISP_PITCHING_RATES)[number]>

const round3 = (value: number): number => Math.round(value * 1000) / 1000

/** Each rate from its numerator and denominator, to three places. */
function ratesOf<Key extends string>(
  parts: Record<Key, readonly [of: number | null, per: number | null]>
): Rates<Key> {
  const rates: Rates<Key> = {}
  for (const key of Object.keys(parts) as Key[]) {
    const [of, per] = parts[key]
    if (of != null && per != null && per > 0) rates[key] = round3(of / per)
  }
  return rates
}

const totalBases = (hits: {
  singles: number
  doubles: number
  triples: number
  hr: number
}): number => hits.singles + hits.doubles * 2 + hits.triples * 3 + hits.hr * 4

/** The simple batting counts the advanced figures are worked out with. */
export interface SimpleBatting {
  pa: number
  ab: number
  h: number
  singles: number
  doubles: number
  triples: number
  hr: number
  bb: number
  k: number
  sf: number
  /** Times reached on catcher's interference. */
  ci: number
}
/** The simple pitching counts, as the simple batting ones. */
export interface SimplePitching {
  pitches: number | null
  strikes: number | null
  outs: number
  bf: number
  bb: number
  k: number
}

/** The batting rates, over the plays whose detail each needs. */
export function advancedBattingRates(
  line: SimpleBatting,
  counts: AdvancedBatting
): AdvancedBattingRates {
  return ratesOf({
    qabPct: [counts.pitchedQab, counts.pitchedPa],
    paPerBb: [line.pa, line.bb],
    bbPerK: [line.bb, line.k],
    contactPct: [line.ab - line.k, line.ab],
    ldPct: [counts.ld, counts.battedBalls],
    fbPct: [counts.fb, counts.battedBalls],
    gbPct: [counts.gb, counts.battedBalls],
    babip: [line.h - line.hr, line.ab - line.k - line.hr + line.sf],
    baRisp: [counts.risp.h, counts.risp.ab],
    psPerPa: [counts.ps, counts.pitchedPa],
    twoStrikeThreePct: [counts.twoStrikeThree, counts.pitchedPa],
    sixPitchPct: [counts.sixPitch, counts.pitchedPa],
    abPerHr: [line.ab, line.hr]
  })
}

/** The batting line's own rates, with a runner in scoring position. */
export function rispBattingRates(
  risp: AdvancedBatting['risp']
): RispBattingRates {
  const rates: RispBattingRates = ratesOf({
    avg: [risp.h, risp.ab],
    obp: [risp.h + risp.bb + risp.hbp, risp.ab + risp.bb + risp.hbp + risp.sf],
    slg: [totalBases(risp), risp.ab]
  })
  if (rates.obp != null && rates.slg != null)
    rates.ops = round3(rates.obp + rates.slg)
  return rates
}

/** The pitching rates, over the plays whose detail each needs. */
export function advancedPitchingRates(
  line: SimplePitching,
  counts: AdvancedPitching
): AdvancedPitchingRates {
  const rates: AdvancedPitchingRates = ratesOf({
    pPerIp: [counts.ipPitches * 3, counts.ipOuts],
    pPerBf: [counts.bfPitches, counts.pitchedBf],
    threePitchPct: [counts.threePitchBf, counts.pitchedBf],
    strikePct: [line.strikes, line.pitches],
    fpsPct: [counts.fps, counts.firstPitchKnown],
    fpsOutPct: [counts.fpsOut, counts.fps],
    fpsWalkPct: [counts.fpsWalk, counts.fps],
    fpsHitPct: [counts.fpsHit, counts.fps],
    bbPerInn: [line.bb * 3, line.outs],
    swMissPct: [counts.swingMisses, counts.swingKnown],
    kPerBf: [line.k, line.bf],
    kPerBb: [line.k, line.bb],
    hhbPct: [counts.hhb, counts.hardKnown],
    goAo: [counts.groundOuts, counts.airOuts],
    ldPct: [counts.ld, counts.battedBalls],
    fbPct: [counts.fb, counts.battedBalls],
    gbPct: [counts.gb, counts.battedBalls],
    babip: [counts.babipHits, counts.babipBalls],
    baRisp: [counts.risp.h, counts.risp.ab]
  })
  // From the other's rounded figure, so the two always add to 100%.
  if (rates.hhbPct != null) rates.weakPct = round3(1 - rates.hhbPct)
  return rates
}

/** The pitching rates with a runner in scoring position. */
export function rispPitchingRates(
  risp: AdvancedPitching['risp']
): RispPitchingRates {
  return ratesOf({
    baa: [risp.h, risp.ab],
    strikePct: [risp.strikes, risp.pitches],
    pPerBf: [risp.bfPitches, risp.pitchedBf],
    swMissPct: [risp.swingMisses, risp.swingKnown],
    kPerBb: [risp.k, risp.bb],
    kPerBf: [risp.k, risp.bf]
  })
}

/** A batting line's advanced figures: its counts, and what they come to. */
export type AdvancedBattingLine = Omit<AdvancedBatting, 'risp'> & {
  ci: number
  /** Extra-base hits, and total bases. */
  xbh: number
  tb: number
  rates: AdvancedBattingRates
  risp: AdvancedBatting['risp'] & { tb: number; rates: RispBattingRates }
}
export type AdvancedPitchingLine = Omit<AdvancedPitching, 'risp'> & {
  rates: AdvancedPitchingRates
  risp: AdvancedPitching['risp'] & { rates: RispPitchingRates }
}

export function advancedBattingLine(
  line: SimpleBatting,
  counts: AdvancedBatting
): AdvancedBattingLine {
  return {
    ...counts,
    ci: line.ci,
    xbh: line.doubles + line.triples + line.hr,
    tb: totalBases(line),
    rates: advancedBattingRates(line, counts),
    risp: {
      ...counts.risp,
      tb: totalBases(counts.risp),
      rates: rispBattingRates(counts.risp)
    }
  }
}

export function advancedPitchingLine(
  line: SimplePitching,
  counts: AdvancedPitching
): AdvancedPitchingLine {
  return {
    ...counts,
    rates: advancedPitchingRates(line, counts),
    risp: { ...counts.risp, rates: rispPitchingRates(counts.risp) }
  }
}

function asRates<Key extends string>(
  keys: readonly Key[]
): Cleaner<Rates<Key>> {
  return raw => {
    const sent = asSide(raw)
    const rates: Rates<Key> = {}
    for (const key of keys)
      if (sent[key] != null) rates[key] = asNumber(sent[key])
    return rates
  }
}

const asBattingFigures = asCounts([...BATTING, 'ci', 'xbh', 'tb'])
const asBattingRispFigures = asCounts([...BATTING_RISP, 'tb'])
const asBattingRates = asRates(ADVANCED_BATTING_RATES)
const asBattingRispRates = asRates(RISP_BATTING_RATES)
const asPitchingRates = asRates(ADVANCED_PITCHING_RATES)
const asPitchingRispRates = asRates(RISP_PITCHING_RATES)

/** A line's `advanced` as the server answers it: a count it lacks is 0. */
export const asAdvancedBattingLine: Cleaner<AdvancedBattingLine> = raw => {
  const { rates, risp, ...counts } = asSide(raw)
  const { rates: rispRates, ...rispCounts } = asSide(risp)
  return {
    ...asBattingFigures(counts),
    rates: asBattingRates(rates),
    risp: {
      ...asBattingRispFigures(rispCounts),
      rates: asBattingRispRates(rispRates)
    }
  }
}
export const asAdvancedPitchingLine: Cleaner<AdvancedPitchingLine> = raw => {
  const { rates, risp, ...counts } = asSide(raw)
  const { rates: rispRates, ...rispCounts } = asSide(risp)
  return {
    ...asPitchingCounts(counts),
    rates: asPitchingRates(rates),
    risp: {
      ...asPitchingRisp(rispCounts),
      ...asUnknowable(rispCounts),
      rates: asPitchingRispRates(rispRates)
    }
  }
}
