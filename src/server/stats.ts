import {
  addStoredBatting,
  addStoredPitching,
  type AdvancedBatting,
  type AdvancedBattingLine,
  advancedBattingLine,
  type AdvancedPitching,
  type AdvancedPitchingLine,
  advancedPitchingLine
} from '../common/advancedStats'
import { addStatCount, type StatExtras } from '../common/statExtras'
import { BASEBALL_STAT_FLAGS, type StatFlags } from '../common/statFlags'

// The figures on a screen, added up out of the stored stat lines.
//
// One row per player per game is written by a stats engine outside these
// routes, which recomputes a game's rows whenever its plays change. A game it
// has written no rows for has no box score and adds nothing to a total.
// Everything here is arithmetic on those rows: a box score is one game's, a
// division is a division's, a career is all of them. There is no second way of
// working a figure out, so a box score and a career total cannot disagree.

/**
 * The innings an ERA divides by where neither the division nor its league says:
 * six, the length of a game in the leagues TeamStation serves.
 */
export const DEFAULT_ERA_INNINGS = 6

export type AdvancedSide = 'batting' | 'pitching'

export interface StatRow {
  extra?: StatExtras | null
  /**
   * The row's advanced counts as stored, where `statRows` was asked for that
   * side's: null for a row not yet built with them, and checked as they are
   * summed (`advancedTotals`).
   */
  advancedBatting?: unknown
  advancedPitching?: unknown
  userId: string
  teamId: string | null
  /**
   * The innings a game in this game's division runs, which is what an ERA
   * divides by: the division's `era_innings`, else its league's, else
   * `DEFAULT_ERA_INNINGS`. `statRows` fills it in its query.
   */
  eraInnings: number
  /**
   * Whether the game's rules count MBA, so its figures count toward one.
   * False until `withGameRules` reads the game's rules.
   */
  mbaGame?: boolean
  /**
   * The opponent's division and class as the game was locked (null for a
   * game locked before divisions were recorded, or never locked), and its
   * name. `withGameRules` clears the class of a game whose rules have no
   * classification, so only classed games split by it.
   */
  opponentDivisionId?: string | null
  opponentDivisionClass?: string | null
  opponentDivisionName?: string | null
  /** When the game started, for the opponent-division split's order. */
  startAt?: Date | string | null
  pa: number
  ab: number
  h: number
  singles: number
  doubles: number
  triples: number
  hr: number
  bb: number
  k: number
  r: number
  rbi: number
  hbp: number
  ci: number
  sf: number
  sh: number
  sb: number
  cs: number
  pitchBf: number
  pitchOuts: number
  pitchH: number
  pitchHr: number
  pitchBb: number
  pitchHbp: number
  pitchK: number
  pitchR: number
  pitchEr: number
}

export interface BattingLine {
  kl: number | null
  roe: number | null
  fc: number | null
  pik: number | null
  firstPa: number | null
  userId: string
  /** Null where the total spans more than one team, as a career does. */
  teamId: string | null
  /** Games this player has a line for. */
  g: number
  /** Plate appearances: every time this player came to bat. */
  pa: number
  /** At-bats: plate appearances less walks, hit batters and sacrifices. */
  ab: number
  h: number
  singles: number
  doubles: number
  triples: number
  hr: number
  bb: number
  k: number
  /** Runs scored, which is the runner's own figure and not the batter's. */
  r: number
  rbi: number
  hbp: number
  sb: number
  cs: number
  /** Sacrifice flies, which an on-base percentage counts against. */
  sf: number
  /** Sacrifice bunts, which it does not. */
  sh: number
  /** Home runs over the limit: each an at-bat and an out. */
  hrx: number
  /** Sacrifice slaps, which an on-base percentage leaves out too. */
  sacSlap: number
}

