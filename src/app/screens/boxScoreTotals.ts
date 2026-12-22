import type { PitchingRow, TeamLine } from '../../common/api'
import { addStatCount, inningsPitched } from '../../common/statExtras'
import type { BattingLine } from './BoxScore'

/**
 * A side's batting table, added up: the line under its batters.
 *
 * Each counting column is the sum of the lines above it. The average column
 * reads `divisionAvg`, which on a batter's line is their division so far; on this
 * line it is the table's own hits over its at-bats, the counts just summed and
 * never the mean of the averages above, and null with no at-bats, which the
 * column draws as it draws a batter with none. A batter in the order who has
 * not come to the plate has a line of noughts and adds nothing.
 */
export function battingTotals(lines: readonly BattingLine[]): BattingLine {
  const sum = (field: CountingBatting): number =>
    lines.reduce((total, line) => total + line[field], 0)
  const ab = sum('ab')
  const h = sum('h')
  return {
    userId: null,
    shortName: undefined,
    openable: false,
    gumboIds: [],
    teamId: lines[0]?.teamId ?? null,
    countedDivisionId: null,
    g: 0,
    pa: sum('pa'),
    ab,
    h,
    singles: sum('singles'),
    doubles: sum('doubles'),
    triples: sum('triples'),
    hr: sum('hr'),
    bb: sum('bb'),
    k: sum('k'),
    r: sum('r'),
    hbp: sum('hbp'),
    rbi: sum('rbi'),
    sb: sum('sb'),
    cs: sum('cs'),
    sf: sum('sf'),
    sh: sum('sh'),
    hrx: lines.reduce((total, line) => total + (line.hrx ?? 0), 0),
    sacSlap: lines.reduce((total, line) => total + (line.sacSlap ?? 0), 0),
    kl: null,
    roe: null,
    fc: null,
    pik: null,
    rates: {
      avg: undefined,
      obp: undefined,
      slg: undefined,
      ops: undefined,
      sbPct: undefined
    },
    divisionAvg: ab > 0 ? h / ab : null,
    standsFor: null
  }
}

type CountingBatting =
  | 'pa'
  | 'ab'
  | 'h'
  | 'singles'
  | 'doubles'
  | 'triples'
  | 'hr'
  | 'bb'
  | 'k'
  | 'r'
  | 'hbp'
  | 'rbi'
  | 'sb'
  | 'cs'
  | 'sf'
  | 'sh'

/**
 * A side's pitching table, added up. Innings are summed as outs and written
 * the usual way, so one and a third and one and two thirds are `3.0`. The
 * side's Team line, the runs charged to the team rather than a pitcher, adds
 * its runs and earned runs.
 */
export function pitchingTotals(
  rows: readonly PitchingRow[],
  team?: Pick<TeamLine, 'r' | 'er'>
): PitchingRow {
  const sum = (field: CountingPitching): number =>
    rows.reduce((total, row) => total + row[field], 0)
  const outs = sum('outs')
  return {
    userId: rows[0]?.userId ?? '',
    shortName: undefined,
    openable: false,
    gumboIds: [],
    teamId: rows[0]?.teamId ?? null,
    countedDivisionId: null,
    ip: inningsPitched(outs),
    g: 0,
    outs,
    bf: sum('bf'),
    h: sum('h'),
    hr: sum('hr'),
    hbp: sum('hbp'),
    r: sum('r') + (team?.r ?? 0),
    er: sum('er') + (team?.er ?? 0),
    bb: sum('bb'),
    k: sum('k'),
    gs: null,
    pitches: rows.reduce<number | null>(
      (total, row) => addStatCount(total, row.pitches),
      0
    ),
    // One pitcher's count at his last batter: it does not add up.
    lbfp: null,
    strikes: rows.reduce<number | null>(
      (total, row) => addStatCount(total, row.strikes),
      0
    ),
    kl: null,
    lob: null,
    bk: null,
    pik: null,
    cs: null,
    sb: null,
    wp: null,
    ilp: rows.reduce<number | null>(
      (total, row) => addStatCount(total, row.ilp),
      0
    ),
    rates: { era: undefined, whip: undefined, baa: undefined, sbPct: undefined }
  }
}

type CountingPitching =
  'outs' | 'bf' | 'h' | 'hr' | 'hbp' | 'r' | 'er' | 'bb' | 'k'