export interface PitchingLine {
  strikes: number | null
  gs: number | null
  pitches: number | null
  kl: number | null
  pitchAb: number | null
  wp: number | null
  lob: number | null
  bk: number | null
  pik: number | null
  cs: number | null
  sb: number | null
  /** Illegal pitches. */
  ilp: number | null
  userId: string
  teamId: string | null
  g: number
  /** Outs recorded, which is what innings pitched actually means. */
  outs: number
  /** Batters faced. */
  bf: number
  h: number
  hr: number
  hbp: number
  /** Runs allowed, charged to whoever put the runner on. */
  r: number
  /** Of those, the ones that were earned. */
  er: number
  bb: number
  k: number
  /**
   * The ERA divisor of the games in this line, weighted by the innings thrown
   * under each.
   */
  eraInnings: number
}

function emptyBatting(userId: string, teamId: string | null): BattingLine {
  return {
    userId,
    teamId,
    g: 0,
    pa: 0,
    ab: 0,
    h: 0,
    singles: 0,
    doubles: 0,
    triples: 0,
    hr: 0,
    bb: 0,
    k: 0,
    r: 0,
    rbi: 0,
    hbp: 0,
    sb: 0,
    cs: 0,
    sf: 0,
    sh: 0,
    kl: 0,
    roe: 0,
    fc: 0,
    pik: 0,
    firstPa: null,
    hrx: 0,
    sacSlap: 0
  }
}

function emptyPitching(userId: string, teamId: string | null): PitchingLine {
  return {
    userId,
    teamId,
    g: 0,
    outs: 0,
    bf: 0,
    h: 0,
    hr: 0,
    hbp: 0,
    r: 0,
    er: 0,
    bb: 0,
    k: 0,
    wp: 0,
    gs: 0,
    pitches: 0,
    strikes: 0,
    kl: 0,
    pitchAb: 0,
    lob: 0,
    bk: 0,
    pik: 0,
    cs: 0,
    sb: 0,
    ilp: 0,
    eraInnings: DEFAULT_ERA_INNINGS
  }
}

/** One line per player, most plate appearances first. */
export function battingLines(rows: StatRow[]): BattingLine[] {
  const byPlayer = new Map<string, BattingLine>()
  for (const row of rows) {
    const held =
      byPlayer.get(row.userId) ?? emptyBatting(row.userId, row.teamId)
    // A career spans teams, and a total that claims one of them is wrong.
    if (held.teamId !== row.teamId) held.teamId = null
    held.g += 1
    held.pa += row.pa
    held.ab += row.ab
    held.h += row.h
    held.singles += row.singles
    held.doubles += row.doubles
    held.triples += row.triples
    held.hr += row.hr
    held.bb += row.bb
    held.k += row.k
    held.r += row.r
    held.rbi += row.rbi
    held.hbp += row.hbp
    held.sb += row.sb
    held.cs += row.cs
    held.sf += row.sf
    held.sh += row.sh
    held.kl = addStatCount(held.kl, row.extra?.battingKl)
    held.roe = addStatCount(held.roe, row.extra?.roe)
    held.fc = addStatCount(held.fc, row.extra?.fc)
    held.pik = addStatCount(held.pik, row.extra?.pik)
    held.hrx += row.extra?.hrx ?? 0
    held.sacSlap += row.extra?.sacSlap ?? 0
    if (row.extra?.firstPa != null)
      held.firstPa = Math.min(held.firstPa ?? Infinity, row.extra.firstPa)
    byPlayer.set(row.userId, held)
  }
  return [...byPlayer.values()]
    .filter(
      line =>
        line.pa > 0 ||
        line.r > 0 ||
        line.sb > 0 ||
        line.cs > 0 ||
        (line.pik ?? 0) > 0
    )
    .sort((a, b) => {
      const byPa = b.pa - a.pa
      if (byPa !== 0) return byPa
      return a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0
    })
}

/** Whether a row is a pitcher's: one with no batter faced may still have come in. */
const isPitching = (row: StatRow): boolean =>
  row.pitchBf !== 0 || row.pitchOuts !== 0 || row.extra?.appeared === true

/** One per pitcher, most outs first; the starter is recorded separately. */
export function pitchingLines(rows: StatRow[]): PitchingLine[] {
  const byPlayer = new Map<string, PitchingLine>()
  // The ERA divisor is weighted by the innings thrown under it, so a career
  // across a six-inning league and a nine-inning one lands between the two
  // rather than on whichever division came last.
  const weighted = new Map<string, { outs: number; product: number }>()
  for (const row of rows) {
    if (!isPitching(row)) continue
    const held =
      byPlayer.get(row.userId) ?? emptyPitching(row.userId, row.teamId)
    if (held.teamId !== row.teamId) held.teamId = null
    held.g += 1
    held.outs += row.pitchOuts
    held.bf += row.pitchBf
    held.h += row.pitchH
    held.hr += row.pitchHr
    held.hbp += row.pitchHbp
    held.r += row.pitchR
    held.er += row.pitchEr
    held.bb += row.pitchBb
    held.k += row.pitchK
    for (const field of [
      'gs',
      'pitches',
      'strikes',
      'kl',
      'pitchAb',
      'lob',
      'bk',
      'wp'
    ] as const) {
      held[field] = addStatCount(held[field], row.extra?.[field])
    }
    held.pik = addStatCount(held.pik, row.extra?.pitchPik)
    held.cs = addStatCount(held.cs, row.extra?.pitchCs)
    held.sb = addStatCount(held.sb, row.extra?.pitchSb)
    // A row built before illegal pitches were counted is a Baseball game's,
    // which has none.
    held.ilp = addStatCount(held.ilp, row.extra == null ? null : row.extra.ilp)
    byPlayer.set(row.userId, held)

    const sum = weighted.get(row.userId) ?? { outs: 0, product: 0 }
    sum.outs += row.pitchOuts
    sum.product += row.pitchOuts * row.eraInnings
    weighted.set(row.userId, sum)
  }
  for (const [userId, sum] of weighted) {
    const line = byPlayer.get(userId)
    if (line == null || sum.outs === 0) continue
    line.eraInnings = sum.product / sum.outs
  }
  return [...byPlayer.values()].sort((a, b) => {
    const byOuts = b.outs - a.outs
    if (byOuts !== 0) return byOuts
    return a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0
  })
}

/**
 * Each pitcher's LBFP in one game, from that game's rows: null where it has
 * none, or where his line is two rows' (merged from two ids that both
 * pitched, or a pool player who pitched for both sides), whose pitch count
 * is their sum and neither row's.
 */
export function lastBatterPitches(
  rows: readonly StatRow[]
): Map<string, number | null> {
  const byPlayer = new Map<string, number | null>()
  for (const row of rows)
    if (isPitching(row))
      byPlayer.set(
        row.userId,
        byPlayer.has(row.userId) ? null : (row.extra?.lbfp ?? null)
      )
  return byPlayer
}

/** Rows' advanced counts summed, and the simple count no line carries. */
interface AdvancedTotal {
  batting: AdvancedBatting | null
  pitching: AdvancedPitching | null
  ci: number
}
export type AdvancedTotals = ReadonlyMap<string, AdvancedTotal>

/**
 * Each player's advanced counts, over rows read with them (`statRows`'
 * `advanced`): the sum over the rows that have them, null when none has, or
 * for a side that was not asked for. Kept off the lines, as MBA's are: only
 * an answer asked for them carries them.
 */
export function advancedTotals(rows: Iterable<StatRow>): AdvancedTotals {
  const totals = new Map<string, AdvancedTotal>()
  for (const row of rows) {
    let total = totals.get(row.userId)
    if (total == null) {
      total = { batting: null, pitching: null, ci: 0 }
      totals.set(row.userId, total)
    }
    total.batting = addStoredBatting(total.batting, row.advancedBatting)
    total.pitching = addStoredPitching(total.pitching, row.advancedPitching)
    total.ci += row.ci
  }
  return totals
}

/**
 * What a batting line carries under `advanced` when it was asked for; nothing
 * when it was not.
 */
export function withAdvancedBatting(
  line: BattingLine,
  totals: AdvancedTotals | undefined
): { advanced?: AdvancedBattingLine | null } {
  if (totals == null) return {}
  const total = totals.get(line.userId)
  return {
    advanced:
      total?.batting == null
        ? null
        : advancedBattingLine({ ...line, ci: total.ci }, total.batting)
  }
}

/** What a pitching line carries under `advanced`, as a batting line does. */
export function withAdvancedPitching(
  line: PitchingLine,
  totals: AdvancedTotals | undefined
): { advanced?: AdvancedPitchingLine | null } {
  if (totals == null) return {}
  const counts = totals.get(line.userId)?.pitching
  return {
    advanced: counts == null ? null : advancedPitchingLine(line, counts)
  }
}

export interface BattingRates {
  sbPct?: number
  avg?: number
  obp?: number
  slg?: number
  ops?: number
  /** Modified batting average, over the games whose rules use it. */
  mba?: number
}

/**
 * A player's figures over only the games whose rules count MBA. Kept off the
 * batting line, which every route spreads into its answer.
 */
export interface MbaCounts {
  ab: number
  h: number
  /** Null when a row's times reached on error are unknown. */
  roe: number | null
}

/** Each player's MBA counts, over the rows of MBA games: one pass. */
export function mbaCounts(rows: Iterable<StatRow>): Map<string, MbaCounts> {
  const counts = new Map<string, MbaCounts>()
  for (const row of rows) {
    if (row.mbaGame !== true) continue
    const held = counts.get(row.userId) ?? { ab: 0, h: 0, roe: 0 }
    held.ab += row.ab
    held.h += row.h
    held.roe = addStatCount(held.roe, row.extra?.roe)
    counts.set(row.userId, held)
  }
  return counts
}

/** (hits + reached on error) / at-bats, or undefined when it has no figure. */
function mbaOf(counts: MbaCounts | undefined): number | undefined {
  if (counts == null || counts.ab <= 0 || counts.roe == null) return undefined
  return round3((counts.h + counts.roe) / counts.ab)
}

export function battingRates(
  line: BattingLine,
  flags: StatFlags = BASEBALL_STAT_FLAGS,
  mba?: MbaCounts
): BattingRates {
  const rates: BattingRates = {}
  if (line.sb + line.cs > 0) rates.sbPct = round3(line.sb / (line.sb + line.cs))
  if (line.ab > 0) {
    rates.avg = round3(line.h / line.ab)
    const bases =
      line.singles + line.doubles * 2 + line.triples * 3 + line.hr * 4
    rates.slg = round3(bases / line.ab)
  }
  // Their denominator, which counts a sacrifice against a hitter and a walk
  // for them.
  const onBaseChances = line.ab + line.bb + line.hbp + line.sf
  if (onBaseChances > 0) {
    rates.obp = round3((line.h + line.bb + line.hbp) / onBaseChances)
  }
  if (rates.obp != null && rates.slg != null) {
    rates.ops = round3(rates.obp + rates.slg)
  }
  if (flags.mba) {
    const value = mbaOf(mba)
    if (value != null) rates.mba = value
  }
  return rates
}

/** What a game's locked rules say about its stat rows (`gameStatRules`). */
export interface GameStatRule {
  /** The locked ERA basis, or null to keep the division's, league's or 6. */
  eraInnings: number | null
  mba: boolean
  /** Whether the locked preset has a classification, so the game splits. */
  classed: boolean
}

/**
 * Each row as its game's locked rules read it: the locked ERA basis over the
 * division's, whether the game counts MBA, and no opponent class for a game
 * whose preset has none. A row of a game missing from `byGame` is unchanged.
 */
export function withGameRules<T extends StatRow>(
  rows: T[],
  byGame: ReadonlyMap<string, GameStatRule>
): T[] {
  return rows.map(row => {
    const gameId = (row as { gameId?: unknown }).gameId
    const rule = typeof gameId === 'string' ? byGame.get(gameId) : undefined
    if (rule == null) return row
    return {
      ...row,
      eraInnings: rule.eraInnings ?? row.eraInnings,
      mbaGame: rule.mba,
      ...(rule.classed ? {} : { opponentDivisionClass: null })
    }
  })
}

/** One opponent division's share of a player's batting. */
export interface OpponentSplit {
  class: string
  divisionId: string | null
  divisionName: string | null
  /** The latest game's start, ISO 8601. */
  startAt: string | null
  ab: number
  h: number
  roe: number | null
  mba: number | null
}

const isoOf = (value: Date | string | null | undefined): string | null =>
  value == null
    ? null
    : value instanceof Date
      ? value.toISOString()
      : new Date(value).toISOString()

/**
 * A player's batting split by the opponent's division class, over the
 * classed games he came to the plate in: undefined unless they span more
 * than one class. Ordered by
 * class, then division name, then division id; MBA counted only over the
 * games that use it.
 */
export function opponentSplits(
  rows: Iterable<StatRow>
): OpponentSplit[] | undefined {
  const groups = new Map<
    string,
    OpponentSplit & { mbaCounts: MbaCounts; latest: number }
  >()
  const classes = new Set<string>()
  for (const row of rows) {
    const cls = row.opponentDivisionClass
    // A game he only pitched or ran in is no batting against its class.
    if (cls == null || row.pa === 0) continue
    classes.add(cls)
    const divisionId = row.opponentDivisionId ?? null
    const key = JSON.stringify([cls, divisionId])
    const group = groups.get(key) ?? {
      class: cls,
      divisionId,
      divisionName: row.opponentDivisionName ?? null,
      startAt: null,
      ab: 0,
      h: 0,
      roe: 0,
      mba: null,
      mbaCounts: { ab: 0, h: 0, roe: 0 },
      latest: -Infinity
    }
    group.ab += row.ab
    group.h += row.h
    group.roe = addStatCount(group.roe, row.extra?.roe)
    if (row.mbaGame === true) {
      group.mbaCounts.ab += row.ab
      group.mbaCounts.h += row.h
      group.mbaCounts.roe = addStatCount(group.mbaCounts.roe, row.extra?.roe)
    }
    const started = isoOf(row.startAt)
    const at = started == null ? -Infinity : Date.parse(started)
    if (at > group.latest) {
      group.latest = at
      group.startAt = started
    }
    if (group.divisionName == null && row.opponentDivisionName != null)
      group.divisionName = row.opponentDivisionName
    groups.set(key, group)
  }
  if (classes.size < 2) return undefined
  const compare = (a: string | null, b: string | null): number =>
    (a ?? '') < (b ?? '') ? -1 : (a ?? '') > (b ?? '') ? 1 : 0
  return [...groups.values()]
    .sort(
      (a, b) =>
        [
          compare(a.class, b.class),
          compare(a.divisionName, b.divisionName),
          compare(a.divisionId, b.divisionId)
        ].find(order => order !== 0) ?? 0
    )
    .map(({ mbaCounts: counts, latest: _latest, ...split }) => ({
      ...split,
      mba: mbaOf(counts) ?? null
    }))
}

/** `opponentSplits` of each player's rows, for the players who split: one pass. */
export function opponentSplitsByUser(
  rows: Iterable<StatRow>
): Map<string, OpponentSplit[]> {
  const byUser = new Map<string, StatRow[]>()
  for (const row of rows) {
    const held = byUser.get(row.userId)
    if (held == null) byUser.set(row.userId, [row])
    else held.push(row)
  }
  const splits = new Map<string, OpponentSplit[]>()
  for (const [userId, own] of byUser) {
    const split = opponentSplits(own)
    if (split != null) splits.set(userId, split)
  }
  return splits
}

export interface PitchingRates {
  baa?: number
  sbPct?: number
  /**
   * Earned runs per game — and a game is the division's `eraInnings`, six unless
   * the division or league says otherwise, not nine. Undefined with no outs.
   */
  era?: number
  /** Walks and hits per inning. */
  whip?: number
}

export function pitchingRates(line: PitchingLine): PitchingRates {
  const rates: PitchingRates = {}
  if (line.pitchAb != null && line.pitchAb > 0)
    rates.baa = round3(line.h / line.pitchAb)
  if (line.sb != null && line.cs != null && line.sb + line.cs > 0)
    rates.sbPct = round3(line.sb / (line.sb + line.cs))
  if (line.outs === 0) return rates
  const innings = line.outs / 3
  rates.era = round2((line.eraInnings * line.er) / innings)
  rates.whip = round2((line.h + line.bb) / innings)
  return rates
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000
}

function round2(value: number): number {
  return Math.round(value * 100) / 100
}
